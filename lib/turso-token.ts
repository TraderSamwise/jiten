import AsyncStorage from "@react-native-async-storage/async-storage";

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

/**
 * Get a scoped Turso auth token for the given user.
 * Returns a cached token from AsyncStorage if available and not `refused`,
 * otherwise fetches a new one from the server endpoint. Throws if there is none.
 */
export async function getTursoToken(
  userId: string,
  getClerkToken: () => Promise<string | null>,
  apiBaseUrl: string,
  refused?: string,
): Promise<string> {
  const cacheKey = cacheKeyOf(userId);
  const signOutsBefore = signOuts;

  // Check cache first
  const cached = await AsyncStorage.getItem(cacheKey);
  if (cached && cached !== refused) return cached;

  // Get Clerk session token to authenticate with our API
  const clerkToken = await getClerkToken();
  // This is how Clerk says that there is no connection.
  if (!clerkToken) throw new Error("Network request failed");

  const response = await fetch(`${apiBaseUrl}/api/turso-token?renews=1`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${clerkToken}`,
    },
  });
  // Without the exact time, or each try of the sync would have something new to say.
  if (response.status === 429)
    throw new Error("There were too many requests. Please try again in a few minutes.");
  const jwt = response.ok ? (await response.json()).jwt : null;
  if (!jwt) throw new Error(`The server gave no access to your data (${response.status}).`);

  if (signOuts !== signOutsBefore) return jwt;
  // Without room for it on the device it still serves until the app is closed.
  await AsyncStorage.setItem(cacheKey, jwt).catch((err) =>
    console.warn("[TursoToken] Could not store the token:", err),
  );
  return jwt;
}
