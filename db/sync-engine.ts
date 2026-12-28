import type { Client, InStatement } from "@libsql/client/web";
import type { WrappedUserDb } from "./user-db";
import { MUTABLE_TABLES, CLOUD_APPEND_TABLES } from "./sync-helpers";
import {
  BUMP_PUSH_VERSION,
  EPOCH,
  getSyncMeta,
  LAST_PULLED_AT_KEY,
  LAST_PUSHED_AT_KEY,
  prepareServer,
  setSyncMeta,
  type TableColumns,
} from "./sync-schema";
import { captureException } from "@/lib/sentry";

export interface SyncResult {
  ok: boolean;
  error?: string;
  pulled: number;
  pushed: number;
}

const LAST_SYNC_COMPLETED_AT_KEY = "last_sync_completed_at";
const LAST_SEEN_PUSH_VERSION_KEY = "last_seen_push_version";
/** Past this many refused rows the fault is not in the rows, so the sync fails. */
const MAX_REFUSED_ROWS = 20;

/** What one sync's pull hands to its push. */
interface PullOutcome {
  pulled: number;
  /** False if a row was left out, so the same rows must be asked for again. */
  complete: boolean;
  pulledKeys: Map<string, Set<string>>;
  /** Confusion pairs this device gave up for the server's copy of the same pair. */
  replacedPairs: Set<string>;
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

/** Run `work` as one transaction, without checking parent rows if `anyParent`. */
async function writeTogether(
  db: WrappedUserDb,
  anyParent: boolean,
  work: () => Promise<void>,
): Promise<void> {
  // SQLite ignores this pragma inside a transaction, so it goes around it.
  if (anyParent) await db.runAsync("PRAGMA foreign_keys = OFF");
  try {
    // Outside the inner try: if the app has a transaction open this fails, and
    // a ROLLBACK would then undo the app's work.
    await db.runAsync("BEGIN");
    try {
      await work();
      await db.runAsync("COMMIT");
    } catch (err) {
      await db.runAsync("ROLLBACK").catch(() => {});
      throw err;
    }
  } finally {
    if (anyParent) await db.runAsync("PRAGMA foreign_keys = ON");
  }
}

/** The columns of idx_confusion_pairs_unique. */
const PAIR_KEY = [
  "entry_id_a",
  "kanji_literal_a",
  "entry_id_b",
  "kanji_literal_b",
  "confusion_type",
] as const;

/**
 * Two devices can each record the same pair under an id of their own, and only
 * one of them fits here. Keep the server's id, which other devices already hold,
 * and the best of both rows. Returns the id given up, or null if there was none.
 */
async function adoptServerPair(
  db: WrappedUserDb,
  remote: Record<string, any>,
  cols: string[],
): Promise<{ replaced: string; changed: boolean } | null> {
  // The index does not hold a word pair, whose literals are NULL, to be unique.
  if (remote.kanji_literal_a == null || remote.kanji_literal_b == null) return null;
  const local = await db.getFirstAsync<Record<string, any>>(
    `SELECT * FROM confusion_pairs WHERE id <> ? AND ${PAIR_KEY.map((c) => `${c} = ?`).join(" AND ")}`,
    [remote.id, ...PAIR_KEY.map((c) => remote[c])],
  );
  if (!local) return null;

  const newer = String(local.updated_at) > String(remote.updated_at) ? local : remote;
  const merged: Record<string, any> = {
    ...remote,
    // The larger, not the sum: a sync that is repeated must not count twice.
    confusion_count: Math.max(local.confusion_count, remote.confusion_count),
    last_confused_at:
      local.last_confused_at > remote.last_confused_at
        ? local.last_confused_at
        : remote.last_confused_at,
    created_at: local.created_at < remote.created_at ? local.created_at : remote.created_at,
    deleted_at: newer.deleted_at,
  };
  const changed = cols.some((c) => merged[c] !== remote[c]);
  if (changed)
    merged.updated_at = new Date(
      Math.max(Date.now(), (Date.parse(newer.updated_at) || 0) + 1),
    ).toISOString();
  await db.runAsync(
    `UPDATE confusion_pairs SET ${cols.map((c) => `${c} = ?`).join(", ")} WHERE id = ?`,
    [...cols.map((c) => merged[c]), local.id],
  );
  return { replaced: String(local.id), changed };
}

// ---------------------------------------------------------------------------
// Pull: remote → local (batched SELECTs)
// ---------------------------------------------------------------------------

async function pullAll(
  localDb: WrappedUserDb,
  turso: Client,
  columns: TableColumns,
  lastSyncAt: string,
  onProgress?: (progress: number) => void,
): Promise<PullOutcome> {
  const outcome: PullOutcome = {
    pulled: 0,
    complete: true,
    pulledKeys: new Map(),
    replacedPairs: new Set(),
  };
  const { pulledKeys: pulledKeysByTable, replacedPairs } = outcome;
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

  // writeTogether can only turn this back on if no transaction of the app's had
  // started by then; if one had, this does.
  await localDb.runAsync("PRAGMA foreign_keys = ON");
  for (let ti = 0; ti < tableMeta.length; ti++) {
    const meta = tableMeta[ti];
    const colList = meta.cols.join(", ");
    const placeholders = meta.cols.map(() => "?").join(", ");

    const result = await turso.execute({
      sql: `SELECT ${colList} FROM ${meta.name} WHERE ${meta.timestampCol} > ?`,
      args: [lastSyncAt],
    });
    const { rows } = result;
    onProgress?.((ti + 1) / tableMeta.length);

    if (rows.length === 0) continue;
    console.log(`[Sync] pull ${meta.name}: ${rows.length} rows`);

    const unknownList = await hasUnknownList(localDb, meta.name, rows);
    await writeTogether(localDb, unknownList, async () => {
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

        for (const row of rows) {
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
          try {
            const adopted =
              meta.name === "confusion_pairs"
                ? await adoptServerPair(
                    localDb,
                    Object.fromEntries(meta.cols.map((c, i) => [c, values[i]])),
                    meta.cols,
                  )
                : null;
            if (adopted) {
              replacedPairs.add(adopted.replaced);
              replacedPairs.delete(pkVal);
              outcome.pulled++;
              if (adopted.changed) continue; // merged, so it has to be pushed
            } else {
              await localDb.runAsync(
                `INSERT INTO ${meta.name} (${colList}) VALUES (${placeholders}) ON CONFLICT(${meta.pk}) DO UPDATE SET ${updateSet}`,
                values,
              );
              outcome.pulled++;
            }
          } catch (err) {
            if (!isConstraintError(err)) throw err;
            outcome.complete = false;
            reportSkippedRows("pull", String(err));
            continue;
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
    });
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
 * Send one batch, leaving out any row the server refuses, so that a bad row
 * cannot hold back the rest. Returns how many were left out.
 *
 * `migrate` is `batch` with foreign keys off. The hosted server enforces them,
 * and it never has the parent of a card in a built-in list, which stays local.
 */
async function sendBatch(turso: Client, batch: InStatement[]): Promise<number> {
  const rows = [...batch];
  for (let refused = 0; ; refused++) {
    try {
      await turso.migrate(rows);
      return refused;
    } catch (err) {
      const index = refusedStatement(err);
      if (index === null || refused >= MAX_REFUSED_ROWS) throw err;
      reportSkippedRows("push", String(err));
      rows.splice(index, 1);
    }
  }
}

async function pushAll(
  localDb: WrappedUserDb,
  turso: Client,
  columns: TableColumns,
  lastSyncAt: string,
  { pulledKeys: pulledKeysByTable, replacedPairs }: PullOutcome,
  onProgress?: (progress: number) => void,
): Promise<{ pushed: number; complete: boolean }> {
  const allStmts: InStatement[] = [...replacedPairs].map((id) => ({
    sql: "DELETE FROM confusion_pairs WHERE id = ?",
    args: [id],
  }));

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
    const pulledKeys = pulledKeysByTable.get(table.name);
    const pushRows = pulledKeys
      ? rows.filter((row) => !pulledKeys.has(String(row[table.pk])))
      : rows;
    console.log(`[Sync] push ${table.name}: ${pushRows.length} rows`);
    // Use ON CONFLICT DO UPDATE instead of INSERT OR REPLACE to avoid
    // DELETE+INSERT cycle which triggers FK cascade violations.
    const updateCols = cols.filter((c) => c !== table.pk);
    const updateSet = updateCols.map((c) => `${c}=excluded.${c}`).join(", ");
    for (const row of pushRows) {
      allStmts.push({
        sql: `INSERT INTO ${table.name} (${colList}) VALUES (${placeholders}) ON CONFLICT(${table.pk}) DO UPDATE SET ${updateSet}`,
        args: cols.map((c) => row[c] ?? null),
      });
    }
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
      allStmts.push({
        sql: `INSERT OR IGNORE INTO ${table.name} (${colList}) VALUES (${placeholders})`,
        args: cols.map((c) => row[c] ?? null),
      });
    }
  }

  if (allStmts.length === 0) return { pushed: 0, complete: true };

  console.log(`[Sync] pushing ${allStmts.length} statements`);

  let refused = 0;
  const CHUNK_SIZE = 500;
  const totalChunks = Math.ceil(allStmts.length / CHUNK_SIZE);
  for (let i = 0; i < allStmts.length; i += CHUNK_SIZE) {
    const chunk = allStmts.slice(i, i + CHUNK_SIZE);
    // Append push_version increment to the last chunk so data + version are atomic
    if (i + CHUNK_SIZE >= allStmts.length) {
      chunk.push(BUMP_PUSH_VERSION);
    }
    refused += await sendBatch(turso, chunk);
    const chunkNum = Math.floor(i / CHUNK_SIZE) + 1;
    console.log(`[Sync] pushed chunk ${chunkNum}/${totalChunks} (${chunk.length} stmts)`);
    onProgress?.(chunkNum / totalChunks);
  }
  return { pushed: allStmts.length - refused, complete: refused === 0 };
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
      complete: true,
      pulledKeys: new Map(),
      replacedPairs: new Set(),
    };
    const remotePushVersion = await turso.execute(
      "SELECT value FROM sync_meta WHERE key = 'push_version'",
    );
    const remoteVersion =
      remotePushVersion.rows.length > 0
        ? String(remotePushVersion.rows[0].value ?? remotePushVersion.rows[0][1])
        : null;
    const localVersion = await getSyncMeta(localDb, LAST_SEEN_PUSH_VERSION_KEY);
    const skipPull = !schemaChanged && remoteVersion !== null && remoteVersion === localVersion;
    console.log(
      `[Sync] version check: ${Date.now() - t0}ms (remote=${remoteVersion}, local=${localVersion}, skipPull=${skipPull})`,
    );

    if (skipPull) {
      console.log("[Sync] Remote version unchanged, skipping pull");
    } else {
      // 4. Pull — per-table requests with progress 0.1→0.5
      onLabel?.("Downloading...");
      const pullStartedAt = new Date().toISOString();
      pull = await pullAll(localDb, turso, columns, lastPulledAt, (p) =>
        onProgress?.(0.1 + p * 0.4),
      );
      console.log(`[Sync] pull: ${Date.now() - t0}ms (${pull.pulled} rows)`);
      if (pull.complete) await setSyncMeta(localDb, LAST_PULLED_AT_KEY, pullStartedAt);
      if (pull.pulled > 0) {
        await onPullApplied?.(pull.pulled);
      }
    }
    onProgress?.(0.5);

    // 5. Push — progress 0.5→1.0 proportional to chunks
    onLabel?.("Uploading...");
    const pushStartedAt = new Date().toISOString();
    const { pushed, complete: pushedAll } = await pushAll(
      localDb,
      turso,
      columns,
      lastPushedAt,
      pull,
      (p) => onProgress?.(0.5 + p * 0.5),
    );
    if (pushedAll) await setSyncMeta(localDb, LAST_PUSHED_AT_KEY, pushStartedAt);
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
    // An unfinished pull keeps the old version, so the next sync pulls again.
    if (!pull.complete) {
      console.warn("[Sync] Pull left rows out; the next sync asks for them again");
    } else if (pushed > 0) {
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
