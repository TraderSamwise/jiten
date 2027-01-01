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
import { withLimit } from "../../lib/with-limit";

/** The app gets another as soon as the database refuses this one, see db/turso-client.ts. */
const TOKEN_LIFETIME = "1d";

/**
 * What a user's database may hold. 50,000 cards, their words, 300 books and 50 imported novels are 114 MB. Every
 * database gets a new value here the next time its user's app asks for a token.
 */
const SIZE_LIMIT = "500mb";
/** A token waits no longer than this for the host to take the size limit, which it does once. */
const SIZE_LIMIT_TIMEOUT_MS = 3_000;
/** And no longer than this for the note whether it did. What is not known by then is left to the next token. */
const NOTE_TIMEOUT_MS = 300;

/**
 * The only place that names it. The host takes lowercase letters, digits and dashes, and
 * `<name>-<organization>` is one part of an address, which may have 63 characters.
 */
const nameOf = (userId: string) =>
  `user-${createHash("sha256").update(userId).digest("hex").slice(0, 32)}`;

export function setting(name: string): string {
  // A line break at the end, as a paste can leave it, breaks the address and the webhook's secret.
  const value = process.env[name]?.trim();
  if (value) return value;
  console.error(`[user-database] Missing ${name}`);
  throw new ApiError(500, "Server misconfigured");
}

/** Asks the host about databases. An answer with a status in `expected` is no failure. */
async function askHost(
  method: "POST" | "PATCH" | "DELETE",
  path: string,
  expected: number[],
  body?: object,
): Promise<Response> {
  const response = await fetch(
    `https://api.turso.tech/v1/organizations/${setting("TURSO_ORG")}/databases${path}`,
    {
      method,
      headers: {
        Authorization: `Bearer ${setting("TURSO_API_TOKEN")}`,
        ...(body && { "Content-Type": "application/json" }),
      },
      body: body && JSON.stringify(body),
    },
  );
  if (response.ok || expected.includes(response.status)) return response;
  const answer = await response.text();
  console.error(`[user-database] Turso API error ${response.status}:`, answer.slice(0, 500));
  throw new ApiError(500, `Turso API error ${response.status}`);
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
    await withLimit(askHost("PATCH", `/${name}/configuration`, [], body), SIZE_LIMIT_TIMEOUT_MS);
    await noteLimited(name);
  } catch (err) {
    console.error(`[user-database] No size limit for ${name} yet:`, err);
  }
}

/** Deletes the user's database, if there is one, and the note of its size limit. Fails if either cannot be deleted. */
export async function deleteDatabase(userId: string): Promise<void> {
  const name = nameOf(userId);
  const { status } = await askHost("DELETE", `/${name}`, [404]);
  if (status !== 404) console.log(`[user-database] Deleted ${name}`);
  limited.delete(name);
  if (isQuotaDbConfigured())
    await forgetSizeLimit(name).catch((err) => {
      console.error(`[user-database] Could not forget the size limit of ${name}:`, err);
      throw new ApiError(503, "Could not delete all of the account. Try again in a moment.");
    });
}

/** Makes the user's database, if there is none. False, and no database, if there is no such user. */
export async function createDatabase(userId: string): Promise<boolean> {
  if (!(await isUser(userId))) return false;
  const name = nameOf(userId);
  const wanted = { name, group: setting("TURSO_GROUP"), size_limit: SIZE_LIMIT };
  const { status } = await askHost("POST", "", [409], wanted);
  // Another request has made it, and looks after it.
  if (status === 409) return true;
  console.log(`[user-database] Created ${name}`);
  // An account deleted meanwhile may have had no database yet to be deleted with it.
  if (!(await isUser(userId))) {
    await deleteDatabase(userId);
    return false;
  }
  // Only now, as nobody would come back for the note of an account that is gone.
  await noteLimited(name);
  return true;
}

/** Full access to the user's own database, which is made if it is missing. */
export async function accessTo(userId: string): Promise<{ jwt: string; url: string }> {
  const name = nameOf(userId);
  const path = `/${name}/auth/tokens?expiration=${TOKEN_LIFETIME}&authorization=full-access`;
  const noted = isLimited(name);
  let response = await askHost("POST", path, [404]);
  if (response.status === 404) {
    if (!(await createDatabase(userId))) throw new ApiError(401, "This account no longer exists.");
    response = await askHost("POST", path, []);
  } else {
    const isKnown = await withLimit(noted, NOTE_TIMEOUT_MS).catch(() => null);
    if (isKnown) limited.add(name);
    else if (isKnown === false) await limitSize(name);
    else console.warn(`[user-database] Not known in time whether ${name} has the size limit`);
  }
  const { jwt } = (await response.json()) as { jwt?: string };
  if (!jwt) {
    console.error("[user-database] The host gave no token");
    throw new ApiError(500, "The host gave no access to the database");
  }
  return { jwt, url: `libsql://${name}-${setting("TURSO_ORG")}.turso.io` };
}
