/**
 * Where the learner is in a list studied in order.
 *
 * `lists.study_position` counts the words up to there. It is what syncs and what
 * the other screens show, but a word removed from before the place shifts it. So
 * this device also notes, in `app_flags`, the word it stands for, and which words
 * were failed and not passed since. The note holds for as long as the count is the
 * one it was made with: another device, a restore or a reset writes a new count,
 * and then that says where the learner is.
 */
import { sql, type SQL } from "drizzle-orm";
import type { UserDrizzle } from "@/db/drizzle";
import { startsEdit } from "@/db/web-lock";
import { useListsStore } from "@/stores/lists";

export interface StudyPlace {
  /** The list entry the learner got up to, which may have been removed since. */
  after: string | null;
  /** List entries failed and not passed since. */
  failed: string[];
}

export interface SequentialRow {
  id: string;
  entry_id: number;
  kanji_literal: string | null;
}

/** The order the list is shown and studied in. */
const PLACE = sql`(COALESCE(position, -1), added_at, id)`;
const IN_ORDER = sql`COALESCE(position, -1), added_at, id`;
const REVERSED = sql`COALESCE(position, -1) DESC, added_at DESC, id DESC`;

const placeOf = (entryId: string) =>
  sql`(SELECT COALESCE(position, -1), added_at, id FROM list_entries WHERE id = ${entryId})`;

const wordsOf = (listId: string) => sql`list_id = ${listId} AND deleted_at IS NULL`;

const noteKey = (listId: string) => `study_place:${listId}`;

let lastChange: Promise<unknown> = Promise.resolve();

/** One at a time: each reads the place and then writes it. */
function inTurn<T>(work: () => Promise<T>): Promise<T> {
  const turn = lastChange.then(work, work);
  lastChange = turn;
  return turn;
}

async function firstValue<T>(db: UserDrizzle, query: SQL): Promise<T | undefined> {
  const rows = await db.values<[T]>(query);
  return rows[0]?.[0];
}

const readCount = (db: UserDrizzle, listId: string) =>
  firstValue<number>(db, sql`SELECT study_position FROM lists WHERE id = ${listId}`);

async function readPlace(db: UserDrizzle, listId: string): Promise<StudyPlace> {
  const count = (await startsEdit(readCount(db, listId))) ?? 0;
  const note = await firstValue<string>(
    db,
    sql`SELECT value FROM app_flags WHERE key = ${noteKey(listId)}`,
  );
  const noted: (StudyPlace & { count: number }) | null = note ? JSON.parse(note) : null;
  const failed = noted?.failed ?? [];
  if (noted?.after && noted.count === count) {
    const { after } = noted;
    if (await firstValue(db, sql`SELECT id FROM list_entries WHERE id = ${after}`)) {
      return { after, failed };
    }
  }
  const after = await firstValue<string>(
    db,
    sql`SELECT id FROM (
          SELECT * FROM list_entries WHERE ${wordsOf(listId)} ORDER BY ${IN_ORDER} LIMIT ${count})
        ORDER BY ${REVERSED} LIMIT 1`,
  );
  return { after: after ?? null, failed };
}

/** Live words up to and including the one the learner got to. */
async function countTo(db: UserDrizzle, listId: string, { after }: StudyPlace): Promise<number> {
  if (!after) return 0;
  const count = sql`SELECT COUNT(*) FROM list_entries WHERE ${wordsOf(listId)} AND ${PLACE} <= ${placeOf(after)}`;
  return (await firstValue<number>(db, count)) ?? 0;
}

async function writeNote(db: UserDrizzle, listId: string, place: StudyPlace, count: number) {
  const note = JSON.stringify({ after: place.after, count, failed: place.failed });
  await db.run(
    sql`INSERT OR REPLACE INTO app_flags (key, value) VALUES (${noteKey(listId)}, ${note})`,
  );
}

async function writeCount(db: UserDrizzle, listId: string, count: number) {
  if (count === (await readCount(db, listId))) return;
  const updatedAt = new Date().toISOString();
  await db.run(
    sql`UPDATE lists SET study_position = ${count}, updated_at = ${updatedAt} WHERE id = ${listId}`,
  );
  useListsStore.getState().updateList(listId, { studyPosition: count, updatedAt });
}

/** The count last: refused or cut off before it, the learner is still where they were. */
async function writePlace(db: UserDrizzle, listId: string, place: StudyPlace) {
  const count = await countTo(db, listId, place);
  await writeNote(db, listId, place, count);
  await writeCount(db, listId, count);
}

/** Puts the learner back where they were before an answer, or at the start of the list. */
export const moveToPlace = (db: UserDrizzle, listId: string, place: StudyPlace) =>
  inTurn(() => writePlace(db, listId, place));

/** Moves on past a word that was passed, or notes one that was failed. Returns the place before. */
export function answerInPlace(
  db: UserDrizzle,
  listId: string,
  entryId: string,
  correct: boolean,
): Promise<StudyPlace> {
  return inTurn(async () => {
    const before = await readPlace(db, listId);
    const others = before.failed.filter((id) => id !== entryId);
    // A word that was failed earlier lies before the place, which then stays.
    const further = await firstValue<string>(
      db,
      sql`SELECT id FROM list_entries WHERE id IN (${entryId}, ${before.after})
          ORDER BY ${REVERSED} LIMIT 1`,
    );
    await writePlace(
      db,
      listId,
      correct
        ? { after: further ?? before.after, failed: others }
        : { after: before.after, failed: [...others, entryId] },
    );
    return before;
  });
}

/**
 * The words a session asks next: those failed on the way to the place, then those
 * after it. Past the end of the list it starts over.
 */
export function nextSequentialWords(
  db: UserDrizzle,
  listId: string,
  limit: number,
): Promise<SequentialRow[]> {
  const read = async (where: SQL, count: number): Promise<SequentialRow[]> => {
    const rows = await db.values<[string, number, string | null]>(
      sql`SELECT id, entry_id, kanji_literal FROM list_entries
          WHERE ${wordsOf(listId)} AND ${where} ORDER BY ${IN_ORDER} LIMIT ${count}`,
    );
    return rows.map(([id, entry_id, kanji_literal]) => ({ id, entry_id, kanji_literal }));
  };
  return inTurn(async () => {
    const { after, failed } = await readPlace(db, listId);
    if (!after) return read(sql`1`, limit);
    const again = await read(
      sql`${PLACE} <= ${placeOf(after)} AND id IN (SELECT value FROM json_each(${JSON.stringify(failed)}))`,
      -1,
    );
    const rows = [...again, ...(await read(sql`${PLACE} > ${placeOf(after)}`, limit))];
    if (rows.length > 0) return rows;
    await writePlace(db, listId, { after: null, failed: [] });
    return read(sql`1`, limit);
  });
}

/** Removes words from a list. The learner stays where they were in it. */
export function removeInPlace(
  db: UserDrizzle,
  listId: string,
  remove: () => Promise<unknown>,
): Promise<void> {
  return inTurn(async () => {
    const place = await readPlace(db, listId);
    // Noted before the removal, and the count is right before the note goes by it:
    // cut off at any point, one of the two still says where the learner is.
    if (place.after) await writePlace(db, listId, place);
    await remove();
    if (!place.after) return;
    const count = await countTo(db, listId, place);
    await writeCount(db, listId, count);
    await writeNote(db, listId, place, count);
  });
}
