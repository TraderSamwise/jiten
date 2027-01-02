/** Each user's own database at the host: its name, access to it, and its beginning and end. */
import { createHash } from "node:crypto";
import { createClerkClient } from "@clerk/backend";

import { ApiError } from "../../api/_shared/auth";
import {
  forgetSizeLimit,
  isQuotaDbConfigured,
  noteSizeLimit,
  readSizeLimit,
} from "../../api/_shared/rate-limit";
import { NO_DATABASE_CODE } from "../../lib/no-database";
import { SYNC_UNAVAILABLE, SYNC_UNAVAILABLE_CODE } from "../../lib/sync-unavailable";
import { withLimit } from "../../lib/with-limit";
import { warnLead } from "./warn-lead";

/** The app gets another as soon as the database refuses this one, see db/turso-client.ts. */
const TOKEN_LIFETIME = "1d";

/**
 * What a user's database may hold. 50,000 cards, their words, 300 books and 50 imported novels are 114 MB. Every
 * database gets a new value here the next time its user's app asks for a token.
 */
const SIZE_LIMIT = "200mb";
/** A token waits no longer than this for the host to take the size limit, which it does once. */
const SIZE_LIMIT_TIMEOUT_MS = 3_000;
/** And no longer than this for the note whether it did. What is not known by then is left to the next token. */
const NOTE_TIMEOUT_MS = 300;
/** Nor than this for the count of all databases, after one was made. */
const COUNT_TIMEOUT_MS = 2_000;
/** Nor than this for a deletion, or the request would end before anybody is told that it failed. */
const DELETE_TIMEOUT_MS = 6_000;
/** Nor than this for the rows that were read, which the host is asked beside the token. */
const USAGE_TIMEOUT_MS = 1_500;

/**
 * How many rows of a database may be read in a calendar month, unless `TURSO_ROWS_READ_A_MONTH` says otherwise. To
 * compare all of two years of data with the cloud reads about 45,000, and 70,000 up to OTA 52: over 700 times.
 */
const ROWS_READ_A_MONTH = 50_000_000;
function rowsReadLimit(): number {
  const wanted = process.env.TURSO_ROWS_READ_A_MONTH?.replace(/[\s,_]/g, "");
  if (!wanted) return ROWS_READ_A_MONTH;
  if (Number(wanted) > 0) return Number(wanted);
  console.error("[user-database] TURSO_ROWS_READ_A_MONTH is not a number above 0");
  return ROWS_READ_A_MONTH;
}

/**
 * The only place that names it. The host takes lowercase letters, digits and dashes, and
 * `<name>-<organization>` is one part of an address, which may have 63 characters.
 */
const nameOf = (userId: string) =>
  `user-${createHash("sha256").update(userId).digest("hex").slice(0, 32)}`;

/** With a cause for those who run the server, which the answer leaves out. It names no user. */
const because = (cause: string, err: ApiError) => Object.assign(err, { cause });

export function setting(name: string): string {
  // A line break at the end, as a paste can leave it, breaks the address and the webhook's secret.
  const value = process.env[name]?.trim();
  if (value) return value;
  console.error(`[user-database] Missing ${name}`);
  throw because(`Missing ${name}`, new ApiError(500, "Server misconfigured"));
}

/** So many databases are in use when those who run the server are told, and at each ten more. */
const WARN_AT = 70;

/** The app goes on without the sync then, and Clerk sends its news again. */
const unavailable = () => new ApiError(503, SYNC_UNAVAILABLE, SYNC_UNAVAILABLE_CODE);

/** Asks the host about the organization. An answer with a status in `expected` is no failure. */
export async function askHost(
  method: "GET" | "POST" | "PATCH" | "DELETE",
  // Without one it would be the organization itself.
  path: "/usage" | "/databases" | `/databases/${string}`,
  expected: number[],
  body?: object,
): Promise<Response> {
  const response = await fetch(
    `https://api.turso.tech/v1/organizations/${setting("TURSO_ORG")}${path}`,
    {
      method,
      headers: {
        Authorization: `Bearer ${setting("TURSO_API_TOKEN")}`,
        ...(body && { "Content-Type": "application/json" }),
      },
      body: body && JSON.stringify(body),
    },
  ).catch((err) => {
    console.error("[user-database] Turso did not answer:", err);
    throw because("Turso did not answer", unavailable());
  });
  if (response.ok || expected.includes(response.status)) return response;
  // The connection can break on the way, and the status is known by then.
  const answer = await response.text().catch(String);
  console.error(`[user-database] Turso API error ${response.status}:`, answer.slice(0, 500));
  // Of all that it refuses, a limit of the plan is a new database's alone. Its status is not documented.
  if (method === "POST" && path === "/databases" && response.status < 500)
    await warnLead("no-database", `Turso gives no new database (${response.status})`);
  throw because(`Turso answered ${response.status}`, unavailable());
}

/** All databases of the plan count, not only those of users. Never throws. */
async function warnOfManyDatabases(): Promise<void> {
  try {
    const response = await withLimit(askHost("GET", "/databases", []), COUNT_TIMEOUT_MS);
    const { length } = ((await response.json()) as { databases: unknown[] }).databases;
    const tens = Math.floor(length / 10) * 10;
    if (length >= WARN_AT)
      await warnLead(`databases-${tens}`, `Turso has ${tens} databases or more`);
  } catch (err) {
    console.error("[user-database] Could not count the databases:", err);
  }
}

/** Asks the sign-in service, as a session token stays good for a moment after its user is gone. */
async function isUser(userId: string): Promise<boolean> {
  const clerk = createClerkClient({ secretKey: setting("CLERK_SECRET_KEY") });
  try {
    await clerk.users.getUser(userId);
    return true;
  } catch (err) {
    const { status } = err as { status?: number };
    if (status === 404) return false;
    console.error("[user-database] Could not look up a user:", status ?? err);
    throw new ApiError(503, "Could not check your account. Try again in a moment.");
  }
}

/** Databases that this process knows to have the limit. */
const limited = new Set<string>();

async function noteLimited(name: string) {
  limited.add(name);
  if (!isQuotaDbConfigured()) return;
  await noteSizeLimit(name, SIZE_LIMIT).catch((err) =>
    console.error(`[user-database] Could not note the size limit of ${name}:`, err),
  );
}

/** Whether the host was told the size limit, or null if that cannot be read. */
async function isLimited(name: string): Promise<boolean | null> {
  if (limited.has(name)) return true;
  if (!isQuotaDbConfigured()) return false;
  try {
    return (await readSizeLimit(name)) === SIZE_LIMIT;
  } catch (err) {
    console.error(`[user-database] Could not read the size limit of ${name}:`, err);
    return null;
  }
}

/** For a database that was made without the limit, or with another. If it fails, the next token tries again. */
async function limitSize(name: string): Promise<void> {
  try {
    const body = { size_limit: SIZE_LIMIT };
    await withLimit(
      askHost("PATCH", `/databases/${name}/configuration`, [], body),
      SIZE_LIMIT_TIMEOUT_MS,
    );
    await noteLimited(name);
  } catch (err) {
    console.error(`[user-database] No size limit for ${name} yet:`, err);
  }
}

/** Deletes the user's database, if there is one, and the note of its size limit. Fails if either cannot be deleted. */
export async function deleteDatabase(userId: string): Promise<void> {
  const name = nameOf(userId);
  try {
    const asked = askHost("DELETE", `/databases/${name}`, [404]);
    const { status } = await withLimit(asked, DELETE_TIMEOUT_MS).catch((err) => {
      throw err instanceof ApiError ? err : because("Turso took too long", unavailable());
    });
    if (status !== 404) console.log(`[user-database] Deleted ${name}`);
    limited.delete(name);
    if (isQuotaDbConfigured())
      await forgetSizeLimit(name).catch((err) => {
        console.error(`[user-database] Could not forget the size limit of ${name}:`, err);
        const message = "Could not delete all of the account. Try again in a moment.";
        throw because("The note of its size limit stays", new ApiError(503, message));
      });
  } catch (err) {
    const { cause, message } = err as Error;
    await warnLead("not-deleted", `A deleted account still has data here. ${cause ?? message}`);
    throw err;
  }
}

/** Makes the user's database, if there is none. False, and no database, if there is no such user. */
async function createDatabase(userId: string): Promise<boolean> {
  if (!(await isUser(userId))) return false;
  const name = nameOf(userId);
  const wanted = { name, group: setting("TURSO_GROUP"), size_limit: SIZE_LIMIT };
  const { status } = await askHost("POST", "/databases", [409], wanted);
  // Another request has made it, and looks after it.
  if (status === 409) return true;
  console.log(`[user-database] Created ${name}`);
  // An account deleted meanwhile may have had no database yet to be deleted with it.
  if (!(await isUser(userId))) {
    await deleteDatabase(userId);
    return false;
  }
  // Only now, as nobody would come back for the note of an account that is gone.
  await Promise.all([noteLimited(name), warnOfManyDatabases()]);
  return true;
}

/** The host's own programs read `usage`, its documentation says `total`. */
interface DatabaseUsage {
  database?: Partial<Record<"usage" | "total", { rows_read?: number }>>;
}

/** How many rows of it were read this month. Null if there is no such database, or the host does not say so in time. */
async function rowsReadOf(name: string): Promise<number | null> {
  try {
    const answer = askHost("GET", `/databases/${name}/usage`, [404]).then((response) =>
      response.ok ? (response.json() as Promise<DatabaseUsage>) : null,
    );
    const usage = await withLimit(answer, USAGE_TIMEOUT_MS);
    if (!usage) return null;
    const { usage: a, total: b } = usage.database ?? {};
    const said = [a?.rows_read, b?.rows_read].filter((rows) => typeof rows === "number");
    if (said.length === 0) throw new Error("The answer has no such number");
    return Math.max(...said);
  } catch (err) {
    console.error(`[user-database] Could not read how much ${name} was used:`, err);
    return null;
  }
}

/** Full access to the user's own database. If it is missing it is made, or refused if it `mustExist`. */
export async function accessTo(
  userId: string,
  mustExist = false,
): Promise<{ jwt: string; url: string }> {
  const name = nameOf(userId);
  const path =
    `/databases/${name}/auth/tokens?expiration=${TOKEN_LIFETIME}&authorization=full-access` as const;
  const noted = isLimited(name);
  const rowsRead = rowsReadOf(name);
  let response = await askHost("POST", path, [404]);
  if (response.status === 404) {
    if (mustExist) throw new ApiError(404, "There is no database yet.", NO_DATABASE_CODE);
    if (!(await createDatabase(userId))) throw new ApiError(401, "This account no longer exists.");
    response = await askHost("POST", path, []);
  } else {
    const read = await rowsRead;
    if (read === null) {
      await warnLead("rows-read-unknown", "The host does not say how many rows were read");
    } else if (read > rowsReadLimit()) {
      console.warn(`[user-database] ${read} rows of ${name} were read this month`);
      await warnLead("rows-read", "An account has read as many rows as it may this month");
      throw unavailable();
    }
    const isKnown = await withLimit(noted, NOTE_TIMEOUT_MS).catch(() => null);
    if (isKnown) limited.add(name);
    else if (isKnown === false) await limitSize(name);
    else console.warn(`[user-database] Not known in time whether ${name} has the size limit`);
  }
  const { jwt } = (await response.json()) as { jwt?: string };
  if (!jwt) {
    console.error("[user-database] The host gave no token");
    throw unavailable();
  }
  return { jwt, url: `libsql://${name}-${setting("TURSO_ORG")}.turso.io` };
}
