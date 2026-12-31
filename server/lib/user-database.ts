/** Each user's own database at the host: its name, access to it, and its beginning and end. */
import { createHash } from "node:crypto";
import { createClerkClient } from "@clerk/backend";

import { ApiError } from "../../api/_shared/auth";

/** The app gets another as soon as the database refuses this one, see db/turso-client.ts. */
const TOKEN_LIFETIME = "7d";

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
  method: "POST" | "DELETE",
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

/** Deletes the user's database, if there is one. */
export async function deleteDatabase(userId: string): Promise<void> {
  await askHost("DELETE", `/${nameOf(userId)}`, [404]);
}

/** Makes the user's database, if there is none. False, and no database, if there is no such user. */
export async function createDatabase(userId: string): Promise<boolean> {
  if (!(await isUser(userId))) return false;
  const name = nameOf(userId);
  const { status } = await askHost("POST", "", [409], { name, group: setting("TURSO_GROUP") });
  // Another request has made it, and looks after it.
  if (status === 409) return true;
  console.log(`[user-database] Created ${name}`);
  // An account deleted meanwhile may have had no database yet to be deleted with it.
  if (await isUser(userId)) return true;
  await deleteDatabase(userId);
  return false;
}

/** Full access to the user's own database, which is made if it is missing. */
export async function accessTo(userId: string): Promise<{ jwt: string; url: string }> {
  const name = nameOf(userId);
  const path = `/${name}/auth/tokens?expiration=${TOKEN_LIFETIME}&authorization=full-access`;
  let response = await askHost("POST", path, [404]);
  if (response.status === 404) {
    if (!(await createDatabase(userId))) throw new ApiError(401, "This account no longer exists.");
    response = await askHost("POST", path, []);
  }
  const { jwt } = (await response.json()) as { jwt?: string };
  if (!jwt) {
    console.error("[user-database] The host gave no token");
    throw new ApiError(500, "The host gave no access to the database");
  }
  return { jwt, url: `libsql://${name}-${setting("TURSO_ORG")}.turso.io` };
}
