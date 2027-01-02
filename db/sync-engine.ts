import type { Client, InStatement } from "@libsql/client/web";
import type { WrappedUserDb } from "./user-db";
import { MUTABLE_TABLES, CLOUD_APPEND_TABLES, SESSIONS_MADE_HERE_KEY } from "./sync-helpers";
import { mergeWordsAddedTwice } from "./added-twice";
import {
  dropRowsOfOthers,
  mergeBuiltInLists,
  noteSentLists,
  readContents,
  takeListsOfCloud,
  versionOf,
} from "./built-in-lists";
import {
  type KnownNote,
  isWholeDue,
  noteChanged,
  noteKnown,
  noteWhole,
  readChanged,
} from "./changed-rows";
import { booksSince, HAS_NEW_SIZE, noteSentSizes, settleLetterSizes } from "./letter-sizes";
import { IS_CLEARED, settleClearedHistory } from "./cleared-history";
import { requireOwner } from "./data-owner";
import { serverRefusalMessage } from "./db-errors";
import { isRecent, LastFound } from "./last-found";
import { generateId } from "./helpers";
import { beginAnew, countPush, isLostCloud, meetCloud, notePushes } from "./lost-cloud";
import { moveCardsInCloud } from "./moved-cards";
import { leaveReceipt, type Sent } from "./receipts";
import { compare, compareRows, type Difference, type KeysByTable } from "./sync-compare";
import {
  COMPARED_AT_KEY,
  COMPARED_VERSION_KEY,
  EPOCH,
  getSyncMeta,
  LAST_PULLED_AT_KEY,
  LAST_PUSHED_AT_KEY,
  LAST_SEEN_PUSH_VERSION_KEY,
  LISTS_VERSION_KEY,
  MOVED_VERSION,
  PAGE_SIZE,
  placeholdersFor,
  setSyncMeta,
  shifted,
  STORED_KEY,
  writeForSure,
} from "./sync-local";
import { BUMP_IF_CHANGED, MARK_CHANGES, prepareServer, type TableColumns } from "./sync-schema";
import { captureException } from "@/lib/sentry";
import { inTurn } from "@/lib/study-place";

export interface SyncResult {
  ok: boolean;
  error?: string;
  pulled: number;
  pushed: number;
}

export interface SyncOptions {
  /** The signed-in account. This device's data must be recorded as belonging to it. */
  userId: string;
  /** Nobody is waiting: changes from other devices may wait up to COMPARE_INTERVAL_MS. */
  background?: boolean;
  /** Compare though nothing says that it is due: what is not sent now is deleted next. */
  beforeClearing?: boolean;
  onProgress?: (progress: number) => void;
  onLabel?: (label: string) => void;
  /** At once, as the sync can still break off, and the next one has no cards to pull then. */
  onCardsPulled?: () => void | Promise<void>;
  onPullApplied?: (pulledRows: number) => void | Promise<void>;
  /** All that the cloud has is here now but the texts of books, whatever becomes of the rest of the sync. */
  onAllPulled?: () => Promise<void>;
}

type Row = Record<string, any>;
type Direction = "pull" | "push";
interface SyncTable {
  name: string;
  pk: string;
  timestampCol: string;
  pushFilter?: string;
  excludeCols?: readonly string[];
}

const LAST_SYNC_COMPLETED_AT_KEY = "last_sync_completed_at";
const LOSING_PAIRS_KEY = "losing_pairs";
export const REFUSED_KEY = "refused_rows";
/** Past this many newly refused rows the fault is not in the rows, and the user is told. */
const MAX_REFUSED_ROWS = 20;
const PUSH_SIZE = 500;
/** Rows stored in one transaction. What the app saves meanwhile waits for it to end. */
const WRITE_SIZE = 200;
/** How long before it is written a row may be dated, as when many are written at once. */
const LATE_WRITE_MS = 5 * 60_000;
/** SQLite allows an expression a depth of 1000, and each pair adds to it. */
const PAIRS_ASKED = 200;

const isConstraintError = (err: unknown) => /constraint/i.test(String(err));

const reported = new Set<string>();
/** Say once per launch that a table's row was left out. */
function reportRefused(direction: Direction, table: string): void {
  const message = `Sync ${direction} left out a row of ${table} that the database refused`;
  console.warn(`[Sync] ${message}`);
  if (reported.has(message)) return;
  reported.add(message);
  captureException(new Error(message), { tags: { type: "sync" } });
}

// ---------------------------------------------------------------------------
// The same confused pair under two ids
// ---------------------------------------------------------------------------

/** The columns of idx_confusion_pairs_unique. */
const PAIR_KEY = [
  "entry_id_a",
  "kanji_literal_a",
  "entry_id_b",
  "kanji_literal_b",
  "confusion_type",
] as const;
const samePair = PAIR_KEY.map((c) => `${c} = ?`).join(" AND ");
const pairKeyOf = (row: Row) => PAIR_KEY.map((c) => row[c]);

/** Server ids of confusion pairs to delete with the next push of the ids that won. */
async function readLosingPairs(db: WrappedUserDb): Promise<string[]> {
  return JSON.parse((await getSyncMeta(db, LOSING_PAIRS_KEY)) ?? "[]") as string[];
}

/** This device's row for the same pair as `remote`, under another id. */
async function findSamePair(db: WrappedUserDb, remote: Row): Promise<Row | null> {
  // The index does not hold a word pair, whose literals are NULL, to be unique.
  if (remote.kanji_literal_a == null || remote.kanji_literal_b == null) return null;
  return db.getFirstAsync<Row>(`SELECT * FROM confusion_pairs WHERE id <> ? AND ${samePair}`, [
    remote.id,
    ...pairKeyOf(remote),
  ]);
}

/**
 * Which ids the server holds, of those pulled and this device's own for the same
 * pairs. Only the server can tell a push that failed from one whose reply was lost.
 */
async function pairIdsOnServer(
  db: WrappedUserDb,
  turso: Client,
  pulled: Row[],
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
  local: Row,
  remote: Row,
  cols: string[],
  onServer: Set<string>,
): Promise<void> {
  const [localId, remoteId] = [String(local.id), String(remote.id)];
  const bothSent = onServer.has(localId);
  const id = bothSent && localId < remoteId ? localId : remoteId;
  const newer = String(local.updated_at) > String(remote.updated_at) ? local : remote;
  const merged: Row = {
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
  const isSettled = cols.every((c) => c === "updated_at" || merged[c] === (local[c] ?? null));
  // Until the server takes it, each compare settles it again, which is no change by the user.
  if (isSettled && local.updated_at > remote.updated_at) merged.updated_at = local.updated_at;
  else if (bothSent || cols.some((c) => merged[c] !== (remote[c] ?? null)))
    // Now, so that the push takes it.
    merged.updated_at = new Date(
      Math.max(Date.now(), (Date.parse(newer.updated_at) || 0) + 1),
    ).toISOString();
  await db.runAsync(
    `UPDATE confusion_pairs SET ${cols.map((c) => `${c} = ?`).join(", ")} WHERE id = ?`,
    [...cols.map((c) => merged[c] ?? null), localId],
  );
  if (bothSent) {
    const losers = [...(await readLosingPairs(db)), id === localId ? remoteId : localId];
    await setSyncMeta(db, LOSING_PAIRS_KEY, JSON.stringify(losers));
  }
}

// ---------------------------------------------------------------------------
// One sync
// ---------------------------------------------------------------------------

/** What one sync works with, and what it has done so far. */
interface Run {
  db: WrappedUserDb;
  turso: Client;
  /** The columns both sides have. */
  columns: TableColumns;
  pulled: number;
  /** The versions of rows that this device or the server refused, now and earlier. */
  refused: Set<string>;
  refusedBefore: Set<string>;
  /** The version of each row the server is known to have, so as not to send it again. */
  known: Map<string, string>;
  /** The date until which the practice history is cleared. */
  clearedUntil: string;
  /** Where the cloud counts what this device sends. */
  mark: string;
}

const lateBy = (at: string) => (at > EPOCH ? shifted(at, -LATE_WRITE_MS) : at);

/** Kept between syncs for rows of late, which the next push looks at again. */
const knownRows = new WeakMap<WrappedUserDb, Map<string, string>>();

const nameOf = (table: SyncTable, key: string) => `${table.name} ${key}`;
const refusalOf = (direction: Direction, table: SyncTable, key: string, at: string) =>
  `${direction} ${nameOf(table, key)} ${at}`;

function refuse(run: Run, direction: Direction, table: SyncTable, key: string, at: string): void {
  run.refused.add(refusalOf(direction, table, key, at));
  reportRefused(direction, table.name);
}

const newlyRefused = ({ refused, refusedBefore }: Run) =>
  [...refused].filter((row) => !refusedBefore.has(row)).length;

/** Remember what was refused. `all` if every row refused before was tried again. */
async function saveRefused({ db, refused, refusedBefore }: Run, all: boolean): Promise<void> {
  const next = JSON.stringify([...(all ? refused : new Set([...refusedBefore, ...refused]))]);
  if (next !== JSON.stringify([...refusedBefore])) await setSyncMeta(db, REFUSED_KEY, next);
}

const columnsOf = (run: Run, table: SyncTable) =>
  (run.columns.get(table.name) ?? []).filter((c) => !table.excludeCols?.includes(c));

const valuesOf = (row: Row, cols: string[]) => cols.map((c) => row[c] ?? null);

/**
 * The version that is here of each of these rows, which were just written. Looking is the only
 * way to know: OR IGNORE skips a row it cannot take as quietly as one that is newer here.
 */
async function versionsHeld(
  db: WrappedUserDb,
  { name, pk, timestampCol }: SyncTable,
  rows: Row[],
): Promise<Map<string, string>> {
  const held = new Map<string, string>();
  for (let i = 0; i < rows.length; i += PUSH_SIZE) {
    const keys = rows.slice(i, i + PUSH_SIZE).map((row) => String(row[pk]));
    const found = await db.getAllAsync<Row>(
      `SELECT ${pk} AS pk, ${timestampCol} AS at FROM ${name} WHERE ${pk} IN (${placeholdersFor(keys)})`,
      keys,
    );
    for (const row of found) held.set(String(row.pk), String(row.at));
  }
  return held;
}

/**
 * Whether any row is in a list this device does not have. The built-in lists never
 * sync, and are made when a page first needs them, but cards in them do sync.
 */
async function hasUnknownList(db: WrappedUserDb, rows: Row[]): Promise<boolean> {
  const wanted = [...new Set(rows.map((row) => row.list_id).filter((id) => id != null))];
  const { n } = (await db.getFirstAsync<{ n: number }>(
    `SELECT COUNT(*) AS n FROM lists WHERE id IN (${placeholdersFor(wanted)})`,
    wanted,
  ))!;
  return n < wanted.length;
}

/**
 * A card that was only moved elsewhere keeps what a repair did to it here, which goes undated
 * and so is never sent.
 */
const takenOver = (table: string, col: string) => {
  if (table === "books" && col === "font_size")
    return `CASE WHEN ${HAS_NEW_SIZE} THEN books.font_size ELSE excluded.font_size END`;
  return table === "srs_cards" && !["list_id", "updated_at"].includes(col)
    ? `CASE WHEN excluded.updated_at = ${MOVED_VERSION} THEN ${table}.${col} ELSE excluded.${col} END`
    : `excluded.${col}`;
};

/** Write the server's rows here, where they are newer. */
async function applyRows(run: Run, table: SyncTable, rows: Row[]): Promise<void> {
  if (rows.length === 0) return;
  const { db } = run;
  const { name, pk, timestampCol: at } = table;
  const cols = columnsOf(run, table);
  const mutable = cols.includes(at);
  // A row that the push leaves out, such as a card that lost its list when the
  // built-in lists were made anew, gives way to the server's of the same date.
  const update = `ON CONFLICT(${pk}) DO UPDATE SET ${cols
    .filter((c) => c !== pk)
    .map((c) => `${c} = ${takenOver(name, c)}`)
    .join(", ")} WHERE excluded.${at} > ${name}.${at}
      OR (excluded.${at} = ${name}.${at} AND NOT COALESCE(${table.pushFilter ?? "1"}, 0))`;
  const insert = `INSERT OR IGNORE INTO ${name} (${cols.join(", ")}) VALUES (${placeholdersFor(cols)}) ${mutable ? update : ""}`;
  const pairs = name === "confusion_pairs";
  const onServer = pairs ? await pairIdsOnServer(db, run.turso, rows) : new Set<string>();

  const write = async (tx: WrappedUserDb, part: Row[]) => {
    // There may have been no room for it before, and later these would go too.
    if (name === "built_in_lists") await dropRowsOfOthers(tx);
    const written: Row[] = [];
    const twoIds: Row[] = [];
    for (const row of part) {
      const key = String(row[pk]);
      if (pairs && (await findSamePair(tx, row))) {
        twoIds.push(row);
        continue;
      }
      written.push(row);
      if (mutable) run.known.set(nameOf(table, key), String(row[at]));
      try {
        run.pulled += (await tx.runAsync(insert, valuesOf(row, cols))).changes;
        // OR IGNORE skips a new row that breaks a rule, but not an update that does.
      } catch (err) {
        if (!isConstraintError(err)) throw err;
      }
    }
    const held = await versionsHeld(tx, table, written);
    for (const row of written) {
      const key = String(row[pk]);
      const here = held.get(key);
      if (here === undefined || (mutable && here < String(row[at])))
        refuse(run, "pull", table, key, String(row[at] ?? ""));
      // Of a session the row itself has no date, which is put together from two columns.
      else if (!mutable) run.known.set(nameOf(table, key), here);
    }
    if (name === "built_in_lists") await takeListsOfCloud(tx);
    // Settling moves a row on, so the server's own copy of it has to go first.
    for (const row of twoIds) {
      const local = await findSamePair(tx, row);
      if (!local) continue;
      await settlePair(tx, local, row, cols, onServer);
      run.known.set(nameOf(table, String(row.id)), String(row[at]));
      run.pulled++;
    }
  };
  const size = pairs ? rows.length : WRITE_SIZE;
  for (let i = 0; i < rows.length; i += size) {
    const part = rows.slice(i, i + size);
    // Looked up in the same turn, as the app can remove a list between two.
    const store = () =>
      db.alone(async (own) => {
        const anyParent = await hasUnknownList(own, part);
        await writeForSure(own, (tx) => write(tx, part), { anyParent });
      });
    await (name === "built_in_lists" ? inTurn(store) : store());
  }
}

/** Ask for rows by key. The server limits the size of an answer, so ask for less if told to. */
async function fetchRows(run: Run, table: SyncTable, keys: string[]): Promise<Row[]> {
  const isSession = table.name === "practice_sessions";
  const notCleared = isSession ? ` AND NOT (${IS_CLEARED})` : "";
  try {
    const { rows } = await run.turso.execute({
      sql: `SELECT ${columnsOf(run, table).join(", ")} FROM ${table.name} WHERE ${table.pk} IN (${placeholdersFor(keys)})${notCleared}`,
      args: isSession ? [...keys, run.clearedUntil] : keys,
    });
    return rows;
  } catch (err) {
    if (keys.length === 1 || !/TOO_LARGE/.test(String(err))) throw err;
    const half = keys.length >> 1;
    return [
      ...(await fetchRows(run, table, keys.slice(0, half))),
      ...(await fetchRows(run, table, keys.slice(half))),
    ];
  }
}

/** Take rows by key, a page at a time, and return the version the server has of each. */
async function pullRows(
  run: Run,
  table: SyncTable,
  keys: string[],
  onPage?: (rows: number) => void,
): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  if (columnsOf(run, table).length === 0) return found;
  for (let i = 0; i < keys.length; i += PAGE_SIZE) {
    const page = keys.slice(i, i + PAGE_SIZE);
    const rows = await fetchRows(run, table, page);
    for (const row of rows) found.set(String(row[table.pk]), String(row[table.timestampCol]));
    await applyRows(run, table, rows);
    onPage?.(page.length);
  }
  return found;
}

interface SentRow {
  table: SyncTable;
  /** Whether it can change, so that the server may have it in a newer version. */
  mutable: boolean;
  key: string;
  at: string;
}

interface Outgoing {
  statement: InStatement;
  /** Absent for a statement that carries no row. */
  row?: SentRow;
}

/**
 * The rows changed since `since`, and those with one of `keys`. The server skips
 * what it cannot take, or has in a newer version, and its count of rows shows it.
 */
async function rowsToPush(
  run: Run,
  table: SyncTable,
  since: string,
  keys: string[],
): Promise<Outgoing[]> {
  const { name, pk, timestampCol: at, pushFilter = "1" } = table;
  const cols = columnsOf(run, table);
  if (cols.length === 0) return [];
  const mutable = cols.includes(at);
  const select = `SELECT ${pk} AS _pk, ${at} AS _at, ${cols.join(", ")} FROM ${name}`;
  const rows = await run.db.getAllAsync<Row>(`${select} WHERE ${at} >= ? AND ${pushFilter}`, [
    since,
  ]);
  for (let i = 0; i < keys.length; i += PUSH_SIZE) {
    const chunk = keys.slice(i, i + PUSH_SIZE);
    rows.push(
      ...(await run.db.getAllAsync<Row>(
        `${select} WHERE ${pk} IN (${placeholdersFor(chunk)}) AND ${at} < ?`,
        [...chunk, since],
      )),
    );
  }
  const updates = cols.filter((c) => c !== pk).map((c) => `${c} = excluded.${c}`);
  const update = `ON CONFLICT(${pk}) DO UPDATE SET ${updates.join(", ")} WHERE excluded.${at} > COALESCE(${name}.${at}, '')`;
  const sql = `INSERT OR IGNORE INTO ${name} (${cols.join(", ")}) VALUES (${placeholdersFor(cols)}) ${mutable ? update : ""}`;
  const asked = new Set(keys);
  const isKnown = ({ _pk, _at }: Row) => run.known.get(nameOf(table, String(_pk))) === String(_at);
  return rows
    .filter((row) => asked.has(String(row._pk)) || !isKnown(row))
    .map((row) => ({
      statement: { sql, args: valuesOf(row, cols) },
      row: { table, mutable, key: String(row._pk), at: String(row._at) },
    }));
}

/**
 * The words of those of these lists that the server refused before. It may have taken the words,
 * which no device looks at without their list, so they are news along with it.
 */
async function wordsOfRefusedLists(run: Run, lists: string[]): Promise<string[]> {
  const refused = [...run.refusedBefore];
  const late = lists.filter((id) => refused.some((row) => row.startsWith(`push lists ${id} `)));
  if (late.length === 0) return [];
  const words = await run.db.getAllAsync<{ id: string }>(
    `SELECT id FROM list_entries WHERE list_id IN (${placeholdersFor(late)})`,
    late,
  );
  return words.map(({ id }) => id);
}

/** The place in the batch of a row the server refused, or null for any other failure. */
function refusedStatement(err: unknown): number | null {
  const { statementIndex } = err as { statementIndex?: unknown };
  return typeof statementIndex === "number" && isConstraintError(err) ? statementIndex : null;
}

/**
 * Send `outgoing`, and return the rows the server did not take with the version it
 * has now. `migrate` is `batch` with foreign keys off: the hosted server enforces
 * them, and it never has the parent of a card in a built-in list.
 */
async function send(
  run: Run,
  outgoing: Outgoing[],
  onProgress: (progress: number) => void,
  onTaken: (rows: SentRow[]) => Promise<void>,
  /** Those of which the next sync has to know whether they arrived. */
  toKnow: (rows: SentRow[]) => Sent[],
): Promise<{
  left: SentRow[];
  version: number;
  raised: number;
  pushed: number;
  pushes: number | null;
  note: KnownNote | null;
}> {
  const left: SentRow[] = [];
  let version = NaN;
  /** Null if the cloud does not have the mark, which it may have refused. */
  let pushes: number | null = null;
  let raised = 0;
  let pushed = 0;
  /** Of the note of the last batch that raised the version. */
  let note: KnownNote | null = null;
  for (let i = 0; i < outgoing.length; i += PUSH_SIZE) {
    const chunk = outgoing.slice(i, i + PUSH_SIZE);
    // Each batch tells of itself, as the next may never arrive, or this one late. Unless it
    // changes nothing: each new version has every other device compare.
    const own = generateId();
    const pushedBefore = pushed;
    for (let sent = false; !sent; ) {
      const matters = toKnow(chunk.flatMap(({ row }) => row ?? [])).filter(
        ({ chosenAt, says }) => run.mark && (chosenAt ?? says) !== undefined,
      );
      const receipt = matters.length > 0 ? [leaveReceipt(run.mark, matters)] : [];
      const before = [...receipt, MARK_CHANGES];
      const rows: KeysByTable = new Map();
      for (const { row } of chunk) {
        if (!row) continue;
        if (!rows.has(row.table.name)) rows.set(row.table.name, []);
        rows.get(row.table.name)!.push(row.key);
      }
      const words = await wordsOfRefusedLists(run, rows.get("lists") ?? []);
      if (words.length > 0)
        rows.set("list_entries", [...(rows.get("list_entries") ?? []), ...words]);
      const raise = [BUMP_IF_CHANGED, countPush(run.mark), ...noteChanged(own, rows)];
      const after = [...raise, readPushes(run.mark)];
      try {
        const statements = [...before, ...chunk.map((o) => o.statement), ...after];
        const results = await run.turso.migrate(statements);
        const isTaken = (_: unknown, j: number) => results[before.length + j].rowsAffected > 0;
        await onTaken(chunk.filter(isTaken).flatMap(({ row }) => row ?? []));
        chunk.forEach(({ row }, j) => {
          const taken = isTaken(row, j);
          if (taken) pushed++;
          if (row && (taken || !row.mutable)) run.known.set(nameOf(row.table, row.key), row.at);
          else if (row) left.push(row);
        });
        const [now] = results[results.length - 1].rows;
        version = Number(now.version ?? 0);
        if (pushed > pushedBefore) {
          raised++;
          note = { version, tag: own };
        }
        pushes = now.pushes == null ? null : Number(now.pushes);
        sent = true;
      } catch (err) {
        // A new row that breaks a rule is skipped, but an update that does fails
        // the batch. Leave it out, so that it cannot hold back the rest.
        const index = (refusedStatement(err) ?? NaN) - before.length;
        const row = chunk[index]?.row;
        if (!row) throw err;
        refuse(run, "push", row.table, row.key, row.at);
        chunk.splice(index, 1);
        if (newlyRefused(run) > MAX_REFUSED_ROWS) {
          // So that the next sync gets past these.
          await saveRefused(run, false);
          throw err;
        }
      }
    }
    onProgress?.(Math.min(1, (i + PUSH_SIZE) / outgoing.length));
  }
  return { left, version, raised, pushed, pushes, note };
}

/** Rows the server did not take: it has that version, or a newer one, or refused them. */
async function takeInstead(run: Run, table: SyncTable, sent: SentRow[]): Promise<void> {
  const keys = sent.map((row) => row.key);
  const theirs = await pullRows(run, table, keys);
  const refused = sent.filter(({ key, at }) => !((theirs.get(key) ?? "") >= at));
  const settled = new Set<string>();
  if (table.name === "confusion_pairs")
    // Servers set up before March 2026 hold a pair to one id, as devices do.
    for (let i = 0; i < refused.length; i += PAIRS_ASKED) {
      const ids = refused.slice(i, i + PAIRS_ASKED).map((row) => row.key);
      const ours = `SELECT * FROM confusion_pairs WHERE id IN (${placeholdersFor(ids)})`;
      const pairs = await run.db.getAllAsync<Row>(ours, ids);
      if (pairs.length === 0) continue;
      const { rows } = await run.turso.execute({
        sql: `SELECT ${columnsOf(run, table).join(", ")} FROM confusion_pairs WHERE ${pairs.map(() => `(${samePair})`).join(" OR ")}`,
        args: pairs.flatMap(pairKeyOf),
      });
      await applyRows(run, table, rows);
      // One that is settled has taken the server's id.
      const kept = new Set((await run.db.getAllAsync<Row>(ours, ids)).map((row) => row.id));
      for (const { id } of pairs) if (!kept.has(id)) settled.add(id);
    }
  for (const { key, at } of refused) if (!settled.has(key)) refuse(run, "push", table, key, at);
}

// ---------------------------------------------------------------------------
// Blob column sync — large columns excluded from regular delta sync.
// Synced once: pushed when remote is missing, pulled when local is missing.
// Configured via `blobCols` on MUTABLE_TABLES entries.
// ---------------------------------------------------------------------------

/** The large columns, with what says which rows take part. */
const LARGE_COLUMNS = MUTABLE_TABLES.flatMap((table) => {
  if (!("blobCols" in table)) return [];
  const { cols, filter } = table.blobCols as { cols: readonly string[]; filter?: string };
  const where = `${filter ? `AND ${filter}` : ""} AND deleted_at IS NULL`;
  return cols.map((col) => ({ name: table.name, pk: table.pk, col, where }));
});

/** Characters asked for at once: 1.5 MB of Japanese, which is well within a request's limit. */
const TEXT_PIECE = 500_000;

/**
 * A text of the server's, or null if it has none, or if an older build replaced it meanwhile.
 * One with a NUL comes whole, as SQLite counts no further than that.
 */
export async function fetchText(
  turso: Client,
  { name, pk, col }: { name: string; pk: string; col: string },
  id: string,
): Promise<string | null> {
  const hasNul = `instr(${col}, char(0))`;
  let text = "";
  let size: number | undefined;
  for (let from = 1; from <= (size ?? 1); from += TEXT_PIECE) {
    const { rows } = await turso.execute({
      sql: `SELECT iif(${hasNul}, ${col}, substr(${col}, ?, ${TEXT_PIECE})) AS piece, iif(${hasNul}, 1, length(${col})) AS size FROM ${name} WHERE ${pk} = ? AND ${col} IS NOT NULL`,
      args: [from, id],
    });
    if (rows.length === 0 || Number(rows[0].size) !== (size ?? Number(rows[0].size))) return null;
    size = Number(rows[0].size);
    text += rows[0].piece;
  }
  return text;
}

/** How to ask the server for the text of a book by its id. */
export const bookTextsOf = (turso: Client) => (id: string) =>
  fetchText(turso, { name: "books", pk: "id", col: "raw_content" }, id);

/** Fetch what is missing here. Returns how many there were. */
async function pullLargeColumns(
  localDb: WrappedUserDb,
  turso: Client,
  onProgress?: (progress: number) => void,
): Promise<number> {
  let pulled = 0;
  for (const column of LARGE_COLUMNS) {
    const { name, pk, col, where } = column;
    const missingLocal = await localDb.getAllAsync<Record<string, any>>(
      `SELECT ${pk} FROM ${name} WHERE ${col} IS NULL ${where}`,
    );
    for (const [i, row] of missingLocal.entries()) {
      onProgress?.(i / missingLocal.length);
      const id = row[pk];
      const val = await fetchText(turso, column, id);
      if (!val) continue;
      console.log(`[Sync] pulling blob ${name}.${col}: ${id}`);
      // The app may have stored one of its own since. `db/web-lock.ts` knows this by its text.
      const { changes } = await localDb.runAsync(
        `UPDATE ${name} SET ${col} = ? WHERE ${col} IS NULL AND ${pk} = ?`,
        [val, id],
      );
      pulled += changes;
    }
  }
  return pulled;
}

/**
 * How long a deleted book keeps its text. Until then a device that has not heard of the deletion
 * can bring it back by an edit, and may not have the text itself.
 */
const TEXT_KEPT_DAYS = 30;

/**
 * Empty the texts of books deleted long ago, in the cloud first and then here. This column only,
 * and not all of `LARGE_COLUMNS`: what goes here cannot be brought back.
 */
async function dropOldTexts(localDb: WrappedUserDb, turso: Client): Promise<void> {
  // Only what to ask for goes by this device's clock. The cloud decides by its own.
  const before = shifted(new Date().toISOString(), -TEXT_KEPT_DAYS * 86_400_000);
  const isOld = `deleted_at < strftime('%Y-%m-%dT%H:%M:%fZ', julianday('now') - ${TEXT_KEPT_DAYS})`;
  const old = await localDb.getAllAsync<{ id: string }>(
    "SELECT id FROM books WHERE deleted_at < ? AND raw_content IS NOT NULL",
    [before],
  );
  for (let i = 0; i < old.length; i += PUSH_SIZE) {
    const args = old.slice(i, i + PUSH_SIZE).map(({ id }) => id);
    const these = `id IN (${placeholdersFor(args)})`;
    const drop = `UPDATE books SET raw_content = NULL WHERE ${these} AND ${isOld} AND raw_content IS NOT NULL`;
    const readKept = `SELECT id FROM books WHERE ${these} AND (${isOld}) IS NOT TRUE`;
    const [, { rows }] = await turso.batch(
      [drop, readKept].map((sql) => ({ sql, args })),
      "write",
    );
    const kept = new Set(rows.map((row) => String(row.id ?? row[0])));
    const gone = args.filter((id) => !kept.has(id));
    if (gone.length > 0)
      await localDb.runAsync(
        `UPDATE books SET raw_content = NULL WHERE deleted_at < ? AND id IN (${placeholdersFor(gone)})`,
        [before, ...gone],
      );
  }
}

/** Send what is missing there. */
async function pushLargeColumns(
  localDb: WrappedUserDb,
  turso: Client,
  onProgress?: (progress: number) => void,
): Promise<void> {
  const PK_CHUNK = 500;
  for (const { name, pk, col, where } of LARGE_COLUMNS) {
    const localRows = await localDb.getAllAsync<Record<string, any>>(
      `SELECT ${pk} FROM ${name} WHERE ${col} IS NOT NULL ${where}`,
    );
    const ids = localRows.map((r) => String(r[pk]));
    const remoteHas = new Set<string>();
    for (let i = 0; i < ids.length; i += PK_CHUNK) {
      const chunk = ids.slice(i, i + PK_CHUNK);
      const result = await turso.execute({
        sql: `SELECT ${pk} FROM ${name} WHERE ${pk} IN (${placeholdersFor(chunk)}) AND ${col} IS NOT NULL`,
        args: chunk,
      });
      for (const row of result.rows) remoteHas.add(String(row[pk] ?? row[0]));
    }
    const missing = ids.filter((id) => !remoteHas.has(id));
    for (const [i, id] of missing.entries()) {
      onProgress?.(i / missing.length);
      const row = await localDb.getFirstAsync<Record<string, any>>(
        `SELECT ${col} FROM ${name} WHERE ${pk} = ? AND ${col} IS NOT NULL ${where}`,
        [id],
      );
      if (!row) continue; // Removed meanwhile.
      console.log(`[Sync] pushing blob ${name}.${col}: ${id}`);
      await turso.execute({
        // Another device may have sent its own by the time this arrives.
        sql: `UPDATE ${name} SET ${col} = ? WHERE ${pk} = ? AND ${col} IS NULL`,
        args: [row[col], id],
      });
    }
  }
}

// ---------------------------------------------------------------------------
// Main sync
// ---------------------------------------------------------------------------

const readPushes = (mark: string): InStatement => ({
  sql: `SELECT (SELECT value FROM sync_meta WHERE key = 'push_version') AS version,
    (SELECT value FROM sync_meta WHERE key = ?) AS pushes`,
  args: [mark],
});

export function isNetworkError(err: unknown): boolean {
  const msg = String(err);
  return /Failed to fetch|NetworkError|ERR_FAILED|net::ERR_|CORS|Load failed|Network request (failed|timed out)/i.test(
    msg,
  );
}

/** What a compare found, less what has arrived since. */
interface Found extends Difference {
  /** When it began, and the server's version then. */
  at: string;
  version: number;
  /** Of the note of that version. */
  tag: string | null;
  /** Whether it looked at everything, and not only at what was uploaded since the last one. */
  isWhole: boolean;
  /** The `markOf` this device after it. */
  mark: string;
  /** Rows of `pull` that this device refused. */
  refused: Set<string>;
}

const lastFound = new LastFound<Found>();

/**
 * Changes with all that makes an earlier compare useless. A restore and a hard sync clear
 * COMPARED_AT_KEY. Without that, as on a device that has no room, it goes by STORED_KEY,
 * which both change.
 */
async function markOf(db: WrappedUserDb): Promise<string> {
  const version = await getSyncMeta(db, COMPARED_VERSION_KEY);
  const at = await getSyncMeta(db, COMPARED_AT_KEY);
  return JSON.stringify([version, at ?? { stored: await getSyncMeta(db, STORED_KEY) }]);
}

/**
 * What a sync that then failed found shortly before, to go on with instead of a new compare.
 * What was edited since goes by its date.
 */
async function foundBefore(db: WrappedUserDb, turso: Client): Promise<Found | null> {
  const last = lastFound.recent(turso);
  return last && (await markOf(db)) === last.mark ? last : null;
}

async function findDifference(
  db: WrappedUserDb,
  turso: Client,
  at: string,
  version: number,
  isWhole: boolean,
  refusedBefore: Set<string>,
): Promise<Found> {
  const known = isWhole ? null : Number(await getSyncMeta(db, COMPARED_VERSION_KEY));
  const { rows, tag } = await readChanged(db, turso, known, version);
  // Each compare tries again what was refused.
  for (const refusal of rows ? refusedBefore : []) {
    const [, table, key] = /^\w+ (\w+) (.*?) (?:\d{4}-\d\d-\d\d.*|\S*)$/s.exec(refusal) ?? [];
    if (table) rows!.set(table, [...(rows!.get(table) ?? []), key]);
  }
  const difference = rows ? await compareRows(db, turso, rows) : await compare(db, turso);
  // A device without room keeps the date it has, and can still send.
  await setSyncMeta(db, COMPARED_AT_KEY, at).catch(() => {});
  const mark = await markOf(db);
  return lastFound.keep(turso, {
    ...difference,
    ...{ at, version, tag, isWhole: !rows, mark, refused: new Set() },
  });
}

const isClockSetBack = async (db: WrappedUserDb) =>
  !!(await db.getFirstAsync("SELECT 1 FROM sync_meta WHERE key IN (?, ?) AND value > ?", [
    LAST_PUSHED_AT_KEY,
    COMPARED_AT_KEY,
    new Date().toISOString(),
  ]));

/**
 * Have a sync compare if the clock was set back, as what is edited then looks as if it had been
 * sent. For each edit, and before a try asks for anything, as the clock may soon have caught up.
 */
export async function noteClockSetBack(db: WrappedUserDb, turso: Client | null): Promise<void> {
  // Nor is an earlier compare to be gone on with, but one made since the clock was set back is.
  if (turso && !lastFound.recent(turso)) lastFound.forget(turso);
  if (!(await isClockSetBack(db))) return;
  // Without room for this a sync still sees it, if it gets through in time.
  await db
    .runAsync("DELETE FROM sync_meta WHERE key = ? OR (key = ? AND value > ?)", [
      COMPARED_VERSION_KEY,
      COMPARED_AT_KEY,
      new Date().toISOString(),
    ])
    .catch(() => {});
}

/** Whether to compare now, given that the server is at `version`: all, or what was uploaded since. */
async function whatIsDue(
  db: WrappedUserDb,
  version: number,
  background: boolean,
  mark: string,
): Promise<"all" | "news" | null> {
  const compared = await getSyncMeta(db, COMPARED_VERSION_KEY);
  // Restoring a backup clears the older record.
  if (compared === null || (await getSyncMeta(db, LAST_SEEN_PUSH_VERSION_KEY)) === null)
    return "all";
  if ((await getSyncMeta(db, LISTS_VERSION_KEY)) !== compared) return "all";
  if (await isClockSetBack(db)) return "all";
  if (Number(compared) === version) return null;
  if (background && isRecent((await getSyncMeta(db, COMPARED_AT_KEY)) ?? "")) return null;
  // Nothing was sent yet, or all of it is to be sent again.
  const pushedAt = (await getSyncMeta(db, LAST_PUSHED_AT_KEY)) ?? "";
  return pushedAt <= EPOCH || (await isWholeDue(db, mark)) ? "all" : "news";
}

/** The cloud has these. Without room for that the next sync asks it, and sends a size again. */
const noteSent = (db: WrappedUserDb, sent: Sent[]): Promise<void> =>
  noteSentLists(db, sent)
    .then(() => noteSentSizes(db, sent))
    .catch(() => {});

/**
 * The same for what the cloud noted of earlier uploads. A phone that was set up from the backup of
 * another has its mark, and so its notes too. They count only for what is the same here.
 */
async function noteTaken(db: WrappedUserDb, taken: Sent[]): Promise<void> {
  if (taken.length === 0) return;
  const contents = await readContents(db);
  const isOurs = (sent: Sent) => sent.chosenAt || contents.get(versionOf(sent)) === sent.says;
  await noteSent(db, taken.filter(isOurs));
}

export async function sync(
  localDb: WrappedUserDb,
  turso: Client,
  options: SyncOptions,
  /** The same sync has just found that the cloud lost what it had. */
  isLost = false,
): Promise<SyncResult> {
  const { userId, background = false, beforeClearing = false } = options;
  const { onProgress, onLabel, onCardsPulled, onPullApplied, onAllPulled } = options;
  try {
    await requireOwner(localDb, userId);
    onProgress?.(0);
    onLabel?.("Preparing...");
    const t0 = Date.now();
    const log = (message: string) => console.log(`[Sync] ${Date.now() - t0}ms ${message}`);

    // 1. Ready the server, and agree on the columns both sides have
    if (isLost) await beginAnew(localDb, turso);
    const columns = await prepareServer(localDb, turso);
    await moveCardsInCloud(localDb, turso, background);
    const { server, mark } = await meetCloud(localDb, turso);
    await noteTaken(localDb, server.taken);
    const merged = await mergeBuiltInLists(localDb, turso);
    const cleared = await settleClearedHistory(localDb, turso, server);
    const { version, clearedUntil, hasAdded, unsent } = cleared;
    if (unsent && isNetworkError(unsent.reason)) throw unsent.reason;
    // For good, as this sync can still fail. An empty date is from `takeNothingAsSent`.
    if (hasAdded || !(await getSyncMeta(localDb, LAST_PUSHED_AT_KEY))) knownRows.delete(localDb);
    const run: Run = {
      db: localDb,
      turso,
      columns,
      pulled: merged,
      refused: new Set(),
      refusedBefore: new Set(JSON.parse((await getSyncMeta(localDb, REFUSED_KEY)) ?? "[]")),
      known: new Map(knownRows.get(localDb)),
      clearedUntil,
      mark,
    };
    onProgress?.(0.1);

    // 2. If the server has changed, find what differs and take what is newer there
    const startedAt = new Date().toISOString();
    let found = background ? await foundBefore(localDb, turso) : null;
    const due = beforeClearing ? "all" : await whatIsDue(localDb, version, background, mark);
    const comparing = !found && due !== null;
    if (comparing) {
      const isWhole = due === "all";
      const { refusedBefore } = run;
      found = await findDifference(localDb, turso, startedAt, version, isWhole, refusedBefore);
    }
    const { pull, push }: Difference = found ?? { pull: new Map(), push: new Map() };
    const what = found?.isWhole ? "" : ", only what is new";
    log(comparing ? `compared at version ${version}${what}` : `no compare at version ${version}`);
    // Behind the server's if this sync leaves what others pushed for a later compare.
    const known = found?.version ?? Number(await getSyncMeta(localDb, COMPARED_VERSION_KEY));
    onLabel?.("Downloading...");
    const wanted = [...pull.values()].reduce((n, keys) => n + keys.length, 0);
    let done = 0;
    for (const table of [...MUTABLE_TABLES, ...CLOUD_APPEND_TABLES]) {
      const keys = pull.get(table.name) ?? [];
      const hasCards = table.name === "srs_cards" && keys.length > 0;
      await pullRows(run, table, [...keys], (n) => {
        keys.splice(0, n);
        for (const row of run.refused) found?.refused.add(row);
        onProgress?.(0.1 + (0.3 * (done += n)) / wanted);
      });
      if (hasCards) await onCardsPulled?.();
    }
    if (found) {
      for (const row of found.refused) run.refused.add(row);
      const merged = await mergeWordsAddedTwice(localDb);
      push.set("list_entries", [...(push.get("list_entries") ?? []), ...merged]);
      run.pulled += merged.length;
    }
    const lastPushedAt = (await getSyncMeta(localDb, LAST_PUSHED_AT_KEY)) ?? EPOCH;
    // A compare has found what was missing there, so do not send the whole library.
    const isUnknown = lastPushedAt <= EPOCH || (found && lastPushedAt > found.at);
    const since = lateBy(found && isUnknown ? found.at : lastPushedAt);
    const books = MUTABLE_TABLES.find(({ name }) => name === "books")!;
    const sizes = await settleLetterSizes(localDb, turso, {
      toSend: [
        ...(push.get("books") ?? []),
        ...(await booksSince(localDb, since))
          .filter(({ id, updatedAt }) => run.known.get(nameOf(books, id)) !== updatedAt)
          .map(({ id }) => id),
      ],
      hasNews: (await getSyncMeta(localDb, COMPARED_VERSION_KEY)) !== String(version),
      isUnsent: lastPushedAt <= EPOCH,
      versionThere: (id) => run.known.get(nameOf(books, id)),
      pull: (ids) => pullRows(run, books, ids),
    });
    push.set("books", [...new Set([...(push.get("books") ?? []), ...sizes.keys()])]);
    log(`pulled ${run.pulled} rows`);
    if (run.pulled > 0) await onPullApplied?.(run.pulled);
    if (found) await onAllPulled?.();
    onProgress?.(0.4);

    // 3. Send what is newer here. A compare has found everything up to its start.
    if (unsent) throw unsent.reason;
    onLabel?.("Uploading...");
    await requireOwner(localDb, userId);
    const pushStartedAt = new Date().toISOString();
    const outgoing: Outgoing[] = (await readLosingPairs(localDb)).map((id) => ({
      statement: { sql: "DELETE FROM confusion_pairs WHERE id = ?", args: [id] },
    }));
    for (const table of MUTABLE_TABLES) {
      const rows = await rowsToPush(run, table, since, push.get(table.name) ?? []);
      // A compare tries refused rows again; until then they would fail each time.
      const wasRefused = ({ row }: Outgoing) =>
        row && run.refusedBefore.has(refusalOf("push", table, row.key, row.at));
      outgoing.push(...rows.filter((row) => found || !wasRefused(row)));
    }
    // Sessions have no deleted state. Were all of them sent each time that the server lacks,
    // a history cleared on an older build would come back from another device.
    const areAllDue = beforeClearing || lastPushedAt <= EPOCH;
    const madeHere = await getSyncMeta(localDb, SESSIONS_MADE_HERE_KEY);
    const made: string[] = JSON.parse(madeHere ?? "[]");
    for (const table of CLOUD_APPEND_TABLES) {
      const lacking = [...(areAllDue && found ? (push.get(table.name) ?? []) : []), ...made];
      // The earlier one, as the clock can have been set back since the compare.
      const sessionsSince = areAllDue
        ? [found?.at ?? EPOCH, pushStartedAt].sort()[0]
        : lastPushedAt;
      outgoing.push(...(await rowsToPush(run, table, lateBy(sessionsSince), lacking)));
    }
    let seen: number | null = found && known === version ? version : null;
    let tag = found?.tag ?? null;
    let pushed = 0;
    if (outgoing.length > 0) {
      const contents = await readContents(localDb);
      const toKnow = (rows: SentRow[]): Sent[] =>
        rows.flatMap(({ table, key, at }) => {
          if (table.name === "built_in_lists")
            return { key, at, says: contents.get(versionOf({ key, at })) };
          return table === books && sizes.has(key) ? { key, at, chosenAt: sizes.get(key) } : [];
        });
      const onTaken = async (rows: SentRow[]) => {
        // At once, as the app can be ended before the next batch is answered.
        await noteSent(localDb, toKnow(rows));
        const names = new Set(rows.map((row) => nameOf(row.table, row.key)));
        for (const table of MUTABLE_TABLES) {
          const left = push.get(table.name)?.filter((key) => !names.has(nameOf(table, key)));
          if (left) push.set(table.name, left);
        }
      };
      const sending = (p: number) => onProgress?.(0.4 + p * 0.3);
      const sent = await send(run, outgoing, sending, onTaken, toKnow);
      await localDb.runAsync("DELETE FROM sync_meta WHERE key = ?", [LOSING_PAIRS_KEY]);
      for (const table of MUTABLE_TABLES) {
        const left = sent.left.filter((row) => row.table === table);
        if (left.length > 0) await takeInstead(run, table, left);
      }
      // Only if nobody else has pushed since we last knew what the server holds.
      pushed = sent.pushed;
      // Also if nothing was new to it, as after a push that it took without its answer arriving.
      if (sent.pushes !== null) await notePushes(localDb, mark, sent.pushes, sent.note);
      if (known === version && sent.version === version + sent.raised) {
        seen = sent.version;
        tag = sent.note?.tag ?? tag;
      }
    }
    await localDb.runAsync("DELETE FROM sync_meta WHERE key = ? AND value = ?", [
      SESSIONS_MADE_HERE_KEY,
      madeHere,
    ]);
    await saveRefused(run, found !== null);
    const late = lateBy(pushStartedAt);
    for (const [row, at] of run.known) if (at < late) run.known.delete(row);
    knownRows.set(localDb, run.known);
    await setSyncMeta(localDb, LAST_PUSHED_AT_KEY, pushStartedAt);
    if (found?.isWhole) await noteWhole(localDb, found.at);
    if (seen !== null) {
      await noteKnown(localDb, seen, tag);
      await setSyncMeta(localDb, COMPARED_VERSION_KEY, String(seen));
      await setSyncMeta(localDb, LISTS_VERSION_KEY, String(seen));
      // For a build from before the compare, should the app be rolled back to one.
      await setSyncMeta(localDb, LAST_SEEN_PUSH_VERSION_KEY, String(seen));
    }
    lastFound.forget(turso);
    // This device holds all that the server had then. A restore goes by it.
    if (known === version) await setSyncMeta(localDb, LAST_PULLED_AT_KEY, startedAt);
    onProgress?.(0.7);
    log(`pushed ${pushed} rows`);

    // 4. Large columns, synced once rather than with every change to their row
    const texts = await pullLargeColumns(localDb, turso, (p) => {
      onLabel?.("Downloading texts...");
      onProgress?.(0.7 + p * 0.15);
    });
    const pulled = run.pulled + texts;
    await pushLargeColumns(localDb, turso, (p) => {
      onLabel?.("Uploading texts...");
      onProgress?.(0.85 + p * 0.15);
    });
    await dropOldTexts(localDb, turso).catch((err) =>
      console.warn("[Sync] The texts of deleted books are still there:", err),
    );
    onProgress?.(1);
    onLabel?.("");
    if (newlyRefused(run) > MAX_REFUSED_ROWS)
      throw new Error(`Sync could not write ${newlyRefused(run)} rows`);

    await setSyncMeta(localDb, LAST_SYNC_COMPLETED_AT_KEY, new Date().toISOString());
    log(`complete: pulled ${pulled}, pushed ${pushed}`);
    return { ok: true, pulled, pushed };
  } catch (err) {
    if (!isLost && isLostCloud(err)) {
      console.warn("[Sync] The cloud was lost, so everything is sent again:", err);
      captureException(err, { tags: { type: "sync" } });
      return sync(localDb, turso, options, true);
    }
    const reason = err instanceof Error ? err.message : String(err);
    console.error("[Sync] Error:", reason);
    const refusal = serverRefusalMessage(err);
    // It can still be read from, and the texts of new books come after the push that failed.
    if (refusal) await pullLargeColumns(localDb, turso).catch(() => {});
    if (!isNetworkError(err)) {
      captureException(err, { tags: { type: "sync" } });
    }
    return { ok: false, error: refusal ?? reason, pulled: 0, pushed: 0 };
  }
}
