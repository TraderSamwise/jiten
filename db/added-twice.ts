import { MUTABLE_TABLES } from "./sync-helpers";
import { writeForSure } from "./sync-local";
import type { WrappedUserDb } from "./user-db";

const FILTER = MUTABLE_TABLES.find((table) => table.name === "list_entries")!.pushFilter;
const WORD = "list_id, entry_id, COALESCE(kanji_literal, '')";

interface Double {
  list_id: string;
  entry_id: number;
  kanji_literal: string | null;
  kept: string;
  newest: string;
}

const readDoubles = (db: WrappedUserDb) =>
  db.getAllAsync<Double>(
    `SELECT list_id, entry_id, kanji_literal, MIN(id) AS kept, MAX(updated_at) AS newest
     FROM list_entries WHERE deleted_at IS NULL AND ${FILTER}
     GROUP BY ${WORD} HAVING COUNT(*) > 1`,
  );

const after = (date: string) =>
  `COALESCE(strftime('%Y-%m-%dT%H:%M:%fZ', ${date}, '+0.001 seconds'), updated_at)`;

/**
 * Makes one of a word that two devices each added to a list of the user's. Returns the
 * entries to send. Built-in lists do not sync: see `lib/doubled-words.ts` for those.
 *
 * Every device keeps the lowest id, whichever of them it knows. The kept entry is dated
 * after the newest: a removal of it from before the others were added, which may still be
 * on its way, must not take the word out. All dates follow from the entries, so a removal
 * after that wins, and devices that do this at the same time agree.
 */
export async function mergeWordsAddedTwice(db: WrappedUserDb): Promise<string[]> {
  if ((await readDoubles(db)).length === 0) return [];
  return writeForSure(db, async (tx) => {
    const changed: string[] = [];
    // One date each: several words with the same say that their list was deleted.
    let deletedAt = Date.now();
    for (const { list_id, entry_id, kanji_literal, kept, newest } of await readDoubles(tx)) {
      const rows = await tx.getAllAsync<{ id: string }>(
        `SELECT id FROM list_entries
         WHERE list_id = ? AND entry_id = ? AND kanji_literal IS ? AND deleted_at IS NULL`,
        [list_id, entry_id, kanji_literal],
      );
      for (const { id } of rows) {
        if (id === kept)
          await tx.runAsync(`UPDATE list_entries SET updated_at = ${after("?")} WHERE id = ?`, [
            newest,
            id,
          ]);
        else
          await tx.runAsync(
            `UPDATE list_entries SET deleted_at = ?, updated_at = ${after("updated_at")} WHERE id = ?`,
            [new Date(deletedAt++).toISOString(), id],
          );
        changed.push(id);
      }
    }
    return changed;
  });
}
