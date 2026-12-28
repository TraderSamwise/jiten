/**
 * Where the learner is in a list studied in order.
 *
 * `lists.study_position` counts the words up to there. It is what syncs and what
 * the other screens show, but a word removed from before the place shifts it. So
 * this device also notes, in `app_flags`, the word that the count stands for, and
 * which words were failed and not passed since. Without a note that still holds,
 * the count is read as of the date of the list row: words removed since then were
 * counted, and those removed before were not.
 *
 * Removing a word therefore never writes the list. A sync takes the newer version
 * of the whole row, so that would undo what was studied meanwhile on another device.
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

interface Note extends StudyPlace {
  /** The list row it was made for. */
  count: number;
  at: string;
  /** Words up to the place that were left when the note was made. */
  left: number;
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

async function readList(db: UserDrizzle, listId: string): Promise<{ count: number; at: string }> {
  const rows = await db.values<[number, string]>(
    sql`SELECT study_position, updated_at FROM lists WHERE id = ${listId}`,
  );
  return { count: rows[0]?.[0] ?? 0, at: rows[0]?.[1] ?? "" };
}

/** Words left up to and including the one the learner got to. */
async function countTo(db: UserDrizzle, listId: string, after: string | null): Promise<number> {
  if (!after) return 0;
  const count = sql`SELECT COUNT(*) FROM list_entries WHERE ${wordsOf(listId)} AND ${PLACE} <= ${placeOf(after)}`;
  return (await firstValue<number>(db, count)) ?? 0;
}

/**
 * Another device can write the same count for another word: it removed one and
 * passed one. The list then has a later date, and fewer words up to the noted
 * one than this device left there.
 */
async function isCurrent(db: UserDrizzle, listId: string, note: Note, at: string) {
  const { after } = note;
  if (!after || !(await firstValue(db, sql`SELECT 1 FROM list_entries WHERE id = ${after}`))) {
    return false;
  }
  return note.at === at || (note.at < at && note.left === (await countTo(db, listId, after)));
}

async function readPlace(db: UserDrizzle, listId: string): Promise<StudyPlace> {
  const { count, at } = await startsEdit(readList(db, listId));
  const value = await firstValue<string>(
    db,
    sql`SELECT value FROM app_flags WHERE key = ${noteKey(listId)}`,
  );
  const note: Note | null = value ? JSON.parse(value) : null;
  const failed = note?.failed ?? [];
  if (note?.count === count && (await isCurrent(db, listId, note, at))) {
    return { after: note.after, failed };
  }
  const after = await firstValue<string>(
    db,
    sql`SELECT id FROM (
          SELECT * FROM list_entries
          WHERE list_id = ${listId} AND (deleted_at IS NULL OR deleted_at > ${at})
          ORDER BY ${IN_ORDER} LIMIT ${count})
        ORDER BY ${REVERSED} LIMIT 1`,
  );
  return { after: after ?? null, failed };
}

async function writeNote(db: UserDrizzle, listId: string, note: Note) {
  await db.run(
    sql`INSERT OR REPLACE INTO app_flags (key, value) VALUES (${noteKey(listId)}, ${JSON.stringify(note)})`,
  );
}

/** Notes the place without moving it, so that the list row stays as it is. */
async function notePlace(db: UserDrizzle, listId: string, place: StudyPlace) {
  const left = await countTo(db, listId, place.after);
  await writeNote(db, listId, { ...place, ...(await readList(db, listId)), left });
}

/** The list last: refused or cut off before it, the learner is still where they were. */
async function writePlace(db: UserDrizzle, listId: string, place: StudyPlace) {
  const count = await countTo(db, listId, place.after);
  const updatedAt = new Date().toISOString();
  await writeNote(db, listId, { ...place, count, at: updatedAt, left: count });
  await db.run(
    sql`UPDATE lists SET study_position = ${count}, updated_at = ${updatedAt} WHERE id = ${listId}`,
  );
  useListsStore.getState().updateList(listId, { studyPosition: count, updatedAt });
}

/** Puts the learner back where they were before an answer. */
export function moveToPlace(db: UserDrizzle, listId: string, place: StudyPlace): Promise<void> {
  return inTurn(async () => {
    const { after } = await readPlace(db, listId);
    await (after === place.after ? notePlace : writePlace)(db, listId, place);
  });
}

/** Moves on past a word that was passed, or notes one that was failed. Returns the place before. */
export function answerInPlace(
  db: UserDrizzle,
  listId: string,
  entryId: string,
  correct: boolean,
): Promise<StudyPlace> {
  return inTurn(async () => {
    const before = await readPlace(db, listId);
    const failed = before.failed.filter((id) => id !== entryId);
    if (!correct) failed.push(entryId);
    // A word that was failed earlier lies before the place, which then stays.
    const after = correct ? ((await laterOf(db, entryId, before.after)) ?? null) : before.after;
    await (after === before.after ? notePlace : writePlace)(db, listId, { after, failed });
    return before;
  });
}

/** Whichever of two list entries comes later in the list. */
const laterOf = (db: UserDrizzle, one: string, other: string | null) =>
  firstValue<string>(
    db,
    sql`SELECT id FROM list_entries WHERE id IN (${one}, ${other}) ORDER BY ${REVERSED} LIMIT 1`,
  );

/** The words after the place, and before them those failed on the way to it. */
async function readWords(
  db: UserDrizzle,
  listId: string,
  { after, failed }: StudyPlace,
  limit: number,
): Promise<SequentialRow[]> {
  const read = async (where: SQL, count: number) => {
    const rows = await db.values<[string, number, string | null]>(
      sql`SELECT id, entry_id, kanji_literal FROM list_entries
          WHERE ${wordsOf(listId)} AND ${where} ORDER BY ${IN_ORDER} LIMIT ${count}`,
    );
    return rows.map(([id, entry_id, kanji_literal]) => ({ id, entry_id, kanji_literal }));
  };
  if (!after) return read(sql`1`, limit);
  const again = await read(
    sql`${PLACE} <= ${placeOf(after)} AND id IN (SELECT value FROM json_each(${JSON.stringify(failed)}))`,
    -1,
  );
  return [...again, ...(await read(sql`${PLACE} > ${placeOf(after)}`, limit))];
}

/**
 * The cards a session asks next, starting over past the end of the list. `show`
 * makes them, and leaves out words the dictionary lacks. Those are passed over,
 * but the place stays until there is a card: a fuller dictionary may be coming.
 */
export function nextSequentialCards<T>(
  db: UserDrizzle,
  listId: string,
  limit: number,
  show: (rows: SequentialRow[]) => Promise<T[]>,
): Promise<T[]> {
  return inTurn(async () => {
    let place = await readPlace(db, listId);
    let startedOver = false;
    while (true) {
      const rows = await readWords(db, listId, place, limit);
      const cards = rows.length > 0 ? await show(rows) : [];
      if (cards.length > 0) {
        if (startedOver) await writePlace(db, listId, { after: null, failed: [] });
        return cards;
      }
      if (rows.length > 0) {
        const last = await laterOf(db, rows[rows.length - 1].id, place.after);
        place = { after: last ?? null, failed: [] };
      } else if (place.after && !startedOver) {
        startedOver = true;
        place = { after: null, failed: [] };
      } else {
        return [];
      }
    }
  });
}

/** Removes words from a list, and notes how many are left up to the learner's place. */
export function removeInPlace(
  db: UserDrizzle,
  listId: string,
  remove: () => Promise<unknown>,
): Promise<void> {
  return inTurn(async () => {
    const place = await readPlace(db, listId);
    await remove();
    if (place.after) await notePlace(db, listId, place);
  });
}
