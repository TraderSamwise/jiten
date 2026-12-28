import { STARTER_BOOK_CONTENT } from "@/lib/starter-book-content";
import { pinId } from "@/lib/furigana-pins";
import { makeDefaultListId } from "@/lib/seed-default-lists";
import { captureException } from "@/lib/sentry";
import { isClosedUserDbConnectionError } from "./db-errors";
import { generateId } from "./helpers";
import { writeTogether } from "./sync-local";
import { isDatabaseElsewhere } from "./web-lock";

/** What the app's handle and the web driver itself both offer. */
interface Db {
  getAllAsync<T>(sql: string, params: any[]): Promise<T[]>;
  getFirstAsync<T>(sql: string, params: any[]): Promise<T | null>;
  runAsync(sql: string): Promise<unknown>;
  runAsync(sql: string, params: any[]): Promise<unknown>;
}

/**
 * Just after the version seen here. A device back after months must not win over what was
 * read on another since, which dating its changes today would do.
 */
const NEXT_VERSION =
  "COALESCE(strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0.001 seconds'), updated_at)";

const drop = (db: Db, table: string, where: string, params: any[]) =>
  db.runAsync(
    `UPDATE ${table} SET deleted_at = ?, updated_at = ${NEXT_VERSION}
     WHERE deleted_at IS NULL AND ${where}`,
    [new Date().toISOString(), ...params],
  );

/**
 * Gives the built-in lists and the starter book, which used to get random ids, their
 * fixed ones, and does away with doubles. Runs once, and again after a hard
 * sync, which clears the flag: the rows may have come from the cloud.
 *
 * It is all done or not at all, and never stops the launch. The flag is part of it,
 * so the next launch tries again.
 */
export async function giveDefaultsFixedIds(db: Db): Promise<void> {
  try {
    const done = await db.getFirstAsync(
      "SELECT value FROM app_flags WHERE key = 'default_ids_migrated'",
      [],
    );
    if (done) return;
    await writeTogether(db, async () => {
      // Words and cards move to the new id before their list does. Ends with the transaction.
      await db.runAsync("PRAGMA defer_foreign_keys = ON");
      await fixLists(db);
      await fixStarterBook(db);
      await db.runAsync(
        "INSERT OR REPLACE INTO app_flags (key, value) VALUES ('default_ids_migrated', '1')",
      );
    });
    // Native hides a failed COMMIT, which would leave the app's own writes in this transaction.
    await db.runAsync("ROLLBACK").catch(() => {});
  } catch (err) {
    console.warn("[UserDB] default id migration failed:", String(err));
    // The account or another window took the database away: nothing is wrong.
    if (isClosedUserDbConnectionError(err) || isDatabaseElsewhere()) return;
    captureException(err, { tags: { type: "database", source: "default_ids" } });
  }
}

const OF_A_LIST = [
  ...["list_entries", "srs_cards", "review_marks", "game_scores"],
  ...["practice_events", "practice_sessions", "confusion_events"],
];

async function fixLists(db: Db) {
  // Of two, the one in use keeps its settings and place.
  const lists = await db.getAllAsync<{ id: string; name: string }>(
    `SELECT id, name FROM lists WHERE is_default = 1
     ORDER BY deleted_at IS NOT NULL, updated_at DESC, id`,
    [],
  );
  const sameName = new Map<string, string[]>();
  for (const { id, name } of lists) {
    const fixedId = makeDefaultListId(name);
    sameName.set(fixedId, [...(sameName.get(fixedId) ?? []), id]);
  }
  for (const [fixedId, [first, ...others]] of sameName) {
    for (const id of [first, ...others]) {
      if (id === fixedId) continue;
      for (const table of OF_A_LIST)
        await db.runAsync(`UPDATE ${table} SET list_id = ? WHERE list_id = ?`, [fixedId, id]);
    }
    const rename = (from: string, to: string) =>
      db.runAsync("UPDATE lists SET id = ? WHERE id = ?", [to, from]);
    // Builds that stopped halfway on web left the fixed id with whichever came first.
    const aside = generateId();
    if (others.includes(fixedId)) await rename(fixedId, aside);
    if (first !== fixedId) await rename(first, fixedId);
    const doubles = others.map((id) => (id === fixedId ? aside : id));
    if (doubles.length > 0) await dropDoubles(db, fixedId, doubles);
  }
}

/**
 * Built-in lists and their words never sync, so nothing is lost elsewhere. Their cards
 * do, and all stay: `dropSpareCards`, before a study session, drops those it safely can.
 */
async function dropDoubles(db: Db, listId: string, doubles: string[]) {
  const marks = doubles.map(() => "?").join(", ");
  await drop(db, "lists", `id IN (${marks})`, doubles);
  // Ranked in one pass, since a built-in list has thousands of words.
  await drop(
    db,
    "list_entries",
    `id IN (SELECT id FROM (
       SELECT id, ROW_NUMBER() OVER (
         PARTITION BY entry_id, kanji_literal ORDER BY position, added_at, id) AS nth
       FROM list_entries WHERE list_id = ? AND deleted_at IS NULL) WHERE nth > 1)`,
    [listId],
  );
}

/**
 * Other devices may write to the same ids, and then only the newest place of each is kept.
 * So a place never moves from one book to another, and the fixed id goes to a copy without
 * one, or to that read longest ago. Only a double that nobody has touched is dropped.
 */
async function fixStarterBook(db: Db) {
  const fixedId = makeDefaultListId("yume-juuya");
  // Books come from the cloud without a text if they are built in. This one is known.
  await db.runAsync(
    `UPDATE books SET raw_content = ?
     WHERE is_default = 1 AND raw_content IS NULL AND deleted_at IS NULL`,
    [STARTER_BOOK_CONTENT],
  );
  // Builds before March 2026 noted the place in `scroll_position`.
  const books = await db.getAllAsync<{
    id: string;
    live: number;
    saved: number;
    used: number;
  }>(
    `SELECT id, saved, deleted_at IS NULL AS live, char_offset > 0 OR scroll_position > 0
       OR id IN (SELECT book_id FROM furigana_pins WHERE deleted_at IS NULL) AS used
     FROM books WHERE is_default = 1
     ORDER BY id = ? DESC, live DESC, used, updated_at, id`,
    [fixedId],
  );
  if (books.length === 0) return;
  let [starter, ...others] = books;
  const hasSynced = await db.getFirstAsync(
    "SELECT 1 FROM sync_meta WHERE key = 'remote_schema_version'",
    [],
  );
  if (starter.id !== fixedId && hasSynced) {
    // The cloud may know these by their ids, and would bring back one that is renamed. So all
    // are doubles of a new starter book, which the library makes if the user removed none.
    const wanted = books.every((book) => book.live && book.saved);
    await db.runAsync(
      wanted
        ? "DELETE FROM app_flags WHERE key = 'default_book_seeded'"
        : "INSERT OR REPLACE INTO app_flags (key, value) VALUES ('default_book_seeded', '1')",
    );
    starter = { id: fixedId, live: Number(wanted), saved: 1, used: 0 };
    others = books;
  } else if (starter.id !== fixedId) {
    // A pin's id is made from its book's.
    await db.runAsync(
      `INSERT OR IGNORE INTO furigana_pins
         (id, book_id, surface, reading, created_at, updated_at, deleted_at)
       SELECT ? || surface, ?, surface, reading, created_at, updated_at, deleted_at
       FROM furigana_pins WHERE book_id = ?`,
      [pinId(fixedId, ""), fixedId, starter.id],
    );
    await db.runAsync("UPDATE books SET id = ? WHERE id = ?", [fixedId, starter.id]);
  }
  for (const other of others) {
    if (!other.live) continue;
    if (!other.used && starter.live && starter.saved >= other.saved) {
      await drop(db, "books", "id = ?", [other.id]);
      continue;
    }
    // From now on an ordinary book of the user's, which syncs with its text.
    await db.runAsync(
      `UPDATE books SET is_default = 0, updated_at = ${NEXT_VERSION} WHERE id = ?`,
      [other.id],
    );
  }
}
