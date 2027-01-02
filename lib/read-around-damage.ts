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

/**
 * Reads also what is left of a file that was cut off, which is shorter than its first page says.
 * SQLite reads nothing of it unless `writable_schema` is on. So nothing else may write meanwhile.
 */
export async function withShortFile<T>(
  db: WrappedUserDb,
  work: (db: WrappedUserDb) => Promise<T>,
): Promise<T> {
  if ((await readPart(db, "SELECT name FROM sqlite_master", 1)).isWhole) return work(db);
  const set = (value: string) =>
    db
      .runAsync(`PRAGMA writable_schema = ${value}`)
      .catch((err) => console.warn("[Recovery] The file stays unreadable:", String(err)));
  await set("ON");
  try {
    return await work(db);
  } finally {
    await set("RESET"); // Off alone leaves the connection as if there were no tables.
  }
}

export interface Reading {
  read: number;
  /** How many rows cannot be read. Null if there are some, and nothing tells how many. */
  lost: number | null;
}

/** Without what follows a row that is out of turn: a page can have the content of another one. */
function inTurn({ rows, isWhole }: Part<Row & Place>, lowest: number, highest = Infinity) {
  let before = lowest - 1;
  const wrong = rows.findIndex(({ _place }) => {
    const isWrong = !(_place > before && _place <= highest);
    before = _place;
    return isWrong;
  });
  if (wrong < 0) return { rows, isWhole };
  // Those that were ahead of it came from that page.
  let end = wrong;
  while (end > 0 && rows[end - 1]._place >= rows[wrong]._place) end--;
  return { rows: rows.slice(0, end), isWhole: false };
}

/**
 * Where the rows are, in order, by the index that knows of the most, or null if none can be read
 * whole. And the highest place that any of them gave.
 */
async function findPlaces(
  db: WrappedUserDb,
  table: string,
): Promise<{ places: number[] | null; top: number }> {
  const { rows: indexes } = await readPart<{ name: string }>(
    db,
    `SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = '${table}'`,
    1,
  );
  let places: number[] | null = null;
  let top = 0;
  for (const { name } of indexes) {
    const ask = <T extends object>(what: string) =>
      // One that has only some of the rows by its definition cannot be asked for all.
      readPart<T>(db, `SELECT ${what} FROM ${table} INDEXED BY ${name}`, 1).catch(() => null);
    const count = await ask<{ n: number }>("COUNT(*) AS n");
    if (count?.isWhole && count.rows[0].n <= (places?.length ?? -1)) continue;
    const found = await ask<Place>("rowid AS _place");
    for (const { _place } of found?.rows ?? []) top = Math.max(top, _place);
    if (found?.isWhole) places = found.rows.map(({ _place }) => _place).sort((a, b) => a - b);
  }
  return { places, top };
}

/** The first of these sorted numbers that is not below `least`, by its place among them. */
function firstFrom(sorted: number[], least: number): number {
  let [from, to] = [0, sorted.length];
  while (from < to) {
    const middle = (from + to) >> 1;
    if (sorted[middle] < least) from = middle + 1;
    else to = middle;
  }
  return from;
}

/** The rows from one rowid to another. */
type Range = [low: number, high: number];

/**
 * Gives the rows of `SELECT <columns> FROM <table>` in parts, each once, and in the end how many
 * there were. `elsewhere` is asked for a row that cannot be read, as an index can have most of it.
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

  // Most tables are whole, and this is all. By the smallest index, which is another copy.
  const sums = await readPart<{ n: number; sum: number }>(
    db,
    `SELECT COUNT(*) AS n, COALESCE(SUM(rowid), 0) AS sum FROM ${table}`,
    2,
  );
  const given: number[] = [];
  let sum = 0;
  let after = 0;
  let isWhole = true;
  for (let isMore = true; isWhole && isMore; ) {
    const query = `${select} WHERE rowid > ? ORDER BY rowid LIMIT ${PAGE}`;
    const part = await readPart<Row & Place>(db, query, width, [after]);
    const { rows, ...state } = inTurn(part, after + 1);
    if (rows.length > 0) yield withoutPlace(rows);
    for (const { _place } of rows) {
      given.push(_place);
      sum += _place;
      after = _place;
    }
    isWhole = state.isWhole;
    isMore = rows.length === PAGE;
  }
  if (isWhole && sums.rows[0]?.n === given.length && sums.rows[0].sum === sum)
    return { read: given.length, lost: 0 };

  const { places, top } = await findPlaces(db, table);
  const last = await readPart<Place>(
    db,
    `SELECT rowid AS _place FROM ${table} ORDER BY rowid DESC LIMIT 1`,
    1,
  );
  if (!places && given.length === 0 && last.rows.length === 0)
    return { read: 0, lost: isWhole ? 0 : null };

  const has = new Set(given);
  /** Those of a range that the index knows of and that were not given yet. */
  const lackingIn = ([low, high]: Range) =>
    places!.slice(firstFrom(places!, low), firstFrom(places!, high + 1)).filter((p) => !has.has(p));
  // Without a whole index, there can be some more than any of them gave.
  const guess = Math.max(top, after) + 2 * PAGE;
  const highest = Math.max(last.rows[0]?._place ?? (places ? 0 : guess), top);

  // By halves, the largest first, so that what is whole between two damaged pages is found early.
  // The index only says where to cut, as it can lack rows that are there. Without one any number
  // can be a place.
  let ranges: Range[] = [];
  const cutAt = (starts: number[], [low, high]: Range) =>
    starts.forEach((start, i) => ranges.push([i ? start : low, (starts[i + 1] ?? high + 1) - 1]));
  const everyPage = (all: number[]) => all.filter((_, i) => i % PAGE === 0);
  if (!isWhole && after < highest) {
    const rest: Range = [after + 1, highest];
    const starts = places
      ? everyPage(lackingIn(rest))
      : // A broken page can give any number for the highest.
        Array.from(
          { length: Math.min(MOST_READS / 4, Math.ceil((highest - after) / PAGE)) },
          (_, i) => after + 1 + i * PAGE,
        );
    cutAt(starts.length > 0 ? starts : [after + 1], rest);
  }
  const before = places ? lackingIn([0, isWhole ? highest : after]) : [];
  everyPage(before).forEach((start, i) =>
    ranges.push([start, before[Math.min((i + 1) * PAGE, before.length) - 1]]),
  );

  for (let reads = 0; ranges.length > 0 && reads < MOST_READS; ) {
    const halves: Range[] = [];
    for (const [low, high] of ranges.sort((a, b) => b[1] - b[0] - (a[1] - a[0]))) {
      if (reads++ >= MOST_READS) break;
      // For one row without a look at the next, which can be on a damaged page.
      const isOne = low === high;
      const which = isOne ? "rowid = ?" : "rowid BETWEEN ? AND ? ORDER BY rowid";
      const args = isOne ? [low] : [low, high];
      const query = `${select} WHERE ${which}`;
      const part = inTurn(await readPart<Row & Place>(db, query, width, args), low, high);
      const rows = part.rows.filter(({ _place }) => !has.has(_place));
      if (rows.length > 0) yield withoutPlace(rows);
      for (const { _place } of rows) has.add(_place);
      // What came before it broke off is read. A page with the content of another one can end it
      // without a word.
      const from = part.isWhole && !places ? high + 1 : (part.rows.at(-1)?._place ?? low - 1) + 1;
      const lacking = places ? lackingIn([low, high]) : [];
      if (low === high || (lacking.length === 0 && (part.isWhole || from >= high))) continue;
      if (lacking.length === 1 && part.isWhole) halves.push([lacking[0], lacking[0]]);
      else {
        // By numbers, where the index knows of no more and there can be rows that it lacks.
        const middle =
          lacking.length > 1
            ? lacking[lacking.length >> 1]
            : from + Math.floor((high - from + 1) / 2);
        if (middle > from) halves.push([from, middle - 1]);
        if (middle > low) halves.push([middle, high]);
      }
    }
    ranges = halves;
  }

  const lost = places ? lackingIn([0, highest]) : [];
  for (const place of elsewhere ? lost : []) {
    const row = await elsewhere!(place);
    if (!row) continue;
    yield [row];
    has.add(place);
  }
  // Also as rows came or went while this was reading.
  if (isWhole && lost.length === 0) return { read: has.size, lost: 0 };
  // If the index lacks rows that are there, or knows of none that is missing though the table broke
  // off, it says nothing of how many there were.
  const known = new Set(places);
  const isShort = lost.length === 0 || [...has].some((place) => !known.has(place));
  return { read: has.size, lost: isShort ? null : lost.filter((p) => !has.has(p)).length };
}
