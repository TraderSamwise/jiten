import { REPAIRED_HERE, REPAIR_FLAG, SENT_UNTIL_KEY } from "./simple-repair";
import {
  COMPARED_AT_KEY,
  DATA_OWNER_KEY,
  KNOWN_VERSIONS,
  ROWS_OF,
  SETTINGS_HAD_KEY,
  SIZES_NOTED_KEY,
  STORED_KEY,
  VERSIONS_KEPT,
  writeForSure,
} from "./sync-local";
import type { WrappedUserDb } from "./user-db";
import { isUpToDate } from "./user-migrations";
import { noteDeletedLists } from "./built-in-lists";
import { makeDefaultListId, UNTOUCHED_DATE } from "@/lib/seed-default-lists";
import { forgetBuiltInLists } from "@/stores/built-in-lists";

/** Soft-delete a row: set deleted_at and updated_at */
export async function softDelete(db: WrappedUserDb, table: string, where: string, params: any[]) {
  const now = new Date().toISOString();
  await db.runAsync(`UPDATE ${table} SET deleted_at = ?, updated_at = ? WHERE ${where}`, [
    now,
    now,
    ...params,
  ]);
}

// Ephemeral local-only list prefixes. `_smart_*` are smart-review sub-lists
// (lib/smart-review.ts), `_marked_*` are temp lists built from the
// marked-for-review screen. Neither should leave the device.
const EPHEMERAL_LIST_FILTER =
  "id NOT LIKE '\\_smart\\_%' ESCAPE '\\' AND id NOT LIKE '\\_marked\\_%' ESCAPE '\\'";
const EPHEMERAL_LIST_ID_FILTER =
  "list_id NOT LIKE '\\_smart\\_%' ESCAPE '\\' AND list_id NOT LIKE '\\_marked\\_%' ESCAPE '\\'";

/**
 * `sync_meta` key prefix for a book that was taken out of the library, here or
 * on another device. The cloud has to hear what becomes of it, but not of books
 * only previewed, and both have saved = 0.
 */
export const REMOVED_BOOK_KEY = "removed_book:";
export const REMOVED_BOOK = `('${REMOVED_BOOK_KEY}' || id) IN (SELECT key FROM sync_meta)`;

/** What is sent of `books`: not one that was only previewed. */
export const SENT_BOOK = `(saved = 1 OR ${REMOVED_BOOK})`;

/** Whether an account has ever had the books here. */
export const HAS_SYNCED = `EXISTS (
  SELECT 1 FROM sync_meta WHERE key IN ('data_owner', 'remote_schema_version'))`;

/**
 * Whether this device tells the cloud of it if a book is deleted. Only then does the text stay here
 * for a while, see "The text of a deleted book" in docs/ARCHITECTURE.md.
 */
export const IS_DELETION_SENT = `(${SENT_BOOK} AND ${HAS_SYNCED})`;

/** A removal the cloud has not heard of yet. Dropping the row would lose it. */
export const UNSENT_REMOVAL = `(${REMOVED_BOOK} AND updated_at >
  COALESCE((SELECT value FROM sync_meta WHERE key = 'last_pushed_at'), ''))`;

/** Table config for mutable (last-write-wins) tables */
export const MUTABLE_TABLES = [
  {
    name: "lists",
    pk: "id",
    timestampCol: "updated_at",
    pushFilter: `is_default = 0 AND ${EPHEMERAL_LIST_FILTER}`,
  },
  {
    name: "list_entries",
    pk: "id",
    timestampCol: "updated_at",
    pushFilter: `list_id NOT LIKE 'default-%' AND ${EPHEMERAL_LIST_ID_FILTER}`,
  },
  {
    name: "srs_cards",
    pk: "id",
    timestampCol: "updated_at",
    // This also drops cards with no list, which is what a deleted review session
    // leaves behind. No screen shows them.
    pushFilter: EPHEMERAL_LIST_ID_FILTER,
  },
  {
    name: "books",
    pk: "id",
    timestampCol: "updated_at",
    pushFilter: SENT_BOOK,
    excludeCols: ["html_content", "raw_content"],
    // Synced once (push if remote missing, pull if local missing) — not on every delta cycle.
    // An unsaved book with no text came from the cloud, and is listed as recent.
    blobCols: {
      cols: ["raw_content"],
      filter: `is_default = 0 AND (saved = 1 OR raw_content IS NULL OR ${REMOVED_BOOK})`,
    },
  },
  { name: "user_kanji_notes", pk: "literal", timestampCol: "updated_at" },
  // Deliberately unfiltered. `books` pushes no previews, and a filter of
  // "book_id IN (SELECT id FROM books WHERE saved = 1)" would strand every pin
  // made before a book was saved: nothing bumps a pin's updated_at when the
  // book's flag flips, so it would never push again. A pin on an unsaved book
  // is three short strings.
  { name: "furigana_pins", pk: "id", timestampCol: "updated_at" },
  { name: "confusion_pairs", pk: "id", timestampCol: "updated_at" },
  // Deliberately unfiltered. The id is derived from (course, unit, node) by
  // lib/rtk-course.ts, so two devices opening one node converge on one row and
  // last-write-wins costs at most a re-crowned node.
  { name: "course_progress", pk: "id", timestampCol: "updated_at" },
  // Written from `lists` before each sync, and into it after a pull. See db/built-in-lists.ts.
  { name: "built_in_lists", pk: "id", timestampCol: "updated_at" },
  // app_flags removed — only contains local seeding flags, not user data
] as const;

/**
 * When a practice session ended, which is when its row was written. By its start
 * it would look older than any sync made during it, and never be sent. A clock
 * set back during the session makes the duration negative.
 */
const SESSION_ENDED_AT =
  "strftime('%Y-%m-%dT%H:%M:%fZ', started_at, '+' || (MAX(duration_ms, 0) / 1000.0) || ' seconds')";

/**
 * Append-only tables kept locally and included in backup/export. `timestampCol`
 * is only ever compared with a sync cursor, so it can be an expression.
 */
export const LOCAL_APPEND_TABLES = [
  { name: "review_logs", pk: "id", timestampCol: "reviewed_at" },
  { name: "practice_events", pk: "id", timestampCol: "reviewed_at" },
  { name: "practice_sessions", pk: "id", timestampCol: SESSION_ENDED_AT },
  { name: "confusion_events", pk: "id", timestampCol: "confused_at" },
  { name: "game_scores", pk: "id", timestampCol: "played_at" },
] as const;

/** Only low-volume session summaries stay in live cloud sync. */
export const CLOUD_APPEND_TABLES = LOCAL_APPEND_TABLES.filter(
  (table) => table.name === "practice_sessions",
);

/**
 * Check if user has any meaningful local data (lists, cards, books, notes).
 * Course rows count only once a crown is earned: merely opening a node writes
 * one, and that must not make a new user's first sign-in ask about merging.
 */
export async function hasLocalData(db: WrappedUserDb): Promise<boolean> {
  const row = await db.getFirstAsync<{ n: number }>(
    `SELECT
      (SELECT COUNT(*) FROM lists WHERE deleted_at IS NULL AND is_default = 0) +
      (SELECT COUNT(*) FROM srs_cards WHERE deleted_at IS NULL AND list_id NOT LIKE 'default-%') +
      (SELECT COUNT(*) FROM books WHERE deleted_at IS NULL AND is_default = 0) +
      (SELECT COUNT(*) FROM user_kanji_notes WHERE deleted_at IS NULL) +
      (SELECT COUNT(*) FROM course_progress WHERE deleted_at IS NULL AND crown > 0) as n`,
  );
  // Native gives no row for a read that failed.
  if (!row) throw new Error("The database could not be read.");
  return row.n > 0;
}

/** `sync_meta` key: `queueUnsentChanges` has made up for what earlier builds never sent. */
export const UNSENT_QUEUED_KEY = "unsent_changes_queued";

/** `sync_meta` key: when the practice history was cleared here, until the server knows. */
export const SESSIONS_CLEARED_HERE_KEY = "sessions_cleared_here";

/** `sync_meta` key: sessions from a backup or from before the first sign-in, until the next sync. */
export const SESSIONS_ADDED_HERE_KEY = "sessions_added_here";

/** `sync_meta` key: summaries made here long after their sessions ended, until they are sent. */
export const SESSIONS_MADE_HERE_KEY = "sessions_made_here";

/** In `app_flags`: the date of the newest answer when `makeMissingSummaries()` was last done. */
export const SUMMARIES_MADE_KEY = "summaries_made_until";

/** On the server the date itself, and on a device the one it has last carried out. */
export const SESSIONS_CLEARED_UNTIL_KEY = "sessions_cleared_until";

/**
 * Forget all that is noted of the account's cloud: what it has, and what it has yet to hear.
 * The owner stays noted: data that is left, or comes back, is still theirs.
 */
export const forgetCloud = (db: WrappedUserDb, kept = "FALSE") =>
  db.runAsync(`DELETE FROM sync_meta WHERE key NOT IN (?, ?, ?) AND (${kept}) IS NOT TRUE`, [
    DATA_OWNER_KEY,
    STORED_KEY,
    UNSENT_QUEUED_KEY,
  ]);

async function clearTables(
  db: WrappedUserDb,
  tables: readonly { name: string }[],
  kept: Record<string, string> = {},
) {
  // Without the seeding flags the defaults are created again
  forgetBuiltInLists({ areGone: !kept.lists });
  for (const { name } of [...tables, { name: "app_flags" }])
    await db.runAsync(
      `DELETE FROM ${name}${kept[name] ? ` WHERE (${kept[name]}) IS NOT TRUE` : ""}`,
    );
  // Nothing that an earlier build failed to send is left either.
  await forgetCloud(db, kept.sync_meta);
}

/**
 * Rows of synced tables that the cloud has no copy of. Default lists are kept for their
 * words, whose order the user's place goes by.
 * What they lack is added once a page needs them. `lists` is cleared before `list_entries`.
 * The starter book is sent once it is opened.
 * Put together at its use, as the modules it takes from import this one.
 */
const onlyHere = () => ({
  books: `id = '${makeDefaultListId("yume-juuya")}' AND updated_at = '${UNTOUCHED_DATE}'`,
  lists: "id LIKE 'default-%' AND deleted_at IS NULL",
  list_entries: "list_id IN (SELECT id FROM lists)",
  srs_cards: REPAIRED_HERE,
  // Without the latter all summaries would be made anew before the cloud's are here again.
  app_flags: `key IN ('${REPAIR_FLAG}', '${SUMMARIES_MADE_KEY}')`,
  sync_meta: `key IN ('${SENT_UNTIL_KEY}', '${SESSIONS_CLEARED_HERE_KEY}', '${ROWS_OF}', '${SETTINGS_HAD_KEY}')
    OR key LIKE '${KNOWN_VERSIONS}%' OR key LIKE '${VERSIONS_KEPT}%'`,
});

/**
 * Have the next sync fetch everything again, but for what the cloud has no copy of. In one
 * transaction, or an app closed halfway would never fetch it. What the app saves meanwhile
 * waits. `check` sees all that was saved before, and nothing is cleared if it throws.
 */
export const resetLocalUserData = (
  db: WrappedUserDb,
  check?: (tx: WrappedUserDb) => Promise<void>,
) =>
  writeForSure(
    db,
    async (tx) => {
      if (!(await isUpToDate(tx)))
        throw new Error("The last update of the app is not finished. Restart the app first.");
      await check?.(tx);
      await tx.runAsync(
        `INSERT OR REPLACE INTO sync_meta (key, value)
         SELECT ?, value FROM sync_meta WHERE key = 'last_pushed_at' AND value != ''`,
        [SENT_UNTIL_KEY],
      );
      await clearTables(tx, [...MUTABLE_TABLES, ...CLOUD_APPEND_TABLES], onlyHere());
    },
    { anyParent: true },
  );

/**
 * Have the next sync compare, and send all that the cloud lacks. For rows that kept their dates,
 * which are older than the sync cursors, and for a cloud that has lost its own.
 */
export async function takeNothingAsSent(tx: WrappedUserDb) {
  await tx.runAsync("DELETE FROM sync_meta WHERE key IN ('last_seen_push_version', ?, ?, ?)", [
    COMPARED_AT_KEY,
    SENT_UNTIL_KEY,
    SIZES_NOTED_KEY,
  ]);
  await tx.runAsync(
    // Before even the epoch, which older builds gave to notes with no date.
    "UPDATE sync_meta SET value = '' WHERE key IN ('last_pulled_at', 'last_pushed_at')",
  );
}

/** Of one account, but never sent: a refresh from the cloud must not lose them. */
const DEVICE_ONLY_TABLES = ["review_marks", "primitive_note_assoc"];

/**
 * Leave nothing of whoever the data belongs to, but for the note of whose it is.
 * For `changeDataOwner`, which makes it all or nothing.
 */
export async function wipeAccountData(db: WrappedUserDb) {
  for (const table of DEVICE_ONLY_TABLES) await db.runAsync(`DELETE FROM ${table}`);
  await clearTables(db, [...MUTABLE_TABLES, ...LOCAL_APPEND_TABLES]);
}

/** Maps user-facing category keys to their underlying tables. `local` never leaves the device. */
export const DATA_CATEGORIES: Record<
  string,
  { label: string; mutable: string[]; append: string[]; local?: string[] }
> = {
  lists: { label: "Study Lists", mutable: ["lists", "list_entries"], append: [] },
  flashcards: { label: "Flashcards", mutable: ["srs_cards"], append: ["review_logs"] },
  books: { label: "Books", mutable: ["books", "furigana_pins"], append: [] },
  notes: {
    label: "Kanji Notes",
    mutable: ["user_kanji_notes"],
    append: [],
    // Made from the notes, to suggest what the user linked before.
    local: ["primitive_note_assoc"],
  },
  marks: {
    label: "Words Marked for Review",
    mutable: [],
    append: [],
    local: ["review_marks"],
  },
  practice: {
    label: "Practice History",
    mutable: [],
    append: ["practice_events", "practice_sessions"],
  },
  games: { label: "Game Scores", mutable: [], append: ["game_scores"] },
  confusion: {
    label: "Words You Mix Up",
    mutable: ["confusion_pairs"],
    append: ["confusion_events"],
  },
  course: { label: "Course Progress", mutable: ["course_progress"], append: [] },
};

/** Have the next sync clear the history elsewhere. Without an owner no cloud has any of it. */
async function noteHistoryCleared(db: WrappedUserDb, at: string) {
  await db.runAsync(
    `INSERT OR REPLACE INTO sync_meta (key, value)
     SELECT ?, ? WHERE EXISTS (SELECT 1 FROM sync_meta WHERE key = ?)`,
    [SESSIONS_CLEARED_HERE_KEY, at, DATA_OWNER_KEY],
  );
}

/** Delete selected data categories locally (soft-delete mutable, hard-delete append) and remotely. */
export async function deleteSelectedData(
  db: WrappedUserDb,
  turso: import("@libsql/client/web").Client | null,
  categories: Set<string>,
): Promise<void> {
  const now = new Date().toISOString();

  const deleteHere = async (tx: WrappedUserDb) => {
    // The app makes these lists anew, so only this can tell the cloud that they were deleted.
    if (categories.has("lists")) await noteDeletedLists(tx, now);
    for (const key of categories) {
      const cat = DATA_CATEGORIES[key];
      if (!cat) continue;

      // Soft-delete mutable tables (syncs via updated_at)
      for (const table of cat.mutable) {
        await tx.runAsync(
          `UPDATE ${table} SET deleted_at = ?, updated_at = ? WHERE deleted_at IS NULL`,
          [now, now],
        );
      }
      // Also what earlier builds left of books that were deleted before.
      if (cat.mutable.includes("books"))
        await tx.runAsync(
          `UPDATE books SET raw_content = NULL
           WHERE deleted_at IS NOT NULL AND raw_content IS NOT NULL AND NOT ${IS_DELETION_SENT}`,
        );

      // First, so that nothing is deleted here only
      if (cat.append.includes("practice_sessions")) await noteHistoryCleared(tx, now);

      // Hard-delete append tables, and those of this device only
      for (const table of [...cat.append, ...(cat.local ?? [])]) {
        await tx.runAsync(`DELETE FROM ${table}`);
      }
    }

    // Clear seeding flags so defaults can re-create if user wants
    if (categories.has("lists")) {
      await tx.runAsync(
        `DELETE FROM app_flags WHERE key IN ('default_lists_seeded_v3', 'default_vocab_lists_seeded_v2', 'vocab_lists_by_rank', 'rtk_lessons_seeded')`,
      );
    }
  };
  // None of these tables is a parent. With foreign keys on, SQLite would still look at each row.
  await writeForSure(db, deleteHere, { anyParent: true });
  if (categories.has("lists")) forgetBuiltInLists({ areGone: true });

  // Hard-delete append tables remotely (can't sync deletions for append-only). All at once, as
  // each waits minutes for a cloud that does not answer. Sessions are left to the next sync: this
  // may arrive late, and other devices can have sent some since.
  await Promise.all(
    [...categories]
      .flatMap((key) => DATA_CATEGORIES[key]?.append ?? [])
      .filter((table) => table !== "practice_sessions")
      .map((table) =>
        turso
          ?.execute(`DELETE FROM ${table}`)
          .catch((e) => console.warn(`[DeleteData] Remote delete ${table} failed:`, e)),
      ),
  );
}
