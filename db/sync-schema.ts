/**
 * Getting the server's tables ready, and knowing which columns both sides hold.
 * Set-up is recorded only once the server is read back complete. A device that
 * recorded it wrongly, as builds before JTN-49 could, is found and catches up.
 */
import type { Client, InStatement } from "@libsql/client/web";
import type { WrappedUserDb } from "./user-db";
import { CLOUD_APPEND_TABLES, MUTABLE_TABLES } from "./sync-helpers";
import {
  COMPARED_VERSION_KEY,
  EPOCH,
  getSyncMeta,
  LAST_PUSHED_AT_KEY,
  MOVED_VERSION,
  PAGE_SIZE,
  setSyncMeta,
  shifted,
  writeForSure,
} from "./sync-local";
import { partAddedBy, USER_DB_MIGRATIONS } from "./user-migrations";

export type TableColumns = Map<string, string[]>;
type LocalColumns = Map<string, LocalColumn[]>;

interface LocalColumn {
  name: string;
  dflt_value: string | null;
}

export const SCHEMA_VERSION_KEY = "remote_schema_version";
export const COLUMNS_CACHE_KEY = "columns_cache";

/** Sent with rows, so that other devices know there is something to pull. */
const BUMP_PUSH_VERSION: InStatement = {
  sql: "INSERT OR REPLACE INTO sync_meta (key, value) VALUES ('push_version', CAST(COALESCE((SELECT value FROM sync_meta WHERE key = 'push_version'), '0') AS INTEGER) + 1)",
  args: [],
};

/** With these around it, a batch raises the version only if it changed something. */
export const MARK_CHANGES: InStatement = {
  sql: "INSERT OR REPLACE INTO sync_meta (key, value) VALUES ('push_mark', total_changes())",
  args: [],
};
export const BUMP_IF_CHANGED: InStatement = {
  sql: "INSERT OR REPLACE INTO sync_meta (key, value) SELECT 'push_version', CAST(COALESCE((SELECT value FROM sync_meta WHERE key = 'push_version'), '0') AS INTEGER) + 1 WHERE total_changes() > (SELECT CAST(value AS INTEGER) + 1 FROM sync_meta WHERE key = 'push_mark')",
  args: [],
};

const SYNCED_TABLES = [...MUTABLE_TABLES, ...CLOUD_APPEND_TABLES];

/**
 * Every table a server is set up with, but for its own notes. Early builds sent rows of more
 * tables than are synced now.
 */
export const SERVER_TABLES = USER_DB_MIGRATIONS.flatMap(
  (sql) => /^\s*CREATE TABLE IF NOT EXISTS (\w+)/i.exec(sql)?.[1] ?? [],
).filter((table) => table !== "sync_meta");

// ---------------------------------------------------------------------------
// What the migrations ask of the server
// ---------------------------------------------------------------------------

/**
 * Filter migrations for remote DB: skip app-level indexes (only keep _updated
 * indexes needed for delta sync) and skip data mutations (UPDATE/DELETE) that
 * are only relevant locally (e.g. seed data fixups). Triggers date the edits of
 * a device; the server keeps the dates it is sent.
 */
function isRemoteRelevant(sql: string): boolean {
  const t = sql.trim().toUpperCase();
  if (t.startsWith("CREATE INDEX") || t.startsWith("CREATE UNIQUE INDEX"))
    return sql.includes("_updated");
  if (t.startsWith("CREATE TRIGGER") || t.startsWith("DROP INDEX")) return false;
  if (t.startsWith("UPDATE ") || t.startsWith("DELETE ")) return false;
  return true;
}

/** The column a migration adds, or null for one that can safely run twice. */
function addedColumn(sql: string): { table: string; column: string } | null {
  const match = /^\s*ALTER TABLE (\w+) ADD COLUMN (\w+)/i.exec(sql);
  return match ? { table: match[1], column: match[2] } : null;
}

/** Every table a remote migration alters, synced or not. */
const ALTERED_TABLES = new Set(
  USER_DB_MIGRATIONS.filter(isRemoteRelevant).flatMap((sql) => addedColumn(sql)?.table ?? []),
);

/**
 * The statements that bring a server holding `columns` up to date. Only a
 * missing column is added, so they run as one batch: all of it or none of it.
 */
function setupStatements(columns: TableColumns): InStatement[] {
  return USER_DB_MIGRATIONS.filter(isRemoteRelevant)
    .filter((sql) => {
      const added = addedColumn(sql);
      return !added || !columns.get(added.table)?.includes(added.column);
    })
    .map((sql) => ({ sql, args: [] }));
}

/**
 * What the migrations past `version` bring, as `table` or `table.column`. A
 * device recorded at `version` was right not to expect any of it on the server.
 */
function addedAfter(version: number): Set<string> {
  return new Set(USER_DB_MIGRATIONS.slice(version + 1).flatMap((sql) => partAddedBy(sql) ?? []));
}

// ---------------------------------------------------------------------------
// Reading both sides
// ---------------------------------------------------------------------------

/** The words of the migrations that define a table, its columns among them. */
function definedIn(table: string): Set<string> {
  const defines = new RegExp(`^\\s*(CREATE TABLE IF NOT EXISTS|ALTER TABLE) ${table}\\b`, "i");
  return new Set(
    USER_DB_MIGRATIONS.filter((sql) => defines.test(sql))
      .join(" ")
      .match(/\w+/g),
  );
}

async function readLocalColumns(db: WrappedUserDb): Promise<LocalColumns> {
  const found: LocalColumns = new Map();
  for (const { name } of SYNCED_TABLES)
    found.set(name, await db.getAllAsync<LocalColumn>(`PRAGMA table_info(${name})`));
  return found;
}

/**
 * The columns the server must have: those this build's migrations define. A newer
 * build that was rolled back may have left others, synced only if both sides do.
 */
function requiredColumns(local: LocalColumns): LocalColumns {
  return new Map(
    [...local].map(([table, columns]) => {
      const known = definedIn(table);
      return [table, columns.filter((column) => known.has(column.name))];
    }),
  );
}

/** A table the server does not have reads as one with no columns. */
async function readServerColumns(turso: Client): Promise<TableColumns> {
  const tables = [...new Set([...SYNCED_TABLES.map((table) => table.name), ...ALTERED_TABLES])];
  const results = await turso.batch(
    tables.map((table) => ({ sql: `PRAGMA table_info(${table})`, args: [] })),
    "read",
  );
  return new Map(
    tables.map((table, i) => [table, results[i].rows.map((row) => String(row.name ?? row[1]))]),
  );
}

function parseCache(cached: string | null): TableColumns | null {
  return cached ? new Map(Object.entries(JSON.parse(cached) as Record<string, string[]>)) : null;
}

/** The local columns a server is missing, for each table that is short of any. */
function missingFrom(server: TableColumns, local: LocalColumns): LocalColumns {
  const missing = new Map<string, LocalColumn[]>();
  for (const [table, columns] of local) {
    const held = new Set(server.get(table));
    const absent = columns.filter((column) => !held.has(column.name));
    if (absent.length > 0) missing.set(table, absent);
  }
  return missing;
}

/**
 * The columns to sync. A newer app may have given the server a column this one
 * does not have; naming it in a local query would fail the whole sync.
 */
function sharedColumns(server: TableColumns, local: LocalColumns): TableColumns {
  const shared: TableColumns = new Map();
  for (const [table, columns] of local) {
    const held = new Set(server.get(table));
    shared.set(
      table,
      columns.map((column) => column.name).filter((name) => held.has(name)),
    );
  }
  return shared;
}

// ---------------------------------------------------------------------------
// Set-up and catching up
// ---------------------------------------------------------------------------

async function setUpServer(
  turso: Client,
  local: LocalColumns,
): Promise<{ before: TableColumns; after: TableColumns }> {
  const before = await readServerColumns(turso);
  try {
    await turso.batch(setupStatements(before), "write");
  } catch (err) {
    // Another device added the same column between our read and our write.
    if (!/duplicate column/i.test(String(err))) throw err;
    await turso.batch(setupStatements(await readServerColumns(turso)), "write");
  }
  const after = await readServerColumns(turso);

  const missing = missingFrom(after, local);
  if (missing.size > 0) {
    const names = [...missing].flatMap(([table, cols]) => cols.map((c) => `${table}.${c.name}`));
    throw new Error(`Sync server is missing ${names.join(", ")}`);
  }
  return { before, after };
}

type MutableTable = (typeof MUTABLE_TABLES)[number];
type SyncedTable = (typeof SYNCED_TABLES)[number];
const isMutable = (table: SyncedTable): table is MutableTable =>
  MUTABLE_TABLES.some(({ name }) => name === table.name);
const CHUNK_SIZE = 500;

/** SQL for "this column holds something other than its default". */
const isSet = (column: LocalColumn) => `${column.name} IS NOT ${column.dflt_value ?? "NULL"}`;

/** A repair moves a row on by 1 ms, and more than one device may have done so. */
const REPAIR_WINDOW_MS = 10;

const hasDate = (row: Record<string, any>) => !Number.isNaN(Date.parse(String(row.at)));
const selectWithSet = (columns: LocalColumn[]) =>
  columns.map((c, i) => `, ${c.name} AS value${i}, ${isSet(c)} AS set${i}`).join("");
const setValues = (row: Record<string, any>, columns: LocalColumn[]) =>
  columns.flatMap((c, i) =>
    Number(row[`set${i}`]) ? [{ column: c, value: row[`value${i}`] }] : [],
  );

/**
 * Fill in, on the server, columns this device wrongly believed it lacked, where it
 * has a default for the same version of the row. The row moves on by 1 ms: newer
 * than that version, but not than any edit made since.
 */
async function resendColumns(
  db: WrappedUserDb,
  turso: Client,
  table: MutableTable,
  columns: LocalColumn[],
): Promise<void> {
  const { name, pk, timestampCol: at } = table;
  const filter = "pushFilter" in table ? ` AND ${table.pushFilter}` : "";
  const rows = await db.getAllAsync<Record<string, any>>(
    `SELECT ${pk} AS pk, ${at} AS at${selectWithSet(columns)} FROM ${name} WHERE (${columns.map(isSet).join(" OR ")})${filter}`,
  );
  const updates = rows.filter(hasDate).map((row) => {
    const ours = setValues(row, columns);
    const fill = ours.map(
      ({ column: c }) => `${c.name} = CASE WHEN ${isSet(c)} THEN ${c.name} ELSE ? END, `,
    );
    return {
      sql: `UPDATE ${name} SET ${fill.join("")}${at} = strftime('%Y-%m-%dT%H:%M:%fZ', ${at}, '+0.001 seconds') WHERE ${pk} = ? AND ${at} BETWEEN ? AND ? AND NOT (${ours.map(({ column }) => isSet(column)).join(" AND ")})`,
      args: [...ours.map(({ value }) => value), row.pk, row.at, shifted(row.at, REPAIR_WINDOW_MS)],
    };
  });
  for (let i = 0; i < updates.length; i += CHUNK_SIZE)
    await turso.batch([...updates.slice(i, i + CHUNK_SIZE), BUMP_PUSH_VERSION], "write");
}

/**
 * Take the server's values of columns this device has only now begun to sync. Its
 * rows hold defaults under the same date, so the compare finds no difference, and
 * their next edit would send those defaults over the real values.
 */
async function fetchColumns(
  db: WrappedUserDb,
  turso: Client,
  table: SyncedTable,
  columns: LocalColumn[],
): Promise<void> {
  const { name, pk, timestampCol: at } = table;
  // Of a card that was only moved to another list, the pull takes just the list.
  // A session never changes, and its date is put together by each side for itself.
  const same = isMutable(table) ? `IN (${at}, ${MOVED_VERSION})` : "IS NOT NULL";
  // In pages, because the server limits the size of an answer.
  let after = "";
  for (;;) {
    const { rows } = await turso.execute({
      sql: `SELECT ${pk} AS pk, ${at} AS at${selectWithSet(columns)} FROM ${name} WHERE (${columns.map(isSet).join(" OR ")}) AND ${pk} > ? ORDER BY ${pk} LIMIT ${PAGE_SIZE}`,
      args: [after],
    });
    const write = async (tx: WrappedUserDb) => {
      for (const row of rows) {
        const theirs = setValues(row, columns);
        await tx.runAsync(
          `UPDATE ${name} SET ${theirs.map(({ column }) => `${column.name} = ?`).join(", ")} WHERE ${pk} = ? AND ? ${same}`,
          [...theirs.map(({ value }) => value), row.pk, row.at],
        );
      }
    };
    if (rows.length > 0) await writeForSure(db, write);
    if (rows.length < PAGE_SIZE) return;
    after = String(rows[rows.length - 1].pk);
  }
}

/**
 * Catch up on what this device did not sync until now, `known` being what it did.
 * It is new in this release, and others may have filled it already; or an older
 * build wrongly recorded it as missing, and never sent what was here either.
 */
async function catchUp(
  db: WrappedUserDb,
  turso: Client,
  known: TableColumns,
  shared: TableColumns,
  local: LocalColumns,
  version: number,
): Promise<void> {
  const isNew = addedAfter(version);
  const required = missingFrom(known, requiredColumns(local));
  const missing = missingFrom(known, local);

  const skipped = [...required.keys()].filter((table) => !known.get(table)?.length);
  // The next compare does the rest, also if this sync ends before it gets there.
  await db.runAsync("DELETE FROM sync_meta WHERE key = ?", [COMPARED_VERSION_KEY]);
  if (skipped.some((table) => !isNew.has(table))) await setSyncMeta(db, LAST_PUSHED_AT_KEY, EPOCH);

  for (const table of SYNCED_TABLES) {
    if (skipped.includes(table.name)) continue;
    const synced = shared.get(table.name) ?? [];
    const columns = (missing.get(table.name) ?? []).filter(({ name }) => synced.includes(name));
    if (columns.length === 0) continue;
    const unsent = (required.get(table.name) ?? []).filter(
      (column) => !isNew.has(`${table.name}.${column.name}`),
    );
    // A session never changes, and was sent with all that it has here.
    if (unsent.length > 0 && isMutable(table)) await resendColumns(db, turso, table, unsent);
    await fetchColumns(db, turso, table, columns);
  }
}

/**
 * Ready the server if it needs it, and return the columns both sides have for each
 * synced table. Costs no request once it has been done.
 */
export async function prepareServer(db: WrappedUserDb, turso: Client): Promise<TableColumns> {
  const local = await readLocalColumns(db);
  const required = requiredColumns(local);
  const latest = USER_DB_MIGRATIONS.length - 1;
  const version = parseInt((await getSyncMeta(db, SCHEMA_VERSION_KEY)) ?? "-1", 10);
  const cached = parseCache(await getSyncMeta(db, COLUMNS_CACHE_KEY));

  if (version >= latest && cached && missingFrom(cached, required).size === 0)
    return sharedColumns(cached, local);

  console.log(`[Sync] Setting up the server (${version + 1}→${latest})`);
  const { before, after } = await setUpServer(turso, required);
  const columns = sharedColumns(after, local);
  if (version >= 0) await catchUp(db, turso, cached ?? before, columns, local, version);

  await setSyncMeta(db, COLUMNS_CACHE_KEY, JSON.stringify(Object.fromEntries(columns)));
  await setSyncMeta(db, SCHEMA_VERSION_KEY, String(latest));
  return columns;
}
