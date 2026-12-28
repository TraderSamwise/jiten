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
const NEXT_VERSION = (at: string) =>
  `COALESCE(strftime('%Y-%m-%dT%H:%M:%fZ', ${at}, '+0.001 seconds'), ${at})`;

const drop = (db: Db, table: string, where: string, params: any[]) =>
  db.runAsync(
    `UPDATE ${table} SET deleted_at = ?, updated_at = ${NEXT_VERSION("updated_at")}
     WHERE deleted_at IS NULL AND ${where}`,
    [new Date().toISOString(), ...params],
  );

/**
 * Gives the built-in lists and the starter book, which used to get random ids, their
 * fixed ones. Two made under one name become one. Runs once, and again after a hard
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

async function fixStarterBook(db: Db) {
  const fixedId = makeDefaultListId("yume-juuya");
  // Books come from the cloud without a text if they are built in. This one is known.
  await db.runAsync(
    `UPDATE books SET raw_content = ?
     WHERE is_default = 1 AND raw_content IS NULL AND deleted_at IS NULL`,
    [STARTER_BOOK_CONTENT],
  );
  // A row that has the fixed id already keeps it, as other devices know it by that.
  // Builds before March 2026 noted the place in `scroll_position`.
  const books = await db.getAllAsync<{ id: string; live: number; wasRead: number }>(
    `SELECT id, deleted_at IS NULL AS live, char_offset > 0 OR scroll_position > 0 AS wasRead
     FROM books WHERE is_default = 1
     ORDER BY id = ? DESC, live DESC, wasRead DESC, updated_at DESC, id`,
    [fixedId],
  );
  const [kept, ...others] = books;
  if (!kept) return;
  if (kept.id !== fixedId) {
    await copyPins(db, kept.id, fixedId);
    await db.runAsync("UPDATE books SET id = ? WHERE id = ?", [fixedId, kept.id]);
    // The cloud may have it under the old id, and would bring it back beside this one.
    await db.runAsync(
      `INSERT INTO books (id, title, is_default, created_at, updated_at, deleted_at)
       SELECT ?, title, 1, created_at, ${NEXT_VERSION("updated_at")}, ? FROM books
       WHERE id = ? AND EXISTS (SELECT 1 FROM sync_meta WHERE key = 'remote_schema_version')`,
      [kept.id, new Date().toISOString(), fixedId],
    );
  }
  for (const other of others) {
    if (!other.live) continue;
    // Deleted, or at another place: then this one stays, as an ordinary book of the user's.
    if (!kept.live || (kept.wasRead && other.wasRead)) {
      await db.runAsync(
        `UPDATE books SET is_default = 0, updated_at = ${NEXT_VERSION("updated_at")} WHERE id = ?`,
        [other.id],
      );
      continue;
    }
    if (other.wasRead) {
      await takePlace(db, other.id, fixedId);
      kept.wasRead = 1;
    }
    await copyPins(db, other.id, fixedId);
    await drop(db, "books", "id = ?", [other.id]);
  }
}

const takePlace = (db: Db, from: string, to: string) =>
  db.runAsync(
    `UPDATE books SET
       (char_offset, total_chars, scroll_position, read_complete, last_read_at, updated_at) =
       (SELECT it.char_offset, it.total_chars, it.scroll_position, it.read_complete,
          it.last_read_at, ${NEXT_VERSION("MAX(it.updated_at, books.updated_at)")}
        FROM books AS it WHERE it.id = ?)
     WHERE id = ?`,
    [from, to],
  );

/** A pin's id is made from its book's. Where both books have one, the pin there stays. */
const copyPins = (db: Db, from: string, to: string) =>
  db.runAsync(
    `INSERT OR IGNORE INTO furigana_pins
       (id, book_id, surface, reading, created_at, updated_at, deleted_at)
     SELECT ? || surface, ?, surface, reading, created_at, updated_at, deleted_at
     FROM furigana_pins WHERE book_id = ?`,
    [pinId(to, ""), to, from],
  );
