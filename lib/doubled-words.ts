import { writeForSure } from "@/db/sync-local";
import type { WrappedUserDb } from "@/db/user-db";
import type { PracticeMode } from "./practice-logger";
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
    await writeForSure(db, dropDoublesIn);
  });
}

/** For a transaction already under way, while nobody studies. */
export async function dropDoublesIn(tx: WrappedUserDb): Promise<void> {
  for (const list of await readDoubled(tx)) await dropDoublesOf(tx, list);
}

const readDoubled = (db: WrappedUserDb) =>
  db.getAllAsync<DoubledList>(
    `SELECT id, study_position, updated_at FROM lists WHERE id IN (
       SELECT list_id FROM list_entries
       WHERE deleted_at IS NULL AND list_id IN (SELECT id FROM lists WHERE is_default = 1)
       GROUP BY list_id, entry_id, kanji_literal HAVING COUNT(*) > 1)`,
  );

interface Word {
  entry_id: number;
  kanji_literal?: string | null;
}

export const wordOf = (word: Word) => `${word.entry_id}:${word.kanji_literal ?? ""}`;

interface Answer extends Word {
  practice_mode: string;
}

/** What the study screen logs. Games ask in an order of their own. */
const STUDY_MODES: PracticeMode[] = ["flashcard", "typing_flashcard", "voice"];

/**
 * The place in a doubled list, given in order, as a count of its words. The stored count may
 * be from before it was doubled or from after. A word that was never answered was not passed,
 * so the place is at the last one answered, but not before that of a count from after. Answers
 * to kanji were not logged before 29 December 2026, so without them nothing is known.
 */
export function countInWords(entries: Word[], count: number, answers: Answer[]): number {
  const words = [...new Set(entries.map(wordOf))];
  const ifDoubled = new Set(entries.slice(0, count).map(wordOf)).size;
  if (count > words.length) return ifDoubled;
  const studied = answers.filter(
    (answer) =>
      answer.kanji_literal == null && (STUDY_MODES as string[]).includes(answer.practice_mode),
  );
  if (studied.length === 0) return count;
  const answered = new Set(studied.map(wordOf));
  let place = count;
  while (place > ifDoubled && !answered.has(words[place - 1])) place--;
  return place;
}

/** Built-in lists never sync, so no row has to stay to say that it is gone. */
async function dropDoublesOf(db: WrappedUserDb, { id, study_position, updated_at }: DoubledList) {
  const entries = await db.getAllAsync<Word & { id: string }>(
    `SELECT id, entry_id, kanji_literal FROM list_entries
     WHERE list_id = ? AND deleted_at IS NULL ORDER BY COALESCE(position, -1), added_at, id`,
    [id],
  );
  const firstOf = new Map<string, string>();
  const staysFor = new Map<string, string>();
  const wordsUpTo = new Map<string, number>();
  for (const entry of entries) {
    const word = wordOf(entry);
    if (!firstOf.has(word)) firstOf.set(word, entry.id);
    staysFor.set(entry.id, firstOf.get(word)!);
    wordsUpTo.set(entry.id, firstOf.size);
  }
  const stay = [...firstOf.values()];

  const row = await db.getFirstAsync<{ value: string }>(
    "SELECT value FROM app_flags WHERE key = ?",
    [noteKey(id)],
  );
  const note: Note | null = row ? JSON.parse(row.value) : null;
  const isNoted = note?.at === updated_at && note.count === study_position;
  // An earlier build noted no `upTo`, as the count went up to `after`.
  const upTo = note?.upTo === undefined ? note?.after : note.upTo;
  const noted = isNoted && note.after ? (upTo ? wordsUpTo.get(upTo) : 0) : undefined;
  const count =
    noted ??
    countInWords(
      entries,
      study_position,
      await db.getAllAsync<Answer>(
        "SELECT DISTINCT entry_id, kanji_literal, practice_mode FROM practice_events WHERE list_id = ?",
        [id],
      ),
    );

  if (note) {
    const staying = (ids: string[]) => [...new Set(ids.map((id) => staysFor.get(id) ?? id))];
    // Not the first copy of a word, which can lie far before it.
    const last = (words = 0) => stay[words - 1] ?? null;
    const kept: Note = {
      ...note,
      owed: staying(note.owed),
      failed: staying(note.failed ?? []),
      ...(noted !== undefined && {
        count,
        upTo: last(count),
        after: last(wordsUpTo.get(note.after!)) ?? note.after,
      }),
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
    [id, JSON.stringify(stay)],
  );
}
