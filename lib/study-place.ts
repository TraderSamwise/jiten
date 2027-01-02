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
 * The count stops before the first word that was failed and not passed since. So another
 * device asks from there on, and every word before the place it reads was passed.
 *
 * This device goes on from where the learner is. It notes that in `app_flags`, with the
 * words before it that it has yet to ask again, and which word the count of the row that
 * it wrote stands for.
 */
import { sql, type SQL } from "drizzle-orm";
import type { UserDrizzle } from "@/db/drizzle";
import { startsEdit } from "@/db/web-lock";
import { useListsStore } from "@/stores/lists";

interface StudyPlace {
  /** The list entry the learner got up to, which may have been removed since. */
  after: string | null;
  /** Entries to ask again: failed and not passed since, or not in the dictionary then. */
  owed: string[];
  /**
   * Those of them that hold the count back, as they were failed here on the way, and since when.
   * One that only a fuller dictionary brought would take the others back a long way.
   */
  failed: Record<string, string>;
  /** How often the list was finished before this round, on this device. */
  timesFinished: number;
}

/** With the version of the list row it is about. Another one says itself where the learner is. */
export interface Note extends StudyPlace {
  count: number;
  /** The entry that the count goes up to. An earlier build wrote none, and it was `after`. */
  upTo?: string | null;
  at: string;
}

/** What an answer did to the place, for taking it back. */
export interface PlacedAnswer {
  entryId: string;
  wasOwed: boolean;
  /** Since when it had held the count back. */
  heldSince: string | undefined;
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

export const noteKey = (listId: string) => `study_place:${listId}`;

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

/** The first word on the way to the place that was failed and is still in the list. */
const firstHeld = async (
  db: UserDrizzle,
  listId: string,
  { after, failed }: Pick<StudyPlace, "after" | "failed">,
) =>
  after && Object.keys(failed).length > 0
    ? await firstValue<string>(
        db,
        sql`SELECT id FROM list_entries WHERE ${wordsOf(listId)} AND ${PLACE} <= ${placeOf(after)}
              AND id IN (SELECT value FROM json_each(${JSON.stringify(Object.keys(failed))}))
            ORDER BY ${IN_ORDER} LIMIT 1`,
      )
    : undefined;

/** Words left up to and including the one the learner got to, or before the first that holds it. */
async function countPassed(
  db: UserDrizzle,
  listId: string,
  place: Pick<StudyPlace, "after" | "failed">,
): Promise<{ count: number; upTo: string | null }> {
  if (!place.after) return { count: 0, upTo: null };
  const held = await firstHeld(db, listId, place);
  const where = sql`${wordsOf(listId)} AND ${PLACE} <= ${placeOf(place.after)}
    ${held ? sql`AND ${PLACE} < ${placeOf(held)}` : sql``}`;
  const count = await firstValue<number>(db, sql`SELECT COUNT(*) FROM list_entries WHERE ${where}`);
  const upTo = sql`SELECT id FROM list_entries WHERE ${where} ORDER BY ${REVERSED} LIMIT 1`;
  return { count: count ?? 0, upTo: (await firstValue<string>(db, upTo)) ?? null };
}

const isThere = async (db: UserDrizzle, entryId: string) =>
  !!(await firstValue(db, sql`SELECT 1 FROM list_entries WHERE id = ${entryId}`));

/**
 * Of a word that two devices added, one entry goes. What was owed to it goes to the other. The "+"
 * keeps SQLite off the index of the kanji, in which all words are one.
 */
async function stillThere(db: UserDrizzle, owed: string[]): Promise<string[]> {
  if (owed.length === 0) return owed;
  const rows = await db.values<[string]>(
    sql`SELECT COALESCE((
          SELECT other.id FROM list_entries gone JOIN list_entries other
            ON other.list_id = gone.list_id AND other.entry_id = gone.entry_id
              AND +other.kanji_literal IS gone.kanji_literal AND other.deleted_at IS NULL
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
  const note: Note | null = value ? JSON.parse(value) : null;
  const timesFinished = note?.timesFinished ?? 0; // an earlier build wrote none
  const owed = await stillThere(db, note?.owed ?? []);
  const failed = note?.failed ?? {}; // nor this
  const isHere = !!note?.after && (await isThere(db, note.after));
  if (isHere && note.count === count && note.at === at) {
    const { after, upTo } = note;
    return { after, owed, failed, timesFinished, count, upTo, at };
  }
  const upTo = await firstValue<string>(
    db,
    sql`SELECT id FROM (
          SELECT * FROM list_entries
          WHERE list_id = ${listId} AND (deleted_at IS NULL OR deleted_at > ${at})
          ORDER BY ${IN_ORDER} LIMIT ${count})
        ORDER BY ${REVERSED} LIMIT 1`,
  );
  // Another device has changed something else of the list, and nobody has studied there.
  if (isHere && upTo && upTo === note.upTo)
    return { after: note.after, owed, failed, timesFinished, count, upTo, at };
  const after = upTo ?? null;
  // What was failed before that row was written has been passed there since.
  const before = Object.keys(failed).filter((id) => failed[id] < at);
  const passed = await upToPlace(db, before, after);
  const place = {
    after,
    owed: owed.filter((id) => !passed.includes(id)),
    failed: without(failed, ...passed),
    timesFinished,
  };
  return { ...place, count, upTo: after, at };
}

const without = (failed: StudyPlace["failed"], ...ids: string[]): StudyPlace["failed"] =>
  Object.fromEntries(Object.entries(failed).filter(([id]) => !ids.includes(id)));

/** Those at the place or before it. */
async function upToPlace(db: UserDrizzle, ids: string[], after: string | null): Promise<string[]> {
  if (!after || ids.length === 0) return [];
  const rows = await db.values<[string]>(
    sql`SELECT id FROM list_entries
        WHERE id IN (SELECT value FROM json_each(${JSON.stringify(ids)}))
          AND ${PLACE} <= ${placeOf(after)}`,
  );
  return rows.map(([id]) => id);
}

/** On its own it does not move the place, so that the list row stays as it is. */
async function writeNote(db: UserDrizzle, listId: string, note: Note) {
  await db.run(
    sql`INSERT OR REPLACE INTO app_flags (key, value) VALUES (${noteKey(listId)}, ${JSON.stringify(note)})`,
  );
}

/**
 * A merge dates the list a little ahead (`mergeList()`). Under the very date that is noted for the
 * upload, a change would count as sent.
 */
async function dateOfChange(db: UserDrizzle, listId: string): Promise<string> {
  const now = new Date();
  const isNoted = await firstValue(
    db,
    sql`SELECT 1 FROM built_in_lists WHERE id = ${listId} AND updated_at = ${now.toISOString()}`,
  );
  return new Date(+now + (isNoted ? 1 : 0)).toISOString();
}

/** The list last: refused or cut off before it, the learner is still where they were. */
async function writePlace(
  db: UserDrizzle,
  listId: string,
  { after, owed, failed, timesFinished }: StudyPlace,
) {
  const { count, upTo } = await countPassed(db, listId, { after, failed });
  const updatedAt = await dateOfChange(db, listId);
  const note = { after, owed, failed, timesFinished, count, upTo };
  await writeNote(db, listId, { ...note, at: updatedAt });
  await db.run(
    sql`UPDATE lists SET study_position = ${count}, updated_at = ${updatedAt} WHERE id = ${listId}`,
  );
  // A list with a date in the future got a later one than this, which the note has to have.
  const { at } = await readList(db, listId);
  if (at !== updatedAt) await writeNote(db, listId, { ...note, at });
  useListsStore.getState().updateList(listId, { studyPosition: count, updatedAt });
  return { count, upTo };
}

/** Writes the list only if its count is another one then, so that it keeps its date otherwise. */
async function storePlace(db: UserDrizzle, listId: string, before: Note, now: StudyPlace) {
  const isSame =
    now.after === before.after &&
    (await firstHeld(db, listId, now)) === (await firstHeld(db, listId, before));
  if (isSame) await writeNote(db, listId, { ...before, ...now });
  else await writePlace(db, listId, now);
}

/**
 * Takes an answer back. If another device moved the place since, or the entry before it was
 * a double and is gone, the place stands, and only the word is asked again. One that got to the very same word cannot be told apart.
 */
export function undoInPlace(
  db: UserDrizzle,
  listId: string,
  { entryId, wasOwed, heldSince, from, to }: PlacedAnswer,
): Promise<void> {
  return inTurn(async () => {
    const now = await readPlace(db, listId);
    const movedSince = now.after !== to || (from !== null && !(await isThere(db, from)));
    const owed = now.owed.filter((id) => id !== entryId);
    const failed = without(now.failed, entryId);
    if (wasOwed || movedSince) owed.push(entryId);
    if (heldSince && !movedSince) failed[entryId] = heldSince;
    await storePlace(db, listId, now, {
      after: movedSince ? now.after : from,
      owed,
      failed,
      timesFinished: now.timesFinished,
    });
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
    const failed = without(before.failed, entryId);
    const heldSince = before.failed[entryId] as string | undefined;
    const isAhead =
      entryId !== before.after && entryId === (await laterOf(db, entryId, before.after));
    if (!correct) owed.push(entryId);
    if (!correct && (isAhead || heldSince)) failed[entryId] = new Date().toISOString();
    // A word that was failed earlier lies before the place, which then stays.
    const after = correct && isAhead ? entryId : before.after;
    await storePlace(db, listId, before, {
      after,
      owed,
      failed,
      timesFinished: before.timesFinished,
    });
    const wasOwed = before.owed.includes(entryId);
    return { entryId, wasOwed, heldSince, from: before.after, to: after };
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
  { after, owed }: Pick<StudyPlace, "after" | "owed">,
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
  from: Pick<StudyPlace, "after" | "owed">,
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
    if (!start.after) return false;
    const { cards, lacking } = await findCards(db, listId, start, 50, show);
    if (cards.length > 0) return false;
    const times = start.timesFinished + (lacking.length === 0 ? 1 : 0);
    await writePlace(db, listId, { ...start, after: null });
    await noteBeginning(db, listId, times).catch((err) => {
      // The list has begun anew all the same, and asks every word.
      console.warn("could not note that a list began anew:", err);
    });
    return true;
  });
}

/** Forgets all that was studied of a list. */
export function resetPlace(db: UserDrizzle, listId: string): Promise<void> {
  return inTurn(async () => {
    await writePlace(db, listId, { ...(await readPlace(db, listId)), after: null });
    await noteBeginning(db, listId, 0);
  });
}

/** After the list is written, or a refused write would have changed what is noted already. */
async function noteBeginning(db: UserDrizzle, listId: string, timesFinished: number) {
  const begun = await readPlace(db, listId);
  await writeNote(db, listId, { ...begun, owed: [], failed: {}, timesFinished });
}

export interface OrderProgress {
  total: number;
  /** Words to come before the list is finished, in this round. */
  left: number;
  /** How often it was finished before this round. */
  timesFinished: number;
  /** Whether any word was passed in this round. */
  isBegun: boolean;
}

/** How far a list studied in order is. */
export function readOrderProgress(db: UserDrizzle, listId: string): Promise<OrderProgress> {
  return inTurn(async () => {
    const { after, owed, timesFinished } = await readPlace(db, listId, false);
    const isLeft = after
      ? sql`${PLACE} > ${placeOf(after)} OR id IN (SELECT value FROM json_each(${JSON.stringify(owed)}))`
      : sql`1`;
    const rows = await db.values<[number, number | null]>(
      sql`SELECT COUNT(*), SUM(${isLeft}) FROM list_entries WHERE ${wordsOf(listId)}`,
    );
    const [total, left] = rows[0];
    return { total, left: left ?? 0, timesFinished, isBegun: after !== null };
  });
}

/**
 * For a list that gets another id or takes in words of a double, in a transaction while
 * nobody studies: the note says which word was reached, whatever the count comes to mean.
 */
export async function movePlace(db: UserDrizzle, from: string, to: string): Promise<void> {
  const place = await readPlace(db, from);
  await db.run(sql`DELETE FROM app_flags WHERE key IN (${noteKey(from)}, ${noteKey(to)})`);
  if (place.after || place.owed.length > 0 || place.timesFinished > 0)
    await writeNote(db, to, place);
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
    const counted = place.after ? await writePlace(db, listId, place) : null;
    const updatedAt = await dateOfChange(db, listId);
    await change(updatedAt);
    if (counted) {
      const { at } = await readList(db, listId);
      await writeNote(db, listId, { ...place, ...counted, at });
    }
    return updatedAt;
  });
}

/** Words of the list as it is now, up to the learner's place or the first failed one before it. */
export function countStudied(db: UserDrizzle, listId: string): Promise<number> {
  return inTurn(async () => (await countPassed(db, listId, await readPlace(db, listId))).count);
}
