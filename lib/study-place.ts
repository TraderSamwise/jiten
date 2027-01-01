/**
 * Where the learner is in a list studied in order.
 *
 * `lists.study_position` counts the words up to there, as of the date of the list
 * row: words removed since then were counted, those removed before were not. The
 * count is what syncs. So whatever writes the list row has to write the count that
 * is right by then, through `changeList()`. Removing a word does not write it: a
 * sync takes the newer version of the whole row, and that would undo what was
 * studied meanwhile on another device.
 *
 * This device also notes, in `app_flags`, which word the count of the row it wrote
 * stands for, and which words before the place it has yet to ask again.
 */
import { sql, type SQL } from "drizzle-orm";
import type { UserDrizzle } from "@/db/drizzle";
import { startsEdit } from "@/db/web-lock";
import { STUDY_PLACE } from "@/lib/list-scope";
import { useListsStore } from "@/stores/lists";

interface StudyPlace {
  /** The list entry the learner got up to, which may have been removed since. */
  after: string | null;
  /** Entries to ask again: failed and not passed since, or not in the dictionary then. */
  owed: string[];
  /** What was learned before the list was begun again. */
  earlier: EarlierRounds | null;
}

interface EarlierRounds {
  /** How often the list was finished. */
  times: number;
  /** The last entry that was reached. Words added behind it since are new. */
  upTo: string;
  /** Entries before it that were never asked, as the dictionary lacked them. */
  without: string[];
}

/** With the version of the list row it is about. Another one says itself where the learner is. */
export interface Note extends StudyPlace {
  count: number;
  at: string;
  /** How it was before the list was begun again, which counts if the list row was not written. */
  previous?: Note;
}

/** What an answer did to the place, for taking it back. */
export interface PlacedAnswer {
  entryId: string;
  wasOwed: boolean;
  from: string | null;
  to: string | null;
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

export const noteKey = (listId: string) => `${STUDY_PLACE}${listId}`;

let lastChange: Promise<unknown> = Promise.resolve();

/** One at a time: each reads the place and then writes it. */
export function inTurn<T>(work: () => Promise<T>): Promise<T> {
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

const isThere = async (db: UserDrizzle, entryId: string) =>
  !!(await firstValue(db, sql`SELECT 1 FROM list_entries WHERE id = ${entryId}`));

/** Of a word that two devices added, one entry goes. What was owed to it goes to the other. */
async function stillThere(db: UserDrizzle, owed: string[]): Promise<string[]> {
  if (owed.length === 0) return owed;
  const rows = await db.values<[string]>(
    sql`SELECT COALESCE((
          SELECT other.id FROM list_entries gone JOIN list_entries other
            ON other.list_id = gone.list_id AND other.entry_id = gone.entry_id
              AND other.kanji_literal IS gone.kanji_literal AND other.deleted_at IS NULL
          WHERE gone.id = value AND gone.deleted_at IS NOT NULL), value)
        FROM json_each(${JSON.stringify(owed)})`,
  );
  return [...new Set(rows.map(([id]) => id))];
}

/** For a change, and with `isEdit` false for a page that only shows it. */
async function readPlace(db: UserDrizzle, listId: string, isEdit = true): Promise<Note> {
  const reading = readList(db, listId);
  const { count, at } = await (isEdit ? startsEdit(reading) : reading);
  const value = await firstValue<string>(
    db,
    sql`SELECT value FROM app_flags WHERE key = ${noteKey(listId)}`,
  );
  const isOfRow = (one?: Note | null) => one?.count === count && one.at === at;
  const stored: Note | null = value ? JSON.parse(value) : null;
  const note = isOfRow(stored?.previous) ? stored!.previous! : stored;
  // A place at the beginning that is not from here: the list was reset elsewhere, or made anew.
  const isForgotten = count === 0 && !isOfRow(note);
  const earlier = isForgotten ? null : (note?.earlier ?? null); // an earlier build wrote none
  const owed = await stillThere(db, note?.owed ?? []);
  if (note?.after && isOfRow(note)) {
    const { after } = note;
    if (await isThere(db, after)) {
      return { after, owed, earlier, count, at };
    }
  }
  const after = await firstValue<string>(
    db,
    sql`SELECT id FROM (
          SELECT * FROM list_entries
          WHERE list_id = ${listId} AND (deleted_at IS NULL OR deleted_at > ${at})
          ORDER BY ${IN_ORDER} LIMIT ${count})
        ORDER BY ${REVERSED} LIMIT 1`,
  );
  return { after: after ?? null, owed, earlier, count, at };
}

/** On its own it does not move the place, so that the list row stays as it is. */
async function writeNote(db: UserDrizzle, listId: string, note: Note) {
  await db.run(
    sql`INSERT OR REPLACE INTO app_flags (key, value) VALUES (${noteKey(listId)}, ${JSON.stringify(note)})`,
  );
}

/** The list last: refused or cut off before it, the learner is still where they were. */
async function writePlace(
  db: UserDrizzle,
  listId: string,
  { after, owed, earlier }: StudyPlace,
  previous?: Note,
) {
  const count = await countTo(db, listId, after);
  const updatedAt = new Date().toISOString();
  const note = { after, owed, earlier, count, previous };
  await writeNote(db, listId, { ...note, at: updatedAt });
  await db.run(
    sql`UPDATE lists SET study_position = ${count}, updated_at = ${updatedAt} WHERE id = ${listId}`,
  );
  // A list with a date in the future got a later one than this, which the note has to have.
  const { at } = await readList(db, listId);
  if (at !== updatedAt) await writeNote(db, listId, { ...note, at });
  useListsStore.getState().updateList(listId, { studyPosition: count, updatedAt });
  return count;
}

/**
 * Takes an answer back. If another device moved the place since, or the entry before it was
 * a double and is gone, the place stands, and only the word is asked again. One that got to the very same word cannot be told apart.
 */
export function undoInPlace(
  db: UserDrizzle,
  listId: string,
  { entryId, wasOwed, from, to }: PlacedAnswer,
): Promise<void> {
  return inTurn(async () => {
    const now = await readPlace(db, listId);
    const movedSince = now.after !== to || (from !== null && !(await isThere(db, from)));
    const owed = now.owed.filter((id) => id !== entryId);
    if (wasOwed || movedSince) owed.push(entryId);
    if (movedSince || from === to) await writeNote(db, listId, { ...now, owed });
    else await writePlace(db, listId, { ...now, after: from, owed });
  });
}

/** Moves on past a word that was passed, or notes one that was failed. */
export function answerInPlace(
  db: UserDrizzle,
  listId: string,
  entryId: string,
  correct: boolean,
): Promise<PlacedAnswer> {
  return inTurn(async () => {
    const before = await readPlace(db, listId);
    const owed = before.owed.filter((id) => id !== entryId);
    if (!correct) owed.push(entryId);
    // A word that was failed earlier lies before the place, which then stays.
    const after = correct ? ((await laterOf(db, entryId, before.after)) ?? null) : before.after;
    if (after === before.after) await writeNote(db, listId, { ...before, owed });
    else await writePlace(db, listId, { ...before, after, owed });
    return { entryId, wasOwed: before.owed.includes(entryId), from: before.after, to: after };
  });
}

/** Whichever of two list entries comes later in the list. */
const laterOf = (db: UserDrizzle, one: string, other: string | null) =>
  firstValue<string>(
    db,
    sql`SELECT id FROM list_entries WHERE id IN (${one}, ${other}) ORDER BY ${REVERSED} LIMIT 1`,
  );

/** The words after the place, and before them those owed on the way to it. */
async function readWords(
  db: UserDrizzle,
  listId: string,
  { after, owed }: Omit<StudyPlace, "earlier">,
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
    sql`${PLACE} <= ${placeOf(after)} AND id IN (SELECT value FROM json_each(${JSON.stringify(owed)}))`,
    -1,
  );
  return [...again, ...(await read(sql`${PLACE} > ${placeOf(after)}`, limit))];
}

/** Makes the cards, with null for a word that the dictionary lacks. */
type Show<T> = (rows: SequentialRow[]) => Promise<(T | null)[]>;

/** The first cards from a place on, and the entries passed over on the way to them. */
async function findCards<T>(
  db: UserDrizzle,
  listId: string,
  from: Omit<StudyPlace, "earlier">,
  limit: number,
  show: Show<T>,
): Promise<{ cards: T[]; lacking: string[] }> {
  let place = from;
  const lacking: string[] = [];
  for (let size = limit; ; size = Math.min(size * 2, 500)) {
    const rows = await readWords(db, listId, place, size);
    const shown = await show(rows);
    const cards = shown.filter((card) => card !== null);
    lacking.push(...rows.filter((_, i) => shown[i] === null).map((row) => row.id));
    if (cards.length > 0 || rows.length === 0) return { cards, lacking };
    const last = await laterOf(db, rows[rows.length - 1].id, place.after);
    place = { after: last ?? null, owed: [] };
  }
}

/**
 * The cards a session asks next, and none once the list is finished. A word that the dictionary
 * lacks is passed over and owed: a fuller dictionary may be on its way.
 */
export function nextSequentialCards<T>(
  db: UserDrizzle,
  listId: string,
  limit: number,
  show: Show<T>,
): Promise<T[]> {
  return inTurn(async () => {
    const start = await readPlace(db, listId);
    const { cards, lacking } = await findCards(db, listId, start, limit, show);
    if (cards.length > 0 && lacking.some((id) => !start.owed.includes(id))) {
      const owed = [...new Set([...start.owed, ...lacking])];
      await writeNote(db, listId, { ...start, owed });
    }
    return cards;
  });
}

/**
 * Begins a list again, if it has nothing left to ask. That may have changed since the page said
 * so: by another screen, a sync or a fuller dictionary. Says whether it did.
 */
export function startOver<T>(db: UserDrizzle, listId: string, show: Show<T>): Promise<boolean> {
  return inTurn(async () => {
    const start = await readPlace(db, listId);
    const { after, earlier } = start;
    if (!after) return false;
    const { cards, lacking } = await findCards(db, listId, start, 50, show);
    if (cards.length > 0) return false;
    const isFinished = lacking.length === 0;
    const times = (earlier?.times ?? 0) + (isFinished ? 1 : 0);
    const upTo = (await laterOf(db, after, earlier?.upTo ?? null)) ?? after;
    await writePlace(
      db,
      listId,
      { after: null, owed: [], earlier: { times, upTo, without: lacking } },
      { ...start, previous: undefined },
    );
    return true;
  });
}

/** Forgets all that was studied of a list. */
export function resetPlace(db: UserDrizzle, listId: string): Promise<void> {
  return inTurn(async () => {
    await writePlace(db, listId, { after: null, owed: [], earlier: null });
  });
}

export interface OrderProgress {
  total: number;
  /** Words to come before the list is finished, in this round. */
  left: number;
  /** Words passed in this round or an earlier one. */
  learned: number;
  /** How often it was finished before this round. */
  timesFinished: number;
  /** Whether any word was passed in this round. */
  isBegun: boolean;
}

/** How far a list studied in order is. */
export function readOrderProgress(db: UserDrizzle, listId: string): Promise<OrderProgress> {
  return inTurn(async () => {
    const { after, owed, earlier } = await readPlace(db, listId, false);
    const isIn = (ids: string[]) =>
      sql`id IN (SELECT value FROM json_each(${JSON.stringify(ids)}))`;
    const upTo = (entryId: string, without: string[]) =>
      sql`(${PLACE} <= ${placeOf(entryId)} AND NOT ${isIn(without)})`;
    const isPassed = after ? upTo(after, owed) : sql`0`;
    const wasPassed = earlier ? upTo(earlier.upTo, earlier.without) : sql`0`;
    // Null, for an entry that is gone, is as good as no.
    const rows = await db.values<[number, number | null, number | null]>(
      sql`SELECT COUNT(*), SUM(COALESCE(${isPassed}, 0)),
            SUM(COALESCE(${isPassed}, 0) OR COALESCE(${wasPassed}, 0))
          FROM list_entries WHERE ${wordsOf(listId)}`,
    );
    const [total, passed, learned] = rows[0];
    return {
      total,
      left: total - (passed ?? 0),
      learned: learned ?? 0,
      timesFinished: earlier?.times ?? 0,
      isBegun: after !== null,
    };
  });
}

/**
 * For a list that gets another id or takes in words of a double, in a transaction while
 * nobody studies: the note says which word was reached, whatever the count comes to mean.
 */
export async function movePlace(db: UserDrizzle, from: string, to: string): Promise<void> {
  const place = await readPlace(db, from);
  await db.run(sql`DELETE FROM app_flags WHERE key IN (${noteKey(from)}, ${noteKey(to)})`);
  if (place.after || place.owed.length > 0 || place.earlier) await writeNote(db, to, place);
}

/** Runs a write to the list row, once its count is right without the words removed since. */
export function changeList(
  db: UserDrizzle,
  listId: string,
  change: (updatedAt: string) => Promise<unknown>,
): Promise<string> {
  return inTurn(async () => {
    const place = await readPlace(db, listId);
    // Before the change: cut off after it, its date would vouch for the old count.
    const count = place.after ? await writePlace(db, listId, place) : 0;
    const updatedAt = new Date().toISOString();
    await change(updatedAt);
    if (place.after || place.earlier) {
      const { at } = await readList(db, listId);
      await writeNote(db, listId, { ...place, count, at });
    }
    return updatedAt;
  });
}

/** Words of the list as it is now, up to the learner's place. */
export function countStudied(db: UserDrizzle, listId: string): Promise<number> {
  return inTurn(async () => countTo(db, listId, (await readPlace(db, listId)).after));
}
