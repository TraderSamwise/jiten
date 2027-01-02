import AsyncStorage from "@react-native-async-storage/async-storage";
import { NO_DATABASE_CODE, NoDatabaseYetError } from "./no-database";
import { SYNC_UNAVAILABLE, SYNC_UNAVAILABLE_CODE } from "./sync-unavailable";
import { isTokenOf } from "./token-claims";

/** What it takes to reach an account's data in the cloud. Only the server knows which database. */
export interface CloudAccess {
  jwt: string;
  url: string;
}

function toAccess(answer: unknown): CloudAccess | null {
  const { jwt, url } = (answer ?? {}) as Partial<CloudAccess>;
  return jwt && url ? { jwt, url } : null;
}

const cacheKeyOf = (userId: string) => `turso_token_${userId}`;
/** Raised by each sign-out, so that a token asked for before it is not stored after it. */
let signOuts = 0;
export const signOutsSoFar = () => signOuts;

/** For a user who signs out or deletes the account, not for a session that ends by itself. */
export async function forgetTursoToken(userId: string): Promise<void> {
  signOuts++;
  await AsyncStorage.removeItem(cacheKeyOf(userId)).catch((err) =>
    console.warn("[TursoToken] Could not remove the token:", err),
  );
}

async function readStored(cacheKey: string): Promise<CloudAccess | null> {
  const stored = await AsyncStorage.getItem(cacheKey);
  try {
    return stored ? toAccess(JSON.parse(stored)) : null;
  } catch {
    return null;
  }
}

const anotherAccount = () => new Error("Another account is signed in.");

/** Clerk gives the token of whoever is signed in at that moment. */
type GetClerkToken = (options?: { skipCache?: boolean }) => Promise<string | null>;

/**
 * The account's database in the cloud, with a token for it: what is stored on the device, unless
 * its token was `refused`, or else what the server says. Throws if there is none, and if another
 * account is signed in before the request or after its answer. A database that is missing is made,
 * unless it `mustExist`.
 */
export async function getCloudAccess(
  userId: string,
  getClerkToken: GetClerkToken,
  apiBaseUrl: string,
  refused?: string,
  mustExist = false,
): Promise<CloudAccess> {
  const cacheKey = cacheKeyOf(userId);
  const signOutsBefore = signOuts;

  // Check cache first
  const cached = await readStored(cacheKey);
  if (cached && cached.jwt !== refused) return cached;

  // From Clerk's server: its own copy stays good for a minute after the account was deleted.
  const clerkToken = await getClerkToken({ skipCache: true });
  // This is how Clerk says that there is no connection.
  if (!clerkToken) throw new Error("Network request failed");
  if (!isTokenOf(clerkToken, userId)) throw anotherAccount();

  const response = await fetch(`${apiBaseUrl}/api/turso-token${mustExist ? "?existing=1" : ""}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${clerkToken}`,
    },
  });
  // Without the exact time, or each try of the sync would have something new to say.
  if (response.status === 429)
    throw new Error("There were too many requests. Please try again in a few minutes.");
  // A page that says it is an error need not be JSON.
  const answer = await response.json().catch((err) => {
    if (response.ok) throw err;
  });
  if (answer?.code === SYNC_UNAVAILABLE_CODE) throw new Error(SYNC_UNAVAILABLE);
  if (answer?.code === NO_DATABASE_CODE) throw new NoDatabaseYetError();
  const access = response.ok ? toAccess(answer) : null;
  if (!access) throw new Error(`The server gave no access to your data (${response.status}).`);

  // Not stored if nobody can say by now whose session this is. It is still that of `userId`.
  const session = await getClerkToken().catch(() => null);
  if (session && !isTokenOf(session, userId)) throw anotherAccount();
  if (!session || signOuts !== signOutsBefore) return access;
  // Without room for it on the device it still serves until the app is closed.
  await AsyncStorage.setItem(cacheKey, JSON.stringify(access)).catch((err) =>
    console.warn("[TursoToken] Could not store the token:", err),
  );
  return access;
}
