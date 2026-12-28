import { doubles } from "./damage";
import { isDamageError } from "./db-errors";
import { MUTABLE_TABLES } from "./sync-helpers";
import { writeForSure } from "./sync-local";
import type { WrappedUserDb } from "./user-db";

const FILTER = MUTABLE_TABLES.find((table) => table.name === "list_entries")!.pushFilter;

interface Word {
  list_id: string;
  entry_id: number;
  kanji_literal: string | null;
  newest: string;
}

// By id here and below: a damaged table can hold an entry twice, and a damaged index name it
// twice. Taken for two, it would be kept and then dropped.
// The cloud can have a built-in list under an old id, where a new date would win over its words.
const readWordsAddedTwice = (db: WrappedUserDb) =>
  db.getAllAsync<Word>(
    `SELECT list_id, entry_id, kanji_literal, MAX(updated_at) AS newest
     FROM list_entries WHERE deleted_at IS NULL AND ${FILTER}
       AND list_id IN (SELECT id FROM lists WHERE is_default = 0)
     GROUP BY list_id, entry_id, COALESCE(kanji_literal, '') HAVING MIN(id) < MAX(id)`,
  );

const after = (date: string, ms: number) =>
  `COALESCE(strftime('%Y-%m-%dT%H:%M:%fZ', ${date}, '+0.00${ms} seconds'), updated_at)`;

/**
 * Makes one of a word that two devices each added to a list of the user's. Returns the
 * entries to send. Built-in lists do not sync: see `lib/doubled-words.ts` for those.
 *
 * The last in the list stays, whichever of them a device knows. Whoever studies the list in
 * order and has met only an earlier one is asked again, but skips no word. It is dated after
 * the newest: a removal from before the others were added, which may still be on its way,
 * must not take the word out. A drop is dated less far on, as a device that knows of a later
 * one may drop at the same time what stays here. No date comes from a clock, so any removal
 * by the user after that wins.
 *
 * A damaged database stays as it is where it holds an entry of the word twice, as either could
 * be the true one, and as a whole if SQLite refuses a read or a change. The recovery screen
 * tells of it.
 */
export async function mergeWordsAddedTwice(db: WrappedUserDb): Promise<string[]> {
  try {
    if ((await readWordsAddedTwice(db)).length === 0) return [];
    return await writeForSure(db, merge);
  } catch (err) {
    // The sync would fail here each time, and send nothing any more.
    if (!isDamageError(err)) throw err;
    console.warn("[Sync] Could not make one of words added twice:", String(err));
    return [];
  }
}

async function merge(tx: WrappedUserDb): Promise<string[]> {
  const changed: string[] = [];
  const now = new Date().toISOString();
  const heldTwice = await tx.getAllAsync<{ id: string }>(doubles("list_entries", "id"));
  const unclear = new Set(heldTwice.map((row) => row.id));
  for (const { list_id, entry_id, kanji_literal, newest } of await readWordsAddedTwice(tx)) {
    const rows = await tx.getAllAsync<{ id: string }>(
      `SELECT id FROM list_entries
       WHERE list_id = ? AND entry_id = ? AND kanji_literal IS ? AND deleted_at IS NULL
       GROUP BY id ORDER BY MAX(COALESCE(position, -1)) DESC, MAX(added_at) DESC, id DESC`,
      [list_id, entry_id, kanji_literal],
    );
    if (rows.some((row) => unclear.has(row.id))) continue;
    const [kept, ...dropped] = rows.map((row) => row.id);
    const { changes } = await tx.runAsync(
      `UPDATE list_entries SET updated_at = ${after("?", 2)} WHERE id = ?`,
      [newest, kept],
    );
    // An index has lost it, so it may never have been sent.
    if (changes === 0) continue;
    for (const id of dropped)
      await tx.runAsync(
        `UPDATE list_entries SET deleted_at = ?, updated_at = ${after("updated_at", 1)} WHERE id = ?`,
        [now, id],
      );
    changed.push(kept, ...dropped);
  }
  return changed;
}
