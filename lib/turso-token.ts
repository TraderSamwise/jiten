import AsyncStorage from "@react-native-async-storage/async-storage";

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
  const cacheKey = `turso_token_${userId}`;

  // Check cache first
  const cached = await AsyncStorage.getItem(cacheKey);
  if (cached && cached !== refused) return cached;

  // Get Clerk session token to authenticate with our API
  const clerkToken = await getClerkToken();
  // This is how Clerk says that there is no connection.
  if (!clerkToken) throw new Error("Network request failed");

  const response = await fetch(`${apiBaseUrl}/api/turso-token`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${clerkToken}`,
    },
  });
  const jwt = response.ok ? (await response.json()).jwt : null;
  if (!jwt) throw new Error(`The server gave no access to your data (${response.status}).`);

  // Without room for it on the device it still serves until the app is closed.
  await AsyncStorage.setItem(cacheKey, jwt).catch((err) =>
    console.warn("[TursoToken] Could not store the token:", err),
  );
  return jwt;
}
