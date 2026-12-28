/**
 * Getting the server's tables ready, and knowing which columns both sides hold.
 * Set-up is recorded only once the server is read back complete. A device that
 * recorded it wrongly, as builds before JTN-49 could, is found and catches up.
 */
import type { Client, InStatement } from "@libsql/client/web";
import type { WrappedUserDb } from "./user-db";
import { CLOUD_APPEND_TABLES, MUTABLE_TABLES } from "./sync-helpers";
import {
  EPOCH,
  getSyncMeta,
  LAST_PULLED_AT_KEY,
  LAST_PUSHED_AT_KEY,
  LAST_SEEN_PUSH_VERSION_KEY,
  setSyncMeta,
  writeTogether,
} from "./sync-local";
import { USER_DB_MIGRATIONS } from "./user-migrations";

export type TableColumns = Map<string, string[]>;

interface LocalColumn {
  name: string;
  dflt_value: string | null;
}

export interface ServerSetup {
  /** The columns both this device and the server have, for each synced table. */
  columns: TableColumns;
  /** The server's tables were changed, so what it holds may be new to us. */
  changed: boolean;
}

const SCHEMA_VERSION_KEY = "remote_schema_version";
const COLUMNS_CACHE_KEY = "columns_cache";

/** Sent with rows, so that other devices know there is something to pull. */
export const BUMP_PUSH_VERSION: InStatement = {
  sql: "INSERT OR REPLACE INTO sync_meta (key, value) VALUES ('push_version', CAST(COALESCE((SELECT value FROM sync_meta WHERE key = 'push_version'), '0') AS INTEGER) + 1)",
  args: [],
};

const SYNCED_TABLES = [...MUTABLE_TABLES, ...CLOUD_APPEND_TABLES];

// ---------------------------------------------------------------------------
// What the migrations ask of the server
// ---------------------------------------------------------------------------

/**
 * Filter migrations for remote DB: skip app-level indexes (only keep _updated
 * indexes needed for delta sync) and skip data mutations (UPDATE/DELETE) that
 * are only relevant locally (e.g. seed data fixups).
 */
function isRemoteRelevant(sql: string): boolean {
  const t = sql.trim().toUpperCase();
  if (t.startsWith("CREATE INDEX") || t.startsWith("CREATE UNIQUE INDEX"))
    return sql.includes("_updated");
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
  return new Set(
    USER_DB_MIGRATIONS.slice(version + 1).flatMap((sql) => {
      const added = addedColumn(sql);
      if (added) return `${added.table}.${added.column}`;
      return /^\s*CREATE TABLE IF NOT EXISTS (\w+)/i.exec(sql)?.[1] ?? [];
    }),
  );
}

// ---------------------------------------------------------------------------
// Reading both sides
// ---------------------------------------------------------------------------

async function readLocalColumns(db: WrappedUserDb): Promise<Map<string, LocalColumn[]>> {
  const found = new Map<string, LocalColumn[]>();
  for (const { name } of SYNCED_TABLES)
    found.set(name, await db.getAllAsync<LocalColumn>(`PRAGMA table_info(${name})`));
  return found;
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
function missingFrom(
  server: TableColumns,
  local: Map<string, LocalColumn[]>,
): Map<string, LocalColumn[]> {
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
function sharedColumns(server: TableColumns, local: Map<string, LocalColumn[]>): TableColumns {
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
  local: Map<string, LocalColumn[]>,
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
const CHUNK_SIZE = 500;

/** SQL for "this column holds something other than its default". */
const isSet = (column: LocalColumn) => `${column.name} IS NOT ${column.dflt_value ?? "NULL"}`;

/**
 * Take the server's values of a column this device has only now begun to sync.
 * Rows pulled without it hold a default under the same date as the server's, and
 * their next edit would send that default over the real value.
 */
async function fetchColumn(
  db: WrappedUserDb,
  turso: Client,
  { name, pk, timestampCol }: MutableTable,
  column: LocalColumn,
): Promise<void> {
  const { rows } = await turso.execute(
    `SELECT ${pk} AS pk, ${timestampCol} AS at, ${column.name} AS value FROM ${name} WHERE ${isSet(column)}`,
  );
  if (rows.length === 0) return;
  await writeTogether(db, async () => {
    for (const { pk: key, at, value } of rows)
      await db.runAsync(
        `UPDATE ${name} SET ${column.name} = ? WHERE ${pk} = ? AND ${timestampCol} = ?`,
        [value, key, at],
      );
  });
}

/**
 * Send this device's values of a column it wrongly believed the server lacked,
 * where the server has a default for the same version of the row. The row moves on
 * by 1 ms: newer to other devices, but too little to beat an edit made since.
 */
async function resendColumn(
  db: WrappedUserDb,
  turso: Client,
  table: MutableTable,
  column: LocalColumn,
): Promise<void> {
  const { name, pk, timestampCol } = table;
  const filter = "pushFilter" in table ? ` AND ${table.pushFilter}` : "";
  const rows = await db.getAllAsync<{ pk: string; at: string; value: any }>(
    `SELECT ${pk} AS pk, ${timestampCol} AS at, ${column.name} AS value FROM ${name} WHERE ${isSet(column)}${filter}`,
  );
  const moves = rows.flatMap((row) => {
    const at = Date.parse(row.at);
    return Number.isNaN(at) ? [] : [{ ...row, next: new Date(at + 1).toISOString() }];
  });
  for (let i = 0; i < moves.length; i += CHUNK_SIZE) {
    const chunk = moves.slice(i, i + CHUNK_SIZE);
    const results = await turso.batch(
      [
        ...chunk.map((row) => ({
          sql: `UPDATE ${name} SET ${column.name} = ?, ${timestampCol} = ? WHERE ${pk} = ? AND ${timestampCol} = ? AND NOT (${isSet(column)})`,
          args: [row.value, row.next, row.pk, row.at],
        })),
        BUMP_PUSH_VERSION,
      ],
      "write",
    );
    const taken = chunk.filter((_, j) => results[j].rowsAffected > 0);
    await writeTogether(db, async () => {
      for (const row of taken)
        await db.runAsync(
          `UPDATE ${name} SET ${timestampCol} = ? WHERE ${pk} = ? AND ${timestampCol} = ?`,
          [row.next, row.pk, row.at],
        );
    });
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
  local: Map<string, LocalColumn[]>,
  version: number,
): Promise<void> {
  const isNew = addedAfter(version);
  const missing = missingFrom(known, local);

  const skipped = [...missing.keys()].filter((table) => !known.get(table)?.length);
  if (skipped.length > 0) {
    await setSyncMeta(db, LAST_PULLED_AT_KEY, EPOCH);
    // Without this a sync that fails before its pull leaves the next one to skip
    // it, and to push everything here over newer rows it has not seen.
    await db.runAsync("DELETE FROM sync_meta WHERE key = ?", [LAST_SEEN_PUSH_VERSION_KEY]);
  }
  if (skipped.some((table) => !isNew.has(table))) await setSyncMeta(db, LAST_PUSHED_AT_KEY, EPOCH);

  for (const table of MUTABLE_TABLES) {
    if (skipped.includes(table.name)) continue;
    for (const column of missing.get(table.name) ?? []) {
      await fetchColumn(db, turso, table, column);
      if (!isNew.has(`${table.name}.${column.name}`)) await resendColumn(db, turso, table, column);
    }
  }
}

/** Ready the server if it needs it. Costs no request once it has been done. */
export async function prepareServer(db: WrappedUserDb, turso: Client): Promise<ServerSetup> {
  const local = await readLocalColumns(db);
  const latest = USER_DB_MIGRATIONS.length - 1;
  const version = parseInt((await getSyncMeta(db, SCHEMA_VERSION_KEY)) ?? "-1", 10);
  const cached = parseCache(await getSyncMeta(db, COLUMNS_CACHE_KEY));

  if (version >= latest && cached && missingFrom(cached, local).size === 0)
    return { columns: sharedColumns(cached, local), changed: false };

  console.log(`[Sync] Setting up the server (${version + 1}→${latest})`);
  const { before, after } = await setUpServer(turso, local);
  if (version >= 0) await catchUp(db, turso, cached ?? before, local, version);

  const columns = sharedColumns(after, local);
  await setSyncMeta(db, COLUMNS_CACHE_KEY, JSON.stringify(Object.fromEntries(columns)));
  await setSyncMeta(db, SCHEMA_VERSION_KEY, String(latest));
  return { columns, changed: true };
}
