// The /web entry keeps the Vercel function free of libsql's native bindings —
// same choice as db/turso-client.ts.
import { createClient, type Client } from "@libsql/client/web";

import { AI_UNAVAILABLE } from "../../lib/ai-errors";
import { tryAgainIn } from "../../lib/try-again";
import { withLimit } from "../../lib/with-limit";
import { ApiError } from "./auth";

export type ApiQuotaEndpoint =
  | "reader_sentence_explain"
  | "word_example_sentences"
  | "kanji_mnemonic"
  | "word_context_sentences"
  | "word_fill_blank";
export type ApiQuotaBucket = "ai";

const DEFAULT_DAILY_LIMITS: Record<ApiQuotaBucket, number> = {
  // One shared bucket across every AI feature: 50 explained sentences, or 200 words in a
  // game.
  ai: 100,
};
/** Of a day of an account in its first days, see `isNewAccount()`. Never more than that of others. */
const NEW_ACCOUNT_DAILY_LIMIT = 30;
const AI_ENDPOINT_COSTS: Record<ApiQuotaEndpoint, number> = {
  reader_sentence_explain: 2,
  word_example_sentences: 1,
  kanji_mnemonic: 1,
  // Charged per batch, not per word: one call covers several words, and a game
  // round fires many of them back to back.
  word_context_sentences: 2,
  word_fill_blank: 2,
};

// A service-wide ceiling on top of the per-user limit. Per-user counters bound
// nothing in aggregate: N accounts cost N x their limit. This bounds the sum.
const DEFAULT_GLOBAL_DAILY_LIMIT = 2000;
const MAX_GLOBAL_DAILY_LIMIT = 1_000_000;

/** What one user, or one address, may ask for within a window of so many seconds. */
const REQUEST_LIMITS = {
  /** In units, so 20 of the larger requests. The app sends them one after the other. */
  ai: { limit: 40, seconds: 60 },
  /** A device asks once a day, every 5 minutes without a database, and twice a minute after an error. */
  tursoToken: { limit: 60, seconds: 600 },
  /** What Vercel answers from its own copy is not counted. A school can share an address. */
  proxy: { limit: 300, seconds: 600 },
};
export type RequestLimit = keyof typeof REQUEST_LIMITS;

const USER_TABLE = "ai_user_usage";
const GLOBAL_TABLE = "ai_global_usage";
const REQUEST_TABLE = "request_counts";
/** Which size limit the host was last told for a user's database. */
const SIZE_TABLE = "database_size_limits";
const TIMEOUT_MS = 5_000;
/** For a request that is answered even if it could not be counted. */
const SHORT_TIMEOUT_MS = 1_000;
/** For what is done anyway if it takes longer. */
const NOTE_TIMEOUT_MS = 300;

export interface DailyQuotaResult {
  limit: number;
  remaining: number;
  resetAt: number;
  cost: number;
  /** Whether the limit is the lower one of a new account, which the app tells. */
  isNewAccount: boolean;
}

export class QuotaExceededError extends ApiError {
  constructor(public readonly quota: DailyQuotaResult) {
    super(429, "Daily AI limit reached");
    this.name = "QuotaExceededError";
  }
}

export class GlobalQuotaExceededError extends ApiError {
  readonly name = "GlobalQuotaExceededError";

  constructor(
    readonly limit: number,
    readonly resetAt: number,
  ) {
    super(429, "Jiten's shared daily AI limit has been reached.");
  }
}

/** Nobody can say what was used, and trying again in a moment need not help. */
const cannotCount = () => new ApiError(503, AI_UNAVAILABLE, "ai_unavailable");

/** At least one, for a limit that ends just now. */
export const secondsUntil = (epochSeconds: number) =>
  Math.max(1, Math.ceil(epochSeconds - Date.now() / 1000));

export class TooManyRequestsError extends ApiError {
  readonly name = "TooManyRequestsError";

  constructor(readonly resetAt: number) {
    super(429, `Too many requests. ${tryAgainIn(secondsUntil(resetAt))}`);
  }
}

export function getUtcDay(now = new Date()): string {
  return now.toISOString().slice(0, 10);
}

export function getDailyResetEpochSeconds(day: string): number {
  const [year, month, date] = day.split("-").map(Number);
  return Math.floor(Date.UTC(year, month - 1, date + 1) / 1000);
}

export function getQuotaBucket(endpoint: ApiQuotaEndpoint): ApiQuotaBucket {
  switch (endpoint) {
    case "reader_sentence_explain":
    case "word_example_sentences":
    case "kanji_mnemonic":
    case "word_context_sentences":
    case "word_fill_blank":
      return "ai";
  }
}

export function getEndpointCost(endpoint: ApiQuotaEndpoint): number {
  return AI_ENDPOINT_COSTS[endpoint];
}

export function parseDailyLimit(bucket: ApiQuotaBucket): number {
  const envName = bucket === "ai" ? "AI_DAILY_QUOTA" : undefined;
  const raw = envName ? process.env[envName] : undefined;
  if (!raw) return DEFAULT_DAILY_LIMITS[bucket];
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 1) return DEFAULT_DAILY_LIMITS[bucket];
  return Math.min(Math.floor(parsed), 10_000);
}

export function parseGlobalDailyLimit(): number {
  const raw = process.env.AI_GLOBAL_DAILY_QUOTA;
  if (!raw) return DEFAULT_GLOBAL_DAILY_LIMIT;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 1) return DEFAULT_GLOBAL_DAILY_LIMIT;
  return Math.min(Math.floor(parsed), MAX_GLOBAL_DAILY_LIMIT);
}

export function isQuotaDbConfigured(): boolean {
  return !!(process.env.TURSO_QUOTA_DB_URL && process.env.TURSO_QUOTA_DB_TOKEN);
}

let client: Client | null = null;
let tablesReady = false;
let warnedUnconfigured = false;
let isUncountedAiAllowed = false;

/** For a developer's own computer. Anywhere else the AI answers nobody without the counters. */
export function allowUncountedAi(): void {
  isUncountedAiAllowed = true;
}

function getClient(): Client {
  client ??= createClient({
    url: process.env.TURSO_QUOTA_DB_URL!,
    authToken: process.env.TURSO_QUOTA_DB_TOKEN!,
    // The client sends 20 requests at once, so one that is not answered must not keep its place.
    // Taken apart, as on Node the library's Request is not one that `fetch` knows.
    fetch: async (request: Request) =>
      fetch(request.url, {
        method: request.method,
        headers: [...request.headers],
        body: (await request.text()) || undefined,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      }),
  });
  return client;
}

async function ensureTables(db: Client, timeoutMs: number): Promise<void> {
  if (tablesReady) return;
  await withLimit(
    db.batch(
      [
        `CREATE TABLE IF NOT EXISTS ${GLOBAL_TABLE} (day TEXT PRIMARY KEY, count INTEGER NOT NULL)`,
        `CREATE TABLE IF NOT EXISTS ${USER_TABLE} (
           user_id TEXT NOT NULL,
           day TEXT NOT NULL,
           count INTEGER NOT NULL,
           PRIMARY KEY (user_id, day)
         )`,
        // By time first, so that removing old rows reads no others.
        `CREATE TABLE IF NOT EXISTS ${REQUEST_TABLE} (
           ends_at INTEGER NOT NULL,
           name TEXT NOT NULL,
           who TEXT NOT NULL,
           count INTEGER NOT NULL,
           PRIMARY KEY (ends_at, name, who)
         ) WITHOUT ROWID`,
        `CREATE TABLE IF NOT EXISTS ${SIZE_TABLE} (name TEXT PRIMARY KEY, size_limit TEXT NOT NULL)`,
      ],
      "write",
    ),
    timeoutMs,
  );
  tablesReady = true;

  // Rows of a day or a window that is over are dead weight. Fire and forget once per
  // process so a slow delete never delays a request.
  const cutoff = getUtcDay(new Date(Date.now() - 3 * 24 * 60 * 60 * 1000));
  db.execute({ sql: `DELETE FROM ${USER_TABLE} WHERE day < :cutoff`, args: { cutoff } }).catch(
    (err) => console.warn("[quota] Could not prune old usage rows:", err),
  );
  db.execute({
    sql: `DELETE FROM ${REQUEST_TABLE} WHERE ends_at < :now`,
    args: { now: Math.floor(Date.now() / 1000) },
  }).catch((err) => console.warn("[quota] Could not prune old request counts:", err));
}

/**
 * The new total, or null if `limit` leaves no room for `cost`, which alone has to fit in it.
 * One statement, as two concurrent requests could both pass if each read the count first.
 */
async function add(
  table: string,
  keys: Record<string, string | number>,
  cost: number,
  limit: number,
  timeoutMs = TIMEOUT_MS,
): Promise<number | null> {
  const db = getClient();
  await ensureTables(db, timeoutMs);
  const names = Object.keys(keys);
  const { rows } = await withLimit(
    db.execute({
      sql: `INSERT INTO ${table} (${names.join(", ")}, count)
            VALUES (${names.map((name) => `:${name}`).join(", ")}, :cost)
            ON CONFLICT(${names.join(", ")}) DO UPDATE SET count = count + :cost
            WHERE count + :cost <= :limit
            RETURNING count`,
      args: { ...keys, cost, limit },
    }),
    timeoutMs,
  );
  return rows.length > 0 ? Number(rows[0].count) : null;
}

/** Whether there is a database to count in. Throws if there is none and the AI needs one. */
function canCount(isForAi: boolean): boolean {
  if (isQuotaDbConfigured()) return true;
  if (!warnedUnconfigured) {
    warnedUnconfigured = true;
    console.warn("[quota] TURSO_QUOTA_DB_URL/TURSO_QUOTA_DB_TOKEN unset: nothing is counted");
  }
  if (isForAi && !isUncountedAiAllowed) throw cannotCount();
  return false;
}

/** Runs one statement on the size limits. Throws if that takes longer than a moment. */
async function onSizeLimits(sql: string, args: Record<string, string>) {
  const db = getClient();
  await ensureTables(db, SHORT_TIMEOUT_MS);
  return (await withLimit(db.execute({ sql, args }), SHORT_TIMEOUT_MS)).rows;
}

/** The limit that the host was told for a database, or null if that is not known. */
export async function readSizeLimit(name: string): Promise<string | null> {
  const rows = await onSizeLimits(`SELECT size_limit FROM ${SIZE_TABLE} WHERE name = :name`, {
    name,
  });
  return rows.length > 0 ? String(rows[0].size_limit) : null;
}

export const noteSizeLimit = (name: string, limit: string) =>
  onSizeLimits(
    `INSERT INTO ${SIZE_TABLE} (name, size_limit) VALUES (:name, :limit)
     ON CONFLICT (name) DO UPDATE SET size_limit = :limit`,
    { name, limit },
  );

export const forgetSizeLimit = (name: string) =>
  onSizeLimits(`DELETE FROM ${SIZE_TABLE} WHERE name = :name`, { name });

type Window = { ends_at: number; name: string; who: string };
const windowOf = (seconds: number, name: string, who: string): Window => ({
  ends_at: (Math.floor(Date.now() / 1000 / seconds) + 1) * seconds,
  name,
  who,
});

/** What this process counted while the database did not answer. */
const countedHere = new Map<string, number>();
/** Far more than one process meets in a window. */
const MAX_COUNTED_HERE = 10_000;

const keyOf = ({ ends_at, name, who }: Window) => `${ends_at} ${name} ${who}`;

/** As `add()`, for this process alone. */
function addHere(window: Window, cost: number, limit: number): number | null {
  const key = keyOf(window);
  const total = (countedHere.get(key) ?? 0) + cost;
  if (total > limit) return null;
  if (countedHere.size >= MAX_COUNTED_HERE) countedHere.clear();
  countedHere.set(key, total);
  return total;
}

/** Whether `isFirstIn()` was asked for `name` in the current stretch of `seconds`. No, if that cannot be read. */
export async function isNotedIn(seconds: number, name: string): Promise<boolean> {
  const window = windowOf(seconds, name, "server");
  if (countedHere.has(keyOf(window))) return true;
  if (!isQuotaDbConfigured()) return false;
  try {
    const db = getClient();
    await ensureTables(db, NOTE_TIMEOUT_MS);
    const sql = `SELECT 1 FROM ${REQUEST_TABLE} WHERE ends_at = :ends_at AND name = :name AND who = :who`;
    return (await withLimit(db.execute({ sql, args: window }), NOTE_TIMEOUT_MS)).rows.length > 0;
  } catch (err) {
    console.error(`[quota] Could not read the note of ${name}:`, err);
    return false;
  }
}

/**
 * Whether nobody asked this yet for `name` in the current stretch of `seconds`, in this process or any other. Of the
 * others it does not know while the database does not answer.
 */
export async function isFirstIn(seconds: number, name: string): Promise<boolean> {
  const window = windowOf(seconds, name, "server");
  if (addHere(window, 1, 1) === null) return false;
  if (!isQuotaDbConfigured()) return true;
  try {
    return (await add(REQUEST_TABLE, window, 1, 1, NOTE_TIMEOUT_MS)) !== null;
  } catch (err) {
    console.error(`[quota] Could not note ${name}:`, err);
    return true;
  }
}

/**
 * Count a request of `who`, a user or an address, and throw if there were too many of late. If the
 * database does not answer, the AI refuses. A sync or a book must not depend on it, so each process
 * goes by what it has counted itself then.
 */
export async function countRequest(name: RequestLimit, who: string, cost = 1): Promise<void> {
  const isForAi = name === "ai";
  if (!canCount(isForAi)) return;
  const { limit, seconds } = REQUEST_LIMITS[name];
  const window = windowOf(seconds, name, who);
  let total: number | null;
  try {
    total = await add(REQUEST_TABLE, window, cost, limit, isForAi ? TIMEOUT_MS : SHORT_TIMEOUT_MS);
  } catch (err) {
    console.error(`[quota] Could not count a request (${name}):`, err);
    if (isForAi) throw cannotCount();
    total = addHere(window, cost, limit);
  }
  if (total === null) throw new TooManyRequestsError(window.ends_at);
}

/** Charge a user for one request. With null for an account whose age is not known. */
export async function consumeDailyUserQuota(
  userId: string,
  endpoint: ApiQuotaEndpoint,
  isNewAccount: boolean | null = false,
): Promise<DailyQuotaResult> {
  const day = getUtcDay();
  const bucket = getQuotaBucket(endpoint);
  const usual = parseDailyLimit(bucket);
  const limit = isNewAccount === false ? usual : Math.min(usual, NEW_ACCOUNT_DAILY_LIMIT);
  const cost = getEndpointCost(endpoint);
  const quota = {
    limit,
    resetAt: getDailyResetEpochSeconds(day),
    cost,
    isNewAccount: !!isNewAccount && limit < usual,
  };

  if (!canCount(true)) return { ...quota, remaining: limit - cost };
  if (cost > limit) throw new QuotaExceededError({ ...quota, remaining: limit });

  let applied: number | null;
  try {
    applied = await add(USER_TABLE, { user_id: userId, day }, cost, limit);
  } catch (err) {
    // Fail closed: an unreachable counter must not become an open tap.
    console.error("[quota] Could not record per-user usage:", err);
    throw cannotCount();
  }

  if (applied === null) {
    throw new QuotaExceededError({ ...quota, remaining: 0 });
  }
  return { ...quota, remaining: Math.max(0, limit - applied) };
}

export interface GlobalQuotaResult {
  limit: number;
  used: number;
  resetAt: number;
}

/**
 * Add `units` to today's service-wide total, refusing to exceed the limit.
 */
export async function consumeGlobalDailyQuota(units: number): Promise<GlobalQuotaResult | null> {
  if (!canCount(true)) return null;

  const day = getUtcDay();
  const limit = parseGlobalDailyLimit();
  const resetAt = getDailyResetEpochSeconds(day);
  const cost = Math.max(1, Math.floor(units));

  // A single request that couldn't fit even in an empty day would otherwise slip
  // through on the INSERT path, which has no conflict clause to gate it.
  if (cost > limit) throw new GlobalQuotaExceededError(limit, resetAt);

  let used: number | null;
  try {
    used = await add(GLOBAL_TABLE, { day }, cost, limit);
  } catch (err) {
    console.error("[quota] Could not record service-wide usage:", err);
    throw cannotCount();
  }

  if (used === null) throw new GlobalQuotaExceededError(limit, resetAt);
  return { limit, used, resetAt };
}

/**
 * Take a request that was not answered off the day it was charged to: for the user and for all if the AI turned it
 * away, and for the user alone if the limit of all did, which has not counted it.
 */
export async function giveBackDailyQuota(
  userId: string,
  { cost, resetAt }: DailyQuotaResult,
  countedFor: "user" | "all",
): Promise<void> {
  if (!isQuotaDbConfigured()) return;
  // Not today's: the day can have ended while the AI was asked.
  const day = getUtcDay(new Date((resetAt - 1) * 1000));
  const db = getClient();
  const refunds = [
    db.execute({
      sql: `UPDATE ${USER_TABLE} SET count = count - :cost WHERE user_id = :user_id AND day = :day`,
      args: { user_id: userId, day, cost },
    }),
  ];
  if (countedFor === "all")
    refunds.push(
      db.execute({
        sql: `UPDATE ${GLOBAL_TABLE} SET count = count - :cost WHERE day = :day`,
        args: { day, cost },
      }),
    );
  await withLimit(Promise.all(refunds), TIMEOUT_MS);
}

// The four X-RateLimit-* headers as strings, for the Hono middleware (c.header()).
export function rateLimitHeaders(quota: DailyQuotaResult): Record<string, string> {
  return {
    "X-RateLimit-Limit": String(quota.limit),
    "X-RateLimit-Remaining": String(quota.remaining),
    "X-RateLimit-Reset": String(quota.resetAt),
    "X-RateLimit-Cost": String(quota.cost),
  };
}

/** Test seam — module-level client/table state would otherwise leak between cases. */
export function resetQuotaState(): void {
  client = null;
  tablesReady = false;
  countedHere.clear();
  warnedUnconfigured = false;
  isUncountedAiAllowed = false;
}
