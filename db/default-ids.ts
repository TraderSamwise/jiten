import { dropDoublesIn } from "@/lib/doubled-words";
import { movePlace } from "@/lib/study-place";
import { STARTER_BOOK_CONTENT } from "@/lib/starter-book-content";
import { pinId } from "@/lib/furigana-pins";
import { makeDefaultListId, UNTOUCHED_DATE } from "@/lib/seed-default-lists";
import { captureException } from "@/lib/sentry";
import { isClosedUserDbConnectionError } from "./db-errors";
import { getUserDrizzle } from "./drizzle";
import { generateId } from "./helpers";
import { CARDS_MOVED_KEY, COMPARED_VERSION_KEY, writeForSure } from "./sync-local";
import type { WrappedUserDb } from "./user-db";
import { isDatabaseElsewhere } from "./web-lock";

/**
 * Just after the version seen here. A device back after months must not win over what was
 * read on another since, which dating its changes today would do.
 */
export const NEXT_VERSION =
  "COALESCE(strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0.001 seconds'), updated_at)";

/**
 * Gives the built-in lists and the starter book, which used to get random ids, their
 * fixed ones, and does away with doubles. Runs once, and again after a hard
 * sync, which clears the flag: the rows may have come from the cloud.
 *
 * It is all done or not at all, and never stops the launch. The flag is part of it,
 * so the next launch tries again.
 */
export async function giveDefaultsFixedIds(db: WrappedUserDb): Promise<void> {
  try {
    // All of it in one turn, as an error there does not bring up the recovery screen.
    await db.alone(async (own) => {
      const done = await own.getFirstAsync(
        "SELECT value FROM app_flags WHERE key = 'default_ids_migrated'",
      );
      if (done) return;
      await writeForSure(own, async (tx) => {
        // Words and cards move to the new id before their list does. Ends with the transaction.
        await tx.runAsync("PRAGMA defer_foreign_keys = ON");
        await fixLists(tx);
        await fixStarterBook(tx);
        await tx.runAsync(
          "INSERT OR REPLACE INTO app_flags (key, value) VALUES ('default_ids_migrated', '1')",
        );
      });
    });
  } catch (err) {
    console.warn("[UserDB] default id migration failed:", String(err));
    // The account or another window took the database away: nothing is wrong.
    if (isClosedUserDbConnectionError(err) || isDatabaseElsewhere()) return;
    captureException(err, { tags: { type: "database", source: "default_ids" } });
  }
}

const OF_A_LIST = [
  ...["list_entries", "review_marks", "game_scores"],
  ...["practice_events", "practice_sessions", "confusion_events"],
];

/**
 * The cloud and other devices have to hear of it, or the cards are in no list there. So the
 * next sync compares, as the new dates are old too, once `moveCardsInCloud` has moved those
 * reviewed elsewhere since. Cards dated as untouched were never sent.
 */
async function moveCards(db: WrappedUserDb, from: string, to: string) {
  const { changes } = await db.runAsync(
    `UPDATE srs_cards SET list_id = ?,
       updated_at = CASE updated_at WHEN '${UNTOUCHED_DATE}' THEN updated_at ELSE ${NEXT_VERSION} END
     WHERE list_id = ?`,
    [to, from],
  );
  if (changes > 0)
    await db.runAsync("DELETE FROM sync_meta WHERE key IN (?, ?)", [
      COMPARED_VERSION_KEY,
      CARDS_MOVED_KEY,
    ]);
}

/** All cards stay, as they do sync: `dropSpareCards`, before a study session, drops spare ones. */
async function fixLists(db: WrappedUserDb) {
  // First, while each list has only its own answers to say what its count means.
  await dropDoublesIn(db);
  // Of two, the one in use keeps its settings and place.
  const lists = await db.getAllAsync<{ id: string; name: string }>(
    `SELECT id, name FROM lists WHERE is_default = 1
     ORDER BY deleted_at IS NOT NULL, updated_at DESC, id`,
  );
  const sameName = new Map<string, string[]>();
  for (const { id, name } of lists) {
    const fixedId = makeDefaultListId(name);
    sameName.set(fixedId, [...(sameName.get(fixedId) ?? []), id]);
  }
  for (const [fixedId, [first, ...others]] of sameName) {
    await movePlace(getUserDrizzle(db), first, fixedId);
    // Its words stay as they are, in their order, and it gets those that only a double has.
    // Built-in lists never sync, so no row has to stay to say that a word is gone.
    for (const id of others) {
      await db.runAsync(
        `DELETE FROM list_entries WHERE list_id = ? AND (deleted_at IS NOT NULL
           OR (entry_id, COALESCE(kanji_literal, '')) IN (
             SELECT entry_id, COALESCE(kanji_literal, '') FROM list_entries
             WHERE list_id = ? AND deleted_at IS NULL))`,
        [id, first],
      );
      await db.runAsync("UPDATE list_entries SET list_id = ? WHERE list_id = ?", [first, id]);
    }
    for (const id of [first, ...others]) {
      if (id === fixedId) continue;
      await moveCards(db, id, fixedId);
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
    for (const id of doubles)
      await db.runAsync(
        `UPDATE lists SET deleted_at = ?, updated_at = ${NEXT_VERSION}
         WHERE id = ? AND deleted_at IS NULL`,
        [new Date().toISOString(), id],
      );
  }
}

/**
 * On a device that has synced, the cloud and other devices may know these books by their
 * ids. One renamed here would come back, and one dropped here may be the only one there. So
 * they stay as they are.
 *
 * Elsewhere a place still never moves from one book to another, as the newest one of each id
 * wins later. The fixed id goes to a copy without a place, or to that read longest ago, and
 * only a double that nobody has touched is dropped.
 */
async function fixStarterBook(db: WrappedUserDb) {
  const fixedId = makeDefaultListId("yume-juuya");
  // Builds before March 2026 noted the place in `scroll_position`.
  const books = await db.getAllAsync<{
    id: string;
    live: number;
    saved: number;
    used: number;
    updated_at: string;
  }>(
    `SELECT id, saved, updated_at, deleted_at IS NULL AS live,
       char_offset > 0 OR scroll_position > 0
         OR id IN (SELECT book_id FROM furigana_pins WHERE deleted_at IS NULL) AS used
     FROM books WHERE is_default = 1
     ORDER BY id = ? DESC, live DESC, used, updated_at, id`,
    [fixedId],
  );
  if (books.length === 0) return;
  const [starter, ...others] = books;
  const hasSynced = await db.getFirstAsync(
    "SELECT 1 FROM sync_meta WHERE key = 'remote_schema_version'",
  );
  if (hasSynced) {
    // The library makes no other, also if the user removed the one there is.
    await db.runAsync(
      "INSERT OR REPLACE INTO app_flags (key, value) VALUES ('default_book_seeded', '1')",
    );
    // It may have made one since the hard sync. That was never sent, so no one misses it.
    const isNew = starter.id === fixedId && starter.updated_at === UNTOUCHED_DATE && !starter.used;
    if (isNew && others.some((other) => other.live && other.saved))
      await db.runAsync("DELETE FROM books WHERE id = ?", [fixedId]);
    return;
  }
  if (starter.id !== fixedId) {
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
    const unwanted = !other.used && starter.live && starter.saved >= other.saved;
    // One that stays is an ordinary book of the user's from now on, which syncs with its text.
    // One that goes is not built in either, or it would look like a starter the user deleted.
    await db.runAsync(
      `UPDATE books SET is_default = 0, raw_content = COALESCE(raw_content, ?), deleted_at = ?,
         updated_at = ${NEXT_VERSION}
       WHERE id = ?`,
      [STARTER_BOOK_CONTENT, unwanted ? new Date().toISOString() : null, other.id],
    );
  }
}
