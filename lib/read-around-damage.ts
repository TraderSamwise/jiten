/**
 * Reads a table as far as it can be read, and tells how many of its rows cannot. One damaged page
 * ends a query over the whole table: in a browser with an error, and on a phone without a word, as
 * its driver gives the rows until then for all. See "Backup of a damaged database" in
 * docs/ARCHITECTURE.md.
 */
import { isDamageError } from "@/db/db-errors";
import type { WrappedUserDb } from "@/db/user-db";

type Row = Record<string, unknown>;
type Place = { _place: number };

/** Rows asked for at once. */
const PAGE = 5000;
/** How many reads to spend on what is damaged in a table. Each halves a part that fails. */
const MOST_READS = 4000;

/** What a query gives, and whether it came to its end. */
interface Part<T> {
  rows: T[];
  isWhole: boolean;
}

/**
 * A query of `width` columns, the first of them never NULL. A row of NULLs comes after its last
 * one, and without that the query broke off.
 */
export async function readPart<T extends object>(
  db: WrappedUserDb,
  query: string,
  width: number,
  params: (string | number)[] = [],
): Promise<Part<T>> {
  const end = `SELECT ${Array(width).fill("NULL").join(", ")}`;
  try {
    const rows = await db.getAllAsync<T>(`SELECT * FROM (${query}) UNION ALL ${end}`, params);
    const isWhole = rows.length > 0 && Object.values(rows[rows.length - 1])[0] === null;
    return { rows: isWhole ? rows.slice(0, -1) : rows, isWhole };
  } catch (err) {
    if (!isDamageError(err)) throw err;
    return { rows: [], isWhole: false };
  }
}

const BROKEN: Part<never> = { rows: [], isWhole: false };

/** Where the rows are, in order, by the first index that can be read whole. Null if none can. */
async function findPlaces(db: WrappedUserDb, table: string): Promise<number[] | null> {
  const indexes = await readPart<{ name: string }>(
    db,
    `SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = '${table}'`,
    1,
  );
  for (const { name } of indexes.rows) {
    const query = `SELECT rowid AS _place FROM ${table} INDEXED BY ${name}`;
    // One that has only some of the rows cannot be asked for all.
    const { rows, isWhole } = await readPart<Place>(db, query, 1).catch(() => BROKEN);
    if (isWhole) return rows.map(({ _place }) => _place).sort((a, b) => a - b);
  }
  return null;
}

export interface Reading {
  read: number;
  /** How many rows cannot be read. Null if there are some, and nothing tells how many. */
  lost: number | null;
}

/**
 * Gives the rows of `SELECT <columns> FROM <table>` in parts, and in the end how many there were.
 * `elsewhere` is asked for a row that cannot be read, as an index can have most of it.
 */
export async function* readAroundDamage(
  db: WrappedUserDb,
  table: string,
  columns: string[],
  elsewhere?: (place: number) => Promise<Row | null>,
): AsyncGenerator<Row[], Reading> {
  const width = columns.length + 1;
  const select = `SELECT rowid AS _place, ${columns.join(", ")} FROM ${table}`;
  const withoutPlace = (rows: (Row & Place)[]) => rows.map(({ _place, ...row }) => row);
  const count = async () => {
    const { rows } = await readPart<{ n: number }>(db, `SELECT COUNT(*) AS n FROM ${table}`, 1);
    return rows[0]?.n ?? 0;
  };

  let read = 0;
  let after = 0;
  const before = await count();
  for (let isWhole = true; isWhole; ) {
    const query = `${select} WHERE rowid > ? ORDER BY rowid LIMIT ${PAGE}`;
    const part = await readPart<Row & Place>(db, query, width, [after]);
    if (part.rows.length > 0) {
      yield withoutPlace(part.rows);
      read += part.rows.length;
      after = part.rows[part.rows.length - 1]._place;
    }
    isWhole = part.isWhole;
    if (isWhole && part.rows.length < PAGE) {
      // An index can still name rows that the table has lost. Not those deleted meanwhile.
      const lost = before > read ? Math.min(before, await count()) - read : 0;
      return { read, lost: Math.max(0, lost) };
    }
  }

  // From here on by halves, the largest first, so that what is whole between two damaged pages is
  // found early. Without an index any number can be a place.
  const places = (await findPlaces(db, table))?.filter((place) => place > after) ?? null;
  const last = await readPart<Place>(
    db,
    `SELECT rowid AS _place FROM ${table} ORDER BY rowid DESC LIMIT 1`,
    1,
  );
  const highest = last.rows[0]?._place ?? 2 * after + 10 * PAGE;
  const placeAt = (i: number) => places?.[i] ?? after + 1 + i;
  const size = places ? places.length : Math.max(0, highest - after);
  const sizeOf = ([from, to]: [number, number]) => to - from;
  let parts: [from: number, to: number][] = [];
  for (let from = 0; from < size; from += PAGE) parts.push([from, Math.min(from + PAGE, size)]);

  let rescued = 0;
  let reads = 0;
  const unread: [number, number][] = [];
  while (parts.length > 0) {
    const halves: typeof parts = [];
    for (const [from, to] of parts.sort((a, b) => sizeOf(b) - sizeOf(a))) {
      if (reads++ >= MOST_READS) {
        unread.push([from, to]);
        continue;
      }
      const query = `${select} WHERE rowid BETWEEN ? AND ? ORDER BY rowid`;
      const range = [placeAt(from), placeAt(to - 1)];
      const part = await readPart<Row & Place>(db, query, width, range);
      if (part.rows.length > 0) yield withoutPlace(part.rows);
      rescued += part.rows.length;
      if (part.isWhole) continue;
      // What came before it broke off is read.
      const reached = part.rows[part.rows.length - 1]?._place ?? -1;
      let next = from;
      while (next < to && placeAt(next) <= reached) next++;
      if (to - next <= 1) {
        if (next < to) unread.push([next, to]);
        continue;
      }
      const middle = next + Math.floor((to - next) / 2);
      halves.push([next, middle], [middle, to]);
    }
    parts = halves;
  }
  // If the index knows of none that is missing, it has lost the same as the table.
  if (!places || rescued === size) return { read: read + rescued, lost: null };

  if (elsewhere)
    for (const [from, to] of unread)
      for (let i = from; i < to; i++) {
        const row = await elsewhere(placeAt(i));
        if (!row) continue;
        yield [row];
        rescued++;
      }
  return { read: read + rescued, lost: size - rescued };
}
