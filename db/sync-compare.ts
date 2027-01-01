/**
 * What differs between this device and the server, whatever the reason: each side
 * sums up its rows by day, and only the days that disagree are looked at by row.
 * No clock or record of earlier syncs is involved, so nothing stays missed.
 */
import type { Client, InStatement } from "@libsql/client/web";
import type { WrappedUserDb } from "./user-db";
import { CLOUD_APPEND_TABLES, MUTABLE_TABLES, REMOVED_BOOK_KEY } from "./sync-helpers";
import { EPOCH, placeholdersFor } from "./sync-local";

/** Keys by table. */
export type KeysByTable = Map<string, string[]>;

export interface Difference {
  /** Rows the server has in a newer version, or alone. */
  pull: KeysByTable;
  /** Rows this device has in a newer version, or alone. */
  push: KeysByTable;
}

type Row = Record<string, any>;
type Condition = { sql: string; args: string[] };

/** One of the two databases: how to ask it, and which of its rows take part. */
interface Side {
  /** Where it matters how many rows are read. */
  isServer?: boolean;
  ask: (statements: { sql: string; args: string[] }[]) => Promise<Row[][]>;
  takesPart: (table: string) => Condition;
}

/** Some of a table's rows. */
interface Scope {
  table: (typeof TABLES)[number];
  where: Condition;
}

/** How many rows each side has in one group, and whether they are the same ones. */
interface Group {
  name: string;
  here: number;
  there: number;
  same: boolean;
}

const TABLES = [
  ...MUTABLE_TABLES.map((table) => ({ ...table, appendOnly: false })),
  ...CLOUD_APPEND_TABLES.map((table) => ({ ...table, appendOnly: true })),
];

/** The large ones, which have an index by date on the server too. */
const BY_DATE = ["list_entries", "srs_cards"];

/** Rows of one day that are worth a second look before listing them all. */
const LARGE_DAY = 500;
/** Rows listed in one request, about a fifth of what the server will send. */
const MAX_LISTED = 20_000;
const LOOKUP_SIZE = 500;

const everything: Condition = { sql: "1", args: [] };
const both = (a: Condition, b: Condition): Condition => ({
  sql: `(${a.sql}) AND (${b.sql})`,
  args: [...a.args, ...b.args],
});

// ---------------------------------------------------------------------------
// The two sides
// ---------------------------------------------------------------------------

/** What takes part on both sides, beside the push filter. */
const ALSO: Record<string, string> = {
  // An entry outlives its list only by accident, and no screen shows it.
  list_entries: "list_id IN (SELECT id FROM lists)",
  // The app dates 1970 what it made itself: the starter book until somebody turns
  // a page in it, and a word's card until it is studied. Notes restored long ago can be too.
  books: `updated_at > '${EPOCH}'`,
  srs_cards: `NOT (updated_at = '${EPOCH}' AND state = 0 AND simple_stage IS NULL)`,
};

function pushable(name: string): Condition {
  const table = TABLES.find((t) => t.name === name)!;
  const filter = "pushFilter" in table ? table.pushFilter : "1";
  return both({ sql: filter, args: [] }, { sql: ALSO[name] ?? "1", args: [] });
}

/** Whether a first compare would find anything to send, whatever its date. */
export async function hasAnythingToCompare(db: WrappedUserDb): Promise<boolean> {
  for (const { name } of TABLES) {
    const { sql, args } = pushable(name);
    const row = await db.getFirstAsync<{ found: number }>(
      `SELECT EXISTS (SELECT 1 FROM ${name} WHERE ${sql}) AS found`,
      args,
    );
    // Native gives no row for a read that failed.
    if (!row) throw new Error("The database could not be read.");
    if (row.found) return true;
  }
  return false;
}

const thisDevice = (db: WrappedUserDb): Side => ({
  ask: async (statements) => {
    const answers: Row[][] = [];
    for (const { sql, args } of statements) answers.push(await db.getAllAsync<Row>(sql, args));
    return answers;
  },
  takesPart: pushable,
});

/**
 * Unsaved books on the server were all saved once, so they take part, except the
 * ones this device has since dropped to make room.
 */
async function theServer(db: WrappedUserDb, turso: Client): Promise<Side> {
  const id = `substr(key, ${REMOVED_BOOK_KEY.length + 1})`;
  const dropped = await db.getAllAsync<{ id: string }>(
    `SELECT ${id} AS id FROM sync_meta WHERE key LIKE '${REMOVED_BOOK_KEY}%' AND ${id} NOT IN (SELECT id FROM books)`,
  );
  const books: Condition = {
    sql: `(saved = 1 OR id NOT IN (${placeholdersFor(dropped)})) AND ${ALSO.books}`,
    args: dropped.map((book) => book.id),
  };
  return {
    isServer: true,
    ask: async (statements) =>
      statements.length === 0
        ? []
        : (await turso.batch(statements as InStatement[], "read")).map((result) => result.rows),
    takesPart: (table) => (table === "books" ? books : pushable(table)),
  };
}

// ---------------------------------------------------------------------------
// Comparing
// ---------------------------------------------------------------------------

/**
 * A number that depends on a row's key and time of day, to be added up. It is squared,
 * or two rows would cancel out two others with keys or times halfway between theirs.
 */
function mark(pk: string, at: string): string {
  const digits = [
    [12, 2],
    [15, 2],
    [18, 2],
    [21, 3],
  ].map(([from, length]) => `substr(${at}, ${from}, ${length})`);
  const time = `(1 + CAST(${digits.join(" || ")} AS INTEGER))`;
  const letters = [1, 2, 3, 4, 5].map(
    (n) => `${131 ** (n - 1)} * COALESCE(unicode(substr(${pk}, -${n}, 1)), 0)`,
  );
  const row = `((1000003 * ${time} + ${letters.join(" + ")}) % 1000000007)`;
  return `${row} * ${row} % 1000000007`;
}

const DAY = 10;

/**
 * The sums of each day, one day after the other through the index by date. To group all rows by
 * their day, SQLite sorts them, and the server reads each row twice. `isWhole()` has to confirm the
 * answer: a date can hold anything, and after one with a NUL in it the search finds no later day.
 */
function sumsByDay({ name, pk, timestampCol: at }: Scope["table"], { sql, args }: Condition) {
  // No character comes after that one. A date that is shorter than a day is a group by itself.
  const end = `iif(length(day) < ${DAY}, day, day || char(1114111))`;
  const firstDay = (where: string) =>
    `(SELECT substr(${at}, 1, ${DAY}) FROM ${name} WHERE ${at} ${where} ORDER BY ${at} LIMIT 1)`;
  return {
    // UNION stops at a day that was there, should a damaged date lead back to one.
    sql: `WITH RECURSIVE days(day) AS (
        SELECT ${firstDay(">= ''")} UNION
        SELECT ${firstDay(`> ${end}`)} FROM days WHERE day IS NOT NULL)
      SELECT day AS name, (SELECT json_array(COUNT(*), COUNT(*) FILTER (WHERE ${sql}),
          SUM(${mark(pk, at)}) FILTER (WHERE ${sql})) FROM ${name}
        WHERE ${at} >= day AND ${at} <= ${end} AND substr(${at}, 1, ${DAY}) = day) AS sums,
        (SELECT COUNT(*) FROM ${name}) - (SELECT COUNT(*) FROM ${name} WHERE ${at} IS NULL) AS dated
      FROM days WHERE day IS NOT NULL`,
    args: [...args, ...args],
  };
}

/** Whether these sums by day have each row that has a date. No row is in two of them. */
const isWhole = (rows: Row[]) =>
  rows.reduce((n, { sums }) => n + JSON.parse(String(sums))[0], 0) === Number(rows[0]?.dated ?? 0);

/** Sum up both sides of each scope in groups. */
async function sumUp(
  sides: readonly [Side, Side],
  scopes: Scope[],
  groupBy: (table: Scope["table"]) => string,
): Promise<Group[][]> {
  const [here, there] = await Promise.all(
    sides.map(async (side) => {
      const grouped = ({ table, where }: Scope) => {
        const { sql, args } = both(side.takesPart(table.name), where);
        return {
          sql: `SELECT ${groupBy(table)} AS name, COUNT(*) AS n, SUM(${mark(table.pk, table.timestampCol)}) AS sum FROM ${table.name} WHERE ${sql} AND ${table.timestampCol} IS NOT NULL GROUP BY 1`,
          args,
        };
      };
      const isByDay = ({ table, where }: Scope) =>
        side.isServer && where === everything && BY_DATE.includes(table.name);
      const answers = await side.ask(
        scopes.map((scope) =>
          isByDay(scope)
            ? sumsByDay(scope.table, side.takesPart(scope.table.name))
            : grouped(scope),
        ),
      );
      const unsure = scopes.flatMap((scope, i) =>
        isByDay(scope) && !isWhole(answers[i]) ? i : [],
      );
      const again = unsure.length > 0 ? await side.ask(unsure.map((i) => grouped(scopes[i]))) : [];
      unsure.forEach((i, n) => (answers[i] = again[n]));
      return answers.map((rows) =>
        rows.flatMap((row) => {
          if (row.sums === undefined) return row;
          const [, n, sum] = JSON.parse(String(row.sums));
          return n > 0 ? { name: row.name, n, sum } : [];
        }),
      );
    }),
  );
  return scopes.map((_, i) => {
    const [ours, theirs] = [here[i], there[i]].map(
      (rows) => new Map(rows.map((row) => [String(row.name), row])),
    );
    return [...new Set([...ours.keys(), ...theirs.keys()])].sort().map((name) => {
      const [a, b] = [ours.get(name), theirs.get(name)];
      return {
        name,
        here: Number(a?.n ?? 0),
        there: Number(b?.n ?? 0),
        same: Number(a?.n) === Number(b?.n) && Number(a?.sum) === Number(b?.sum),
      };
    });
  });
}

/** The days that differ, neighbours together, and apart from them any large ones. */
function daysToList(table: Scope["table"], days: Group[]) {
  const between = (from: string, to: string): Condition => ({
    // "~" comes after everything that can follow the day in a date.
    sql: `${table.timestampCol} >= ? AND ${table.timestampCol} < ?`,
    args: [from, `${to}~`],
  });
  const list: (Scope & { there: number })[] = [];
  const large: Scope[] = [];
  let run: Group[] = [];
  const size = (groups: Group[]) => groups.reduce((n, group) => n + group.there, 0);
  const endRun = () => {
    const last = run[run.length - 1];
    if (last) list.push({ table, where: between(run[0].name, last.name), there: size(run) });
    run = [];
  };
  for (const day of days) {
    if (day.same) endRun();
    else if (Math.min(day.here, day.there) > LARGE_DAY) {
      endRun();
      large.push({ table, where: between(day.name, day.name) });
    } else {
      if (run.length > 0 && size(run) + day.there > MAX_LISTED) endRun();
      run.push(day);
    }
  }
  endRun();
  return { list, large };
}

export async function compare(db: WrappedUserDb, turso: Client): Promise<Difference> {
  const sides = [thisDevice(db), await theServer(db, turso)] as const;

  const tables = TABLES.map((table): Scope => ({ table, where: everything }));
  const days = await sumUp(sides, tables, (table) => `substr(${table.timestampCol}, 1, ${DAY})`);
  const planned = days.map((groups, i) => daysToList(TABLES[i], groups));
  const list = planned.flatMap((plan) => plan.list);

  // An import puts thousands of rows on one day, so look closer at such a day.
  const large = planned.flatMap((plan) => plan.large);
  const endings = await sumUp(sides, large, (table) => `substr(${table.pk}, -2)`);
  endings.forEach((groups, i) => {
    const { table, where } = large[i];
    const differing = groups.filter((group) => !group.same);
    if (differing.length === 0) return;
    const names = differing.map((group) => group.name);
    const ends = { sql: `substr(${table.pk}, -2) IN (${placeholdersFor(names)})`, args: names };
    const there = differing.reduce((n, group) => n + group.there, 0);
    list.push({ table, where: both(where, ends), there });
  });

  return byRow(db, sides, list);
}

/** The same, but only of these rows. */
export async function compareRows(
  db: WrappedUserDb,
  turso: Client,
  rows: KeysByTable,
): Promise<Difference> {
  const scopes = TABLES.flatMap((table) => {
    const keys = rows.get(table.name) ?? [];
    if (keys.length === 0) return [];
    const where = {
      sql: `${table.pk} IN (SELECT value FROM json_each(?))`,
      args: [JSON.stringify(keys)],
    };
    return { table, where, there: keys.length };
  });
  return byRow(db, [thisDevice(db), await theServer(db, turso)], scopes);
}

/** Of these words, those that the server has in a list of the user's own. */
async function inOwnLists(there: Side, words: string[]): Promise<Set<string>> {
  if (words.length === 0) return new Set();
  const sql = `SELECT id FROM list_entries WHERE id IN (SELECT value FROM json_each(?))
    AND list_id IN (SELECT id FROM lists WHERE is_default = 0)`;
  const [rows] = await there.ask([{ sql, args: [JSON.stringify(words)] }]);
  return new Set(rows.map((row) => String(row.id)));
}

/** List the rows of each scope on both sides, and sort them by who has the newer. */
async function byRow(
  db: WrappedUserDb,
  [here, there]: readonly [Side, Side],
  scopes: (Scope & { there: number })[],
): Promise<Difference> {
  const read = (side: Side, { table, where }: Scope) => {
    const { sql, args } = both(side.takesPart(table.name), where);
    const columns = `${table.pk} AS pk, ${table.timestampCol} AS at`;
    return { sql: `SELECT ${columns} FROM ${table.name} WHERE ${sql}`, args };
  };
  const found = new Map(TABLES.map((t) => [t.name, { ours: new Map(), theirs: new Map() }]));
  const keep = (into: "ours" | "theirs", listed: Scope[], answers: Row[][]) =>
    listed.forEach(({ table }, i) => {
      const dates: Map<string, string> = found.get(table.name)![into];
      for (const row of answers[i]) dates.set(String(row.pk), String(row.at));
    });

  keep("ours", scopes, await here.ask(scopes.map((scope) => read(here, scope))));
  const asked = scopes.filter((scope) => scope.there > 0);
  for (let next = 0; next < asked.length; ) {
    const request: typeof asked = [];
    for (let n = 0; next < asked.length; next++) {
      n += asked[next].there;
      if (request.length > 0 && n > MAX_LISTED) break;
      request.push(asked[next]);
    }
    const [first] = request;
    if (first.there > MAX_LISTED) {
      // An import or a restore can put any number of rows on one day.
      const { pk } = first.table;
      for (let after = "", more = true; more; ) {
        const where = both(first.where, { sql: `${pk} > ?`, args: [after] });
        const { sql, args } = read(there, { table: first.table, where });
        const page = { sql: `${sql} ORDER BY ${pk} LIMIT ${MAX_LISTED}`, args };
        const [rows] = await there.ask([page]);
        keep("theirs", request, [rows]);
        more = rows.length === MAX_LISTED;
        after = String(rows[rows.length - 1]?.pk);
      }
      continue;
    }
    keep("theirs", request, await there.ask(request.map((scope) => read(there, scope))));
  }

  const difference: Difference = { pull: new Map(), push: new Map() };
  for (const { name, pk, timestampCol, appendOnly } of TABLES) {
    const { ours, theirs }: Record<string, Map<string, string>> = found.get(name)!;
    // Rows that do not take part here may be held all the same.
    const alone = [...theirs.keys()].filter((key) => !ours.has(key));
    const builtInHere = new Set<string>();
    const builtIn = name === "list_entries" ? "list_id LIKE 'default-%'" : "0";
    for (let i = 0; i < alone.length; i += LOOKUP_SIZE) {
      const keys = alone.slice(i, i + LOOKUP_SIZE);
      const rows = await db.getAllAsync<Row>(
        `SELECT ${pk} AS pk, ${timestampCol} AS at, ${builtIn} AS built_in FROM ${name} WHERE ${pk} IN (${placeholdersFor(keys)})`,
        keys,
      );
      for (const row of rows) {
        if (row.at != null) ours.set(String(row.pk), String(row.at));
        if (row.built_in) builtInHere.add(String(row.pk));
      }
    }
    const heldOut = new Set(alone);
    // The words of a built-in list can be in the cloud under its old id, and are better here.
    const givesWay = !appendOnly && name !== "list_entries";
    const newer = [...theirs.keys()].filter((key) => {
      const [held, at] = [ours.get(key), theirs.get(key)!];
      return held === undefined || held < at || (held === at && heldOut.has(key) && givesWay);
    });
    // So they stay whatever the date, which a repair on another device moves by 1 ms.
    const words = newer.filter((key) => builtInHere.has(key));
    const own = await inOwnLists(there, words);
    const pull = newer.filter((key) => !builtInHere.has(key) || own.has(key));
    const push = [...ours].filter(
      ([key, at]) =>
        !heldOut.has(key) && (!theirs.has(key) || (!appendOnly && at > theirs.get(key)!)),
    );
    if (pull.length > 0) difference.pull.set(name, pull);
    if (push.length > 0)
      difference.push.set(
        name,
        push.map(([key]) => key),
      );
  }
  return difference;
}
