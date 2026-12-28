import { writeForSure } from "@/db/sync-local";
import type { WrappedUserDb } from "@/db/user-db";
import { inTurn, noteKey, type Note } from "./study-place";

interface DoubledList {
  id: string;
  study_position: number;
  updated_at: string;
}

/**
 * Leaves each word of a built-in list once. Restoring a backup used to add its words
 * beside those the list had. Cards belong to a word, not to its entry, so all stay.
 */
export function dropDoubledWords(db: WrappedUserDb): Promise<void> {
  return inTurn(async () => {
    if ((await readDoubled(db)).length === 0) return;
    await writeForSure(db, async (tx) => {
      for (const list of await readDoubled(tx)) await dropDoublesOf(tx, list);
    });
  });
}

const readDoubled = (db: WrappedUserDb) =>
  db.getAllAsync<DoubledList>(
    `SELECT id, study_position, updated_at FROM lists WHERE id IN (
       SELECT list_id FROM list_entries
       WHERE deleted_at IS NULL AND list_id IN (SELECT id FROM lists WHERE is_default = 1)
       GROUP BY list_id, entry_id, kanji_literal HAVING COUNT(*) > 1)`,
  );

/** Built-in lists never sync, so no row has to stay to say that it is gone. */
async function dropDoublesOf(db: WrappedUserDb, { id, study_position, updated_at }: DoubledList) {
  const entries = await db.getAllAsync<{ id: string; word: string }>(
    `SELECT id, entry_id || ':' || COALESCE(kanji_literal, '') AS word FROM list_entries
     WHERE list_id = ? AND deleted_at IS NULL ORDER BY COALESCE(position, -1), added_at, id`,
    [id],
  );
  const firstOf = new Map<string, string>();
  const staysFor = new Map<string, string>();
  const wordsUpTo = new Map<string, number>();
  for (const entry of entries) {
    if (!firstOf.has(entry.word)) firstOf.set(entry.word, entry.id);
    staysFor.set(entry.id, firstOf.get(entry.word)!);
    wordsUpTo.set(entry.id, firstOf.size);
  }

  const row = await db.getFirstAsync<{ value: string }>(
    "SELECT value FROM app_flags WHERE key = ?",
    [noteKey(id)],
  );
  const note: Note | null = row ? JSON.parse(row.value) : null;
  // Without a note of this version, the count may come from a list that was not doubled, and
  // stays. Only one beyond the last word was surely counted with the doubles.
  let after: string | null | undefined = null;
  if (note?.at === updated_at) after = note.after;
  else if (study_position > firstOf.size)
    after = entries[Math.min(study_position, entries.length) - 1].id;
  const count = (after && wordsUpTo.get(after)) || study_position;

  if (note) {
    const stays = (entryId: string) => staysFor.get(entryId) ?? entryId;
    const kept: Note = {
      ...note,
      after: note.after && stays(note.after),
      owed: [...new Set(note.owed.map(stays))],
      count: note.at === updated_at ? count : note.count,
    };
    await db.runAsync("UPDATE app_flags SET value = ? WHERE key = ?", [
      JSON.stringify(kept),
      noteKey(id),
    ]);
  }
  if (count !== study_position)
    await db.runAsync("UPDATE lists SET study_position = ? WHERE id = ?", [count, id]);
  await db.runAsync(
    `DELETE FROM list_entries WHERE list_id = ? AND deleted_at IS NULL
       AND id NOT IN (SELECT value FROM json_each(?))`,
    [id, JSON.stringify([...firstOf.values()])],
  );
}
