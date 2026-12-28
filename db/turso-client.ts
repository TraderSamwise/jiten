import { createClient, type Client } from "@libsql/client/web";
import { env } from "../lib/env";

/**
 * Hash a Clerk user ID to a short alphanumeric string for Turso DB names.
 * Duplicated from server/lib/hashUserId.ts intentionally — the server runs in a
 * different build context (Node/Vercel) and can't share this RN client module.
 */
function hashUserId(userId: string): string {
  let hash = 0;
  for (let i = 0; i < userId.length; i++) {
    const char = userId.charCodeAt(i);
    hash = (hash << 5) - hash + char;
    hash |= 0;
  }
  return Math.abs(hash).toString(36);
}

/** After no new token could be had. A sync can meet several refusals, and one comes every 30 s. */
const RENEW_AGAIN_MS = 60_000;

/** `renewToken` is asked for another token if the server refuses the one in use. */
export function createTursoClient(
  userId: string,
  authToken: string,
  renewToken: (refused: string) => Promise<string>,
): Client {
  const org = env.TURSO_ORG;
  if (!org) {
    throw new Error("Turso env var not configured (TURSO_ORG)");
  }
  const dbName = hashUserId(userId);
  let token = authToken;
  let renewFrom = 0;
  const send = (request: Request) => {
    request.headers.set("Authorization", `Bearer ${token}`);
    return fetch(request);
  };
  return createClient({
    url: `libsql://${dbName}-${org}.turso.io`,
    authToken,
    fetch: async (request: Request) => {
      const again = request.clone();
      const sent = token;
      const response = await send(request);
      if (response.status !== 401 || Date.now() < renewFrom) return response;
      try {
        token = await renewToken(sent);
      } catch (err) {
        // The refusal is what the user has to know of.
        console.warn("[Turso] No new token:", err);
        renewFrom = Date.now() + RENEW_AGAIN_MS;
        return response;
      }
      const answer = await send(again);
      // A server that refuses a new token too would refuse any number of them.
      if (answer.status === 401) renewFrom = Infinity;
      return answer;
    },
  });
}

/** Returns true if all required env vars for cloud sync are set.
 *  Disabled in __DEV__ by default to avoid spamming Turso on hot reloads.
 *  Set EXPO_PUBLIC_DEV_SYNC=1 to enable sync during development. */
export function isSyncEnabled(): boolean {
  if (__DEV__ && !env.DEV_SYNC) return false;
  return !!(env.CLERK_PUBLISHABLE_KEY && env.TURSO_ORG);
}
