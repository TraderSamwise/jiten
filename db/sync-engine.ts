import type { Client, InStatement } from "@libsql/client/web";
import type { WrappedUserDb } from "./user-db";
import { MUTABLE_TABLES, CLOUD_APPEND_TABLES } from "./sync-helpers";
import {
  EPOCH,
  getSyncMeta,
  LAST_PULLED_AT_KEY,
  LAST_PUSHED_AT_KEY,
  LAST_SEEN_PUSH_VERSION_KEY,
  PAGE_SIZE,
  setSyncMeta,
  writeTogether,
} from "./sync-local";
import { BUMP_PUSH_VERSION, prepareServer, type TableColumns } from "./sync-schema";
import { captureException } from "@/lib/sentry";

export interface SyncResult {
  ok: boolean;
  error?: string;
  pulled: number;
  pushed: number;
}

const LAST_SYNC_COMPLETED_AT_KEY = "last_sync_completed_at";
/** Past this many newly refused rows the fault is not in the rows, so the sync fails. */
const MAX_REFUSED_ROWS = 20;
/** SQLite allows an expression a depth of 1000. The rest take their turn next time. */
const MAX_PAIRS_ASKED = 500;

const REFUSED_PULL_KEY = "refused_pull";
const REFUSED_PUSH_KEY = "refused_push";
const LOSING_PAIRS_KEY = "losing_pairs";

/** Primary keys by table. */
type RowKeys = Record<string, string[]>;

/** What one sync's pull hands to its push. */
interface PullOutcome {
  pulled: number;
  pulledKeys: Map<string, Set<string>>;
  /** Rows this device could not take, to be asked for again. */
  refused: RowKeys;
}

interface Outgoing {
  statement: InStatement;
  /** Absent for a statement that carries no row of the user's. */
  row?: { table: string; key: string };
}

function getColumns(
  columns: TableColumns,
  table: string,
  exclude: readonly string[] = [],
): string[] {
  return (columns.get(table) ?? []).filter((column) => !exclude.includes(column));
}

const isConstraintError = (err: unknown) => /constraint/i.test(String(err));

const reported = new Set<string>();
/** Say once per launch that rows were left out, and why. */
function reportSkippedRows(direction: "pull" | "push", reason: string): void {
  console.warn(`[Sync] ${direction} left a row out: ${reason}`);
  const key = `${direction} ${reason}`;
  if (reported.has(key)) return;
  reported.add(key);
  captureException(new Error(`Sync ${direction} left a row out: ${reason}`), {
    tags: { type: "sync" },
  });
}

// ---------------------------------------------------------------------------
// Rows that cannot simply be written
// ---------------------------------------------------------------------------

/**
 * Refused rows are remembered by key while the cursors move on. Holding a cursor
 * back for them instead would send or fetch everything since, on every sync.
 */
async function readRefused(db: WrappedUserDb, key: string): Promise<RowKeys> {
  const saved = await getSyncMeta(db, key);
  return saved ? (JSON.parse(saved) as RowKeys) : {};
}

async function saveRefused(
  db: WrappedUserDb,
  key: string,
  before: RowKeys,
  after: RowKeys,
): Promise<void> {
  const next = JSON.stringify(after);
  if (next !== JSON.stringify(before)) await setSyncMeta(db, key, next);
}

function refuse(refused: RowKeys, before: RowKeys, table: string, key: string): void {
  (refused[table] ??= []).push(key);
  // A refused pair is no fault: the next sync settles it.
  const added = Object.entries(refused).flatMap(([name, keys]) =>
    name === "confusion_pairs" ? [] : keys.filter((k) => !before[name]?.includes(k)),
  );
  if (added.length > MAX_REFUSED_ROWS)
    throw new Error(`Sync could not write more than ${MAX_REFUSED_ROWS} rows`);
}

/** Server ids of confusion pairs to delete with the next push of the ids that won. */
async function readLosingPairs(db: WrappedUserDb): Promise<string[]> {
  return JSON.parse((await getSyncMeta(db, LOSING_PAIRS_KEY)) ?? "[]") as string[];
}

const placeholdersFor = (values: readonly unknown[]) => values.map(() => "?").join(", ");

/**
 * Whether any row belongs to a list this device does not have. The built-in
 * lists never sync, and are made when the Lists tab is first opened, but cards
 * in them do sync.
 */
async function hasUnknownList(
  db: WrappedUserDb,
  table: string,
  rows: Record<string, any>[],
): Promise<boolean> {
  if (table !== "list_entries" && table !== "srs_cards") return false;
  const wanted = [...new Set(rows.map((row) => row.list_id).filter((id) => id != null))];
  const CHUNK_SIZE = 500;
  for (let i = 0; i < wanted.length; i += CHUNK_SIZE) {
    const chunk = wanted.slice(i, i + CHUNK_SIZE);
    const found = await db.getAllAsync(
      `SELECT id FROM lists WHERE id IN (${chunk.map(() => "?").join(",")})`,
      chunk,
    );
    if (found.length < chunk.length) return true;
  }
  return false;
}

/**
 * The rows, of those just written, that this device does not hold after all. The
 * native driver returns a refused statement as if it had worked, so the only way
 * to know is to look.
 */
async function findUnwritten(
  db: WrappedUserDb,
  { name, pk, timestampCol }: { name: string; pk: string; timestampCol: string },
  written: Map<string, string>,
): Promise<string[]> {
  const unwritten: string[] = [];
  const keys = [...written.keys()];
  const CHUNK_SIZE = 500;
  for (let i = 0; i < keys.length; i += CHUNK_SIZE) {
    const chunk = keys.slice(i, i + CHUNK_SIZE);
    const rows = await db.getAllAsync<{ pk: string; at: string }>(
      `SELECT ${pk} AS pk, ${timestampCol} AS at FROM ${name} WHERE ${pk} IN (${placeholdersFor(chunk)})`,
      chunk,
    );
    const held = new Map(rows.map((row) => [String(row.pk), String(row.at)]));
    unwritten.push(...chunk.filter((key) => (held.get(key) ?? "") < written.get(key)!));
  }
  return unwritten;
}

/** The columns of idx_confusion_pairs_unique. */
const PAIR_KEY = [
  "entry_id_a",
  "kanji_literal_a",
  "entry_id_b",
  "kanji_literal_b",
  "confusion_type",
] as const;

const samePair = PAIR_KEY.map((c) => `${c} = ?`).join(" AND ");
const pairKeyOf = (row: Record<string, any>) => PAIR_KEY.map((c) => row[c]);

/** This device's row for the same pair as `remote`, under another id. */
async function findSamePair(
  db: WrappedUserDb,
  remote: Record<string, any>,
): Promise<Record<string, any> | null> {
  // The index does not hold a word pair, whose literals are NULL, to be unique.
  if (remote.kanji_literal_a == null || remote.kanji_literal_b == null) return null;
  return db.getFirstAsync<Record<string, any>>(
    `SELECT * FROM confusion_pairs WHERE id <> ? AND ${samePair}`,
    [remote.id, ...pairKeyOf(remote)],
  );
}

/**
 * Which ids the server holds, of those pulled and this device's own for the same
 * pairs. Only the server can tell a push that failed from one whose reply was lost.
 */
async function pairIdsOnServer(
  db: WrappedUserDb,
  turso: Client,
  pulled: Record<string, any>[],
): Promise<Set<string>> {
  const ids = new Set(pulled.map((row) => String(row.id)));
  const unsure: string[] = [];
  for (const row of pulled) {
    const local = await findSamePair(db, row);
    if (local && !ids.has(String(local.id))) unsure.push(String(local.id));
  }
  if (unsure.length > 0) {
    const { rows } = await turso.execute({
      sql: `SELECT id FROM confusion_pairs WHERE id IN (${placeholdersFor(unsure)})`,
      args: unsure,
    });
    for (const row of rows) ids.add(String(row.id));
  }
  return ids;
}

/**
 * Merge a pair two devices recorded under ids of their own; only one fits here.
 * An id the server lacks gives way to the server's. Between two it has, the
 * smaller wins, so that devices settling it at the same time agree.
 */
async function settlePair(
  db: WrappedUserDb,
  remote: Record<string, any>,
  cols: string[],
  onServer: Set<string>,
): Promise<{ id: string; replaced: string; loser: string | null; push: boolean } | null> {
  const local = await findSamePair(db, remote);
  if (!local) return null;

  const [localId, remoteId] = [String(local.id), String(remote.id)];
  const bothSent = onServer.has(localId);
  const id = bothSent && localId < remoteId ? localId : remoteId;
  const newer = String(local.updated_at) > String(remote.updated_at) ? local : remote;
  const merged: Record<string, any> = {
    ...remote,
    id,
    // The larger, not the sum: a sync that is repeated must not count twice.
    confusion_count: Math.max(local.confusion_count, remote.confusion_count),
    last_confused_at:
      local.last_confused_at > remote.last_confused_at
        ? local.last_confused_at
        : remote.last_confused_at,
    created_at: local.created_at < remote.created_at ? local.created_at : remote.created_at,
    deleted_at: newer.deleted_at,
  };
  const push = bothSent || cols.some((c) => merged[c] !== remote[c]);
  if (push)
    merged.updated_at = new Date(
      Math.max(Date.now(), (Date.parse(newer.updated_at) || 0) + 1),
    ).toISOString();
  await db.runAsync(
    `UPDATE confusion_pairs SET ${cols.map((c) => `${c} = ?`).join(", ")} WHERE id = ?`,
    [...cols.map((c) => merged[c]), localId],
  );
  return {
    id,
    replaced: localId,
    loser: bothSent ? (id === localId ? remoteId : localId) : null,
    push,
  };
}

// ---------------------------------------------------------------------------
// Pull: remote → local (batched SELECTs)
// ---------------------------------------------------------------------------

async function pullAll(
  localDb: WrappedUserDb,
  turso: Client,
  columns: TableColumns,
  lastSyncAt: string,
  refusedBefore: RowKeys,
  /** Pairs the server refused from here, as it does if it holds them under another id. */
  refusedPairs: string[],
  onProgress?: (progress: number) => void,
): Promise<PullOutcome> {
  const outcome: PullOutcome = {
    pulled: 0,
    pulledKeys: new Map(),
    refused: {},
  };
  const { pulledKeys: pulledKeysByTable, refused } = outcome;
  // Build per-table pull metadata
  const tableMeta: {
    name: string;
    pk: string;
    timestampCol: string;
    cols: string[];
    mutable: boolean;
  }[] = [];

  for (const table of MUTABLE_TABLES) {
    const excludeCols = "excludeCols" in table ? table.excludeCols : undefined;
    const cols = getColumns(columns, table.name, excludeCols);
    if (cols.length === 0) continue;
    tableMeta.push({ ...table, cols, mutable: true });
  }
  for (const table of CLOUD_APPEND_TABLES) {
    const cols = getColumns(columns, table.name);
    if (cols.length === 0) continue;
    tableMeta.push({ ...table, cols, mutable: false });
  }

  for (let ti = 0; ti < tableMeta.length; ti++) {
    const meta = tableMeta[ti];
    const colList = meta.cols.join(", ");
    const placeholders = meta.cols.map(() => "?").join(", ");

    const again = refusedBefore[meta.name] ?? [];
    let orAgain = again.length > 0 ? ` OR ${meta.pk} IN (${placeholdersFor(again)})` : "";
    const args = [lastSyncAt, ...again];
    if (meta.name === "confusion_pairs" && refusedPairs.length > 0) {
      const pairs = await localDb.getAllAsync<Record<string, any>>(
        `SELECT * FROM confusion_pairs WHERE id IN (${placeholdersFor(refusedPairs)})`,
        refusedPairs,
      );
      orAgain += pairs.map(() => ` OR (${samePair})`).join("");
      args.push(...pairs.flatMap(pairKeyOf));
    }
    // Keys first, then the rows a page at a time: the server limits the size of
    // an answer, and a large library's cards do not fit in one.
    const changed = await turso.execute({
      sql: `SELECT ${meta.pk} AS pk FROM ${meta.name} WHERE ${meta.timestampCol} > ?${orAgain}`,
      args,
    });
    const keys = changed.rows.map((row) => String(row.pk));
    if (keys.length > 0) console.log(`[Sync] pull ${meta.name}: ${keys.length} rows`);
    const pages = Math.ceil(keys.length / PAGE_SIZE);
    if (pages === 0) onProgress?.((ti + 1) / tableMeta.length);

    for (let page = 0; page < pages; page++) {
      const pageKeys = keys.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
      const { rows } = await turso.execute({
        sql: `SELECT ${colList} FROM ${meta.name} WHERE ${meta.pk} IN (${placeholdersFor(pageKeys)})`,
        args: pageKeys,
      });
      onProgress?.((ti + (page + 1) / pages) / tableMeta.length);

      const unknownList = await hasUnknownList(localDb, meta.name, rows);
      const written = new Map<string, string>();
      const losingPairs: string[] = [];
      const pairsOnServer =
        meta.name === "confusion_pairs"
          ? await pairIdsOnServer(localDb, turso, rows)
          : new Set<string>();
      const write = async () => {
        if (meta.mutable) {
          // Batch fetch local timestamps for LWW comparison (chunked to stay under SQLite param limit)
          const PK_CHUNK = 500;
          const pks = rows.map((r: any) => r[meta.pk] ?? r[meta.cols.indexOf(meta.pk)]);
          const localTimestamps = new Map<string, string>();
          for (let ci = 0; ci < pks.length; ci += PK_CHUNK) {
            const chunk = pks.slice(ci, ci + PK_CHUNK);
            const localRows = await localDb.getAllAsync<Record<string, any>>(
              `SELECT ${meta.pk} AS _pk, ${meta.timestampCol} AS _ts FROM ${meta.name} WHERE ${meta.pk} IN (${chunk.map(() => "?").join(",")})`,
              chunk,
            );
            for (const r of localRows) {
              localTimestamps.set(String(r._pk), String(r._ts ?? ""));
            }
          }

          // Rows held here under the same key go first: settling a pair moves one of
          // them on, and the server's older copy of it must not then undo that.
          const isHeld = (row: any) => localTimestamps.has(String(row[meta.pk]));
          const ordered = [...rows.filter(isHeld), ...rows.filter((row) => !isHeld(row))];
          for (const row of ordered) {
            const pkVal = String(row[meta.pk] ?? row[meta.cols.indexOf(meta.pk)]);
            const remoteTs = String(
              row[meta.timestampCol] ?? row[meta.cols.indexOf(meta.timestampCol)] ?? "",
            );
            const localTs = localTimestamps.get(pkVal);
            if (localTs && localTs >= remoteTs) continue;

            const values = meta.cols.map((c) => {
              const v = row[c] ?? row[meta.cols.indexOf(c)];
              return v === undefined ? null : v;
            });
            // Use ON CONFLICT DO UPDATE to preserve local-only columns (e.g. raw_content)
            const updateCols = meta.cols.filter((c) => c !== meta.pk);
            const updateSet = updateCols.map((c) => `${c}=excluded.${c}`).join(", ");
            const pulledPairs = pulledKeysByTable.get("confusion_pairs");
            try {
              const settled =
                meta.name === "confusion_pairs"
                  ? await settlePair(
                      localDb,
                      Object.fromEntries(meta.cols.map((c, i) => [c, values[i]])),
                      meta.cols,
                      pairsOnServer,
                    )
                  : null;
              if (settled) {
                if (settled.replaced !== settled.id) written.delete(settled.replaced);
                if (settled.loser) losingPairs.push(settled.loser);
                outcome.pulled++;
                if (settled.push) {
                  pulledPairs?.delete(settled.id);
                  continue;
                }
              } else {
                await localDb.runAsync(
                  `INSERT INTO ${meta.name} (${colList}) VALUES (${placeholders}) ON CONFLICT(${meta.pk}) DO UPDATE SET ${updateSet}`,
                  values,
                );
                written.set(pkVal, remoteTs);
                outcome.pulled++;
              }
            } catch (err) {
              // findUnwritten has the last word on what was refused.
              if (!isConstraintError(err)) throw err;
              reportSkippedRows("pull", String(err));
              written.set(pkVal, remoteTs);
            }
            let pulledKeys = pulledKeysByTable.get(meta.name);
            if (!pulledKeys) {
              pulledKeys = new Set<string>();
              pulledKeysByTable.set(meta.name, pulledKeys);
            }
            pulledKeys.add(pkVal);
          }
        } else {
          // Append-only: INSERT OR IGNORE
          for (const row of rows) {
            const pkVal = String(row[meta.pk] ?? row[meta.cols.indexOf(meta.pk)]);
            const values = meta.cols.map((c) => {
              const v = row[c] ?? row[meta.cols.indexOf(c)];
              return v === undefined ? null : v;
            });
            try {
              await localDb.runAsync(
                `INSERT OR IGNORE INTO ${meta.name} (${colList}) VALUES (${placeholders})`,
                values,
              );
            } catch {
              // ignore
            }
            let pulledKeys = pulledKeysByTable.get(meta.name);
            if (!pulledKeys) {
              pulledKeys = new Set<string>();
              pulledKeysByTable.set(meta.name, pulledKeys);
            }
            pulledKeys.add(pkVal);
            outcome.pulled++;
          }
        }
        if (losingPairs.length > 0)
          await setSyncMeta(
            localDb,
            LOSING_PAIRS_KEY,
            JSON.stringify([...(await readLosingPairs(localDb)), ...losingPairs]),
          );
        for (const key of await findUnwritten(localDb, meta, written)) {
          reportSkippedRows("pull", `${meta.name} refused a row`);
          refuse(refused, refusedBefore, meta.name, key);
        }
      };
      await writeTogether(localDb, write, unknownList);
    }
  }
  return outcome;
}

// ---------------------------------------------------------------------------
// Push: local → remote (batched per table)
// ---------------------------------------------------------------------------

/** The place in the batch of a row the server refused, or null for any other failure. */
function refusedStatement(err: unknown): number | null {
  const { statementIndex } = err as { statementIndex?: unknown };
  return typeof statementIndex === "number" && isConstraintError(err) ? statementIndex : null;
}

/**
 * Send one batch, leaving out any row the server refuses. `migrate` is `batch`
 * with foreign keys off: the hosted server enforces them, and it never has the
 * parent of a card in a built-in list, which stays local.
 */
async function sendBatch(
  turso: Client,
  batch: Outgoing[],
  refused: RowKeys,
  refusedBefore: RowKeys,
): Promise<void> {
  const left = [...batch];
  for (;;) {
    try {
      await turso.migrate(left.map(({ statement }) => statement));
      return;
    } catch (err) {
      const index = refusedStatement(err);
      const row = index === null ? undefined : left[index]?.row;
      if (index === null || !row) throw err;
      reportSkippedRows("push", String(err));
      refuse(refused, refusedBefore, row.table, row.key);
      left.splice(index, 1);
    }
  }
}

async function pushAll(
  localDb: WrappedUserDb,
  turso: Client,
  columns: TableColumns,
  lastSyncAt: string,
  { pulledKeys: pulledKeysByTable }: PullOutcome,
  refusedBefore: RowKeys,
  onProgress?: (progress: number) => void,
): Promise<{ pushed: number; refused: RowKeys }> {
  const outgoing: Outgoing[] = [];
  /** Rows refused earlier: sent along with others, but no reason to send by themselves. */
  const again: Outgoing[] = [];
  /** Which of those still exist. */
  const stillRefused: RowKeys = {};

  for (const table of MUTABLE_TABLES) {
    const excludeCols = "excludeCols" in table ? table.excludeCols : undefined;
    const cols = getColumns(columns, table.name, excludeCols);
    if (cols.length === 0) continue;
    const colList = cols.join(", ");
    const placeholders = cols.map(() => "?").join(", ");
    const filter = "pushFilter" in table ? ` AND ${table.pushFilter}` : "";
    const rows = await localDb.getAllAsync<Record<string, any>>(
      `SELECT ${colList} FROM ${table.name} WHERE ${table.timestampCol} > ?${filter}`,
      [lastSyncAt],
    );
    const refused = refusedBefore[table.name] ?? [];
    const refusedRows = refused.length
      ? await localDb.getAllAsync<Record<string, any>>(
          `SELECT ${colList} FROM ${table.name} WHERE ${table.pk} IN (${placeholdersFor(refused)}) AND ${table.timestampCol} <= ?${filter}`,
          [...refused, lastSyncAt],
        )
      : [];
    const pulledKeys = pulledKeysByTable.get(table.name);
    const pushRows = pulledKeys
      ? rows.filter((row) => !pulledKeys.has(String(row[table.pk])))
      : rows;
    console.log(`[Sync] push ${table.name}: ${pushRows.length} rows`);
    // Use ON CONFLICT DO UPDATE instead of INSERT OR REPLACE to avoid
    // DELETE+INSERT cycle which triggers FK cascade violations.
    const updateCols = cols.filter((c) => c !== table.pk);
    const updateSet = updateCols.map((c) => `${c}=excluded.${c}`).join(", ");
    const upsert = (row: Record<string, any>): Outgoing => ({
      statement: {
        // Another device may have sent a newer version since our pull.
        sql: `INSERT INTO ${table.name} (${colList}) VALUES (${placeholders}) ON CONFLICT(${table.pk}) DO UPDATE SET ${updateSet} WHERE excluded.${table.timestampCol} > COALESCE(${table.name}.${table.timestampCol}, '')`,
        args: cols.map((c) => row[c] ?? null),
      },
      row: { table: table.name, key: String(row[table.pk]) },
    });
    if (table.name === "confusion_pairs")
      for (const id of await readLosingPairs(localDb))
        outgoing.push({
          statement: { sql: "DELETE FROM confusion_pairs WHERE id = ?", args: [id] },
        });
    outgoing.push(...pushRows.map(upsert));
    again.push(...refusedRows.map(upsert));
    if (refusedRows.length > 0)
      stillRefused[table.name] = refusedRows.map((row) => String(row[table.pk]));
  }

  for (const table of CLOUD_APPEND_TABLES) {
    const cols = getColumns(columns, table.name);
    if (cols.length === 0) continue;
    const colList = cols.join(", ");
    const placeholders = cols.map(() => "?").join(", ");
    const rows = await localDb.getAllAsync<Record<string, any>>(
      `SELECT ${colList} FROM ${table.name} WHERE ${table.timestampCol} > ?`,
      [lastSyncAt],
    );
    const pulledKeys = pulledKeysByTable.get(table.name);
    const pushRows = pulledKeys
      ? rows.filter((row) => !pulledKeys.has(String(row[table.pk])))
      : rows;
    console.log(`[Sync] push ${table.name}: ${pushRows.length} rows`);
    for (const row of pushRows) {
      outgoing.push({
        statement: {
          sql: `INSERT OR IGNORE INTO ${table.name} (${colList}) VALUES (${placeholders})`,
          args: cols.map((c) => row[c] ?? null),
        },
        row: { table: table.name, key: String(row[table.pk]) },
      });
    }
  }

  if (outgoing.length === 0) return { pushed: 0, refused: stillRefused };
  outgoing.push(...again);

  console.log(`[Sync] pushing ${outgoing.length} statements`);

  const refused: RowKeys = {};
  const CHUNK_SIZE = 500;
  const totalChunks = Math.ceil(outgoing.length / CHUNK_SIZE);
  for (let i = 0; i < outgoing.length; i += CHUNK_SIZE) {
    const chunk = outgoing.slice(i, i + CHUNK_SIZE);
    // Append push_version increment to the last chunk so data + version are atomic
    if (i + CHUNK_SIZE >= outgoing.length) {
      chunk.push({ statement: BUMP_PUSH_VERSION });
    }
    await sendBatch(turso, chunk, refused, refusedBefore);
    const chunkNum = Math.floor(i / CHUNK_SIZE) + 1;
    console.log(`[Sync] pushed chunk ${chunkNum}/${totalChunks} (${chunk.length} stmts)`);
    onProgress?.(chunkNum / totalChunks);
  }
  await localDb.runAsync("DELETE FROM sync_meta WHERE key = ?", [LOSING_PAIRS_KEY]);
  return { pushed: outgoing.length - Object.values(refused).flat().length, refused };
}

// ---------------------------------------------------------------------------
// Blob column sync — large columns excluded from regular delta sync.
// Synced once: pushed when remote is missing, pulled when local is missing.
// Configured via `blobCols` on MUTABLE_TABLES entries.
// ---------------------------------------------------------------------------

async function syncBlobColumns(localDb: WrappedUserDb, turso: Client): Promise<number> {
  let synced = 0;
  const PK_CHUNK = 500;

  for (const table of MUTABLE_TABLES) {
    if (!("blobCols" in table)) continue;
    const { cols, filter } = table.blobCols as { cols: readonly string[]; filter?: string };
    const pk = table.pk;
    const where = filter ? `AND ${filter}` : "";

    for (const col of cols) {
      // Push: local has content, check if remote is missing
      const localRows = await localDb.getAllAsync<Record<string, any>>(
        `SELECT ${pk}, ${col} FROM ${table.name} WHERE ${col} IS NOT NULL ${where} AND deleted_at IS NULL`,
      );
      if (localRows.length > 0) {
        const ids = localRows.map((r) => r[pk]);
        const remoteHas = new Set<string>();
        for (let i = 0; i < ids.length; i += PK_CHUNK) {
          const chunk = ids.slice(i, i + PK_CHUNK);
          const result = await turso.execute({
            sql: `SELECT ${pk} FROM ${table.name} WHERE ${pk} IN (${chunk.map(() => "?").join(",")}) AND ${col} IS NOT NULL`,
            args: chunk,
          });
          for (const row of result.rows) {
            remoteHas.add(String(row[pk] ?? row[0]));
          }
        }
        for (const row of localRows) {
          const id = String(row[pk]);
          if (!remoteHas.has(id)) {
            console.log(`[Sync] pushing blob ${table.name}.${col}: ${id}`);
            await turso.execute({
              sql: `UPDATE ${table.name} SET ${col} = ? WHERE ${pk} = ?`,
              args: [row[col], id],
            });
            synced++;
          }
        }
      }

      // Pull: local is missing content, fetch from remote
      const missingLocal = await localDb.getAllAsync<Record<string, any>>(
        `SELECT ${pk} FROM ${table.name} WHERE ${col} IS NULL ${where} AND deleted_at IS NULL`,
      );
      for (const row of missingLocal) {
        const id = row[pk];
        const result = await turso.execute({
          sql: `SELECT ${col} FROM ${table.name} WHERE ${pk} = ? AND ${col} IS NOT NULL`,
          args: [id],
        });
        if (result.rows.length > 0) {
          const val = result.rows[0][col] ?? result.rows[0][0];
          if (val) {
            console.log(`[Sync] pulling blob ${table.name}.${col}: ${id}`);
            await localDb.runAsync(`UPDATE ${table.name} SET ${col} = ? WHERE ${pk} = ?`, [
              val,
              id,
            ]);
            synced++;
          }
        }
      }
    }
  }

  return synced;
}

// ---------------------------------------------------------------------------
// Main sync
// ---------------------------------------------------------------------------

export function isNetworkError(err: unknown): boolean {
  const msg = String(err);
  return /Failed to fetch|NetworkError|ERR_FAILED|net::ERR_|CORS|Load failed|Network request failed/i.test(
    msg,
  );
}

export async function sync(
  localDb: WrappedUserDb,
  turso: Client,
  onProgress?: (progress: number) => void,
  onLabel?: (label: string) => void,
  onPullApplied?: (pulledRows: number) => void | Promise<void>,
): Promise<SyncResult> {
  try {
    onProgress?.(0);
    onLabel?.("Preparing...");
    const t0 = Date.now();

    // writeTogether cannot turn this back on if a transaction of the app's had
    // started by then, so an earlier sync may have left it off.
    await localDb.runAsync("PRAGMA foreign_keys = ON");

    // 1. Ready the server, and agree on the columns both sides have
    const { columns, changed: schemaChanged } = await prepareServer(localDb, turso);
    console.log(`[Sync] schema: ${Date.now() - t0}ms (changed=${schemaChanged})`);
    onProgress?.(0.1);

    // 2. Get independent pull/push cursors
    const lastPulledAt = (await getSyncMeta(localDb, LAST_PULLED_AT_KEY)) ?? EPOCH;
    const lastPushedAt = (await getSyncMeta(localDb, LAST_PUSHED_AT_KEY)) ?? EPOCH;
    console.log(`[Sync] lastPulledAt=${lastPulledAt} lastPushedAt=${lastPushedAt}`);

    // 3. Check remote push_version — skip pull if nothing changed remotely
    let pull: PullOutcome = {
      pulled: 0,
      pulledKeys: new Map(),
      refused: {},
    };
    const remotePushVersion = await turso.execute(
      "SELECT value FROM sync_meta WHERE key = 'push_version'",
    );
    const remoteVersion =
      remotePushVersion.rows.length > 0
        ? String(remotePushVersion.rows[0].value ?? remotePushVersion.rows[0][1])
        : null;
    const localVersion = await getSyncMeta(localDb, LAST_SEEN_PUSH_VERSION_KEY);
    const refusedPushes = await readRefused(localDb, REFUSED_PUSH_KEY);
    const refusedPairs = (refusedPushes.confusion_pairs ?? []).slice(0, MAX_PAIRS_ASKED);
    const skipPull =
      !schemaChanged &&
      refusedPairs.length === 0 &&
      remoteVersion !== null &&
      remoteVersion === localVersion;
    console.log(
      `[Sync] version check: ${Date.now() - t0}ms (remote=${remoteVersion}, local=${localVersion}, skipPull=${skipPull})`,
    );

    if (skipPull) {
      console.log("[Sync] Remote version unchanged, skipping pull");
    } else {
      // 4. Pull — per-table requests with progress 0.1→0.5
      onLabel?.("Downloading...");
      const pullStartedAt = new Date().toISOString();
      const refusedPulls = await readRefused(localDb, REFUSED_PULL_KEY);
      pull = await pullAll(localDb, turso, columns, lastPulledAt, refusedPulls, refusedPairs, (p) =>
        onProgress?.(0.1 + p * 0.4),
      );
      console.log(`[Sync] pull: ${Date.now() - t0}ms (${pull.pulled} rows)`);
      await saveRefused(localDb, REFUSED_PULL_KEY, refusedPulls, pull.refused);
      await setSyncMeta(localDb, LAST_PULLED_AT_KEY, pullStartedAt);
      if (pull.pulled > 0) {
        await onPullApplied?.(pull.pulled);
      }
    }
    onProgress?.(0.5);

    // 5. Push — progress 0.5→1.0 proportional to chunks
    onLabel?.("Uploading...");
    const pushStartedAt = new Date().toISOString();
    const { pushed, refused } = await pushAll(
      localDb,
      turso,
      columns,
      lastPushedAt,
      pull,
      refusedPushes,
      (p) => onProgress?.(0.5 + p * 0.5),
    );
    await saveRefused(localDb, REFUSED_PUSH_KEY, refusedPushes, refused);
    await setSyncMeta(localDb, LAST_PUSHED_AT_KEY, pushStartedAt);
    onProgress?.(1);
    onLabel?.("");
    console.log(`[Sync] push: ${Date.now() - t0}ms (${pushed} stmts)`);

    // 6. Sync blob columns (large content synced once, not on every delta cycle)
    const blobs = await syncBlobColumns(localDb, turso);
    if (blobs > 0) {
      console.log(`[Sync] blobs: ${Date.now() - t0}ms (${blobs} synced)`);
    }
    const pulled = pull.pulled + blobs;

    // 7. push_version was incremented atomically in pushAll's last batch
    if (pushed > 0) {
      const newVersionResult = await turso.execute(
        "SELECT value FROM sync_meta WHERE key = 'push_version'",
      );
      const newVersion = String(newVersionResult.rows[0].value ?? newVersionResult.rows[0][1]);
      await setSyncMeta(localDb, LAST_SEEN_PUSH_VERSION_KEY, newVersion);
    } else if (remoteVersion !== null) {
      // No push, but save remote version locally so next sync can skip pull
      await setSyncMeta(localDb, LAST_SEEN_PUSH_VERSION_KEY, remoteVersion);
    }

    await setSyncMeta(localDb, LAST_SYNC_COMPLETED_AT_KEY, new Date().toISOString());

    console.log(`[Sync] Complete: ${Date.now() - t0}ms total — pulled ${pulled}, pushed ${pushed}`);
    return { ok: true, pulled, pushed };
  } catch (err) {
    const errorMsg = err instanceof Error ? err.message : String(err);
    console.error("[Sync] Error:", errorMsg);
    if (!isNetworkError(err)) {
      captureException(err, { tags: { type: "sync" } });
    }
    return { ok: false, error: errorMsg, pulled: 0, pushed: 0 };
  }
}
