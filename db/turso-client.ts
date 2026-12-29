import { createClient, type Client } from "@libsql/client/web";
import { env } from "../lib/env";
import { claimsOf } from "../lib/token-claims";
import { withLimit } from "../lib/with-limit";
import { isNetworkError } from "./sync-engine";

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

/** After no new token could be had, or it was refused. A sync can meet several refusals. */
const RENEW_AGAIN_MS = 60_000;

/**
 * How long one request may take, as Android sets no limit. The largest answer, a list of 20,000
 * rows, has 2.3 MB, and so gets through at 20 KB/s.
 */
export const REQUEST_LIMIT_MS = 120_000;
/** What is sent has more time by its size, as a book can be of any: in bytes, so 20 KB/s too. */
const SENT_PER_MS = 20;

/**
 * Whether an answer refuses the token. The hosted server need not say 401 of an expired one, and
 * the date alone proves nothing, as the device's clock can be wrong.
 */
function isTokenRefused(status: number, token: string): boolean {
  if (status === 401) return true;
  const exp = claimsOf(token)?.exp;
  return status >= 400 && status < 500 && typeof exp === "number" && exp * 1000 <= Date.now();
}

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
  /** When the last try to replace a refused token was in vain. */
  let failedAt = -Infinity;
  /** Why there was no new token then. Without one, it was refused too. */
  let reason: unknown;
  const send = (request: Request, length: number) => {
    request.headers.set("Authorization", `Bearer ${token}`);
    const giveUp = new AbortController();
    const answer = async () => {
      const response = await fetch(request, { signal: giveUp.signal });
      // Read here, as on the web an answer can also stop half way.
      return new Response(await response.text(), response);
    };
    return withLimit(answer(), REQUEST_LIMIT_MS + length / SENT_PER_MS, () => giveUp.abort());
  };
  return createClient({
    url: `libsql://${dbName}-${org}.turso.io`,
    authToken,
    fetch: async (request: Request) => {
      const { length } = new TextEncoder().encode(await request.clone().text());
      for (let tries = 0; ; tries++) {
        const sent = token;
        const response = await send(request.clone(), length);
        if (!isTokenRefused(response.status, sent)) return response;
        // The first token to replace it is the one on the device, which can be older still. A
        // server that refuses a second one too would refuse any number of them.
        if (tries === 2) {
          reason = undefined;
          failedAt = Date.now();
          return response;
        }
        // Another request has brought a new one meanwhile.
        if (token !== sent) continue;
        const elapsed = Date.now() - failedAt;
        // Less than no time has passed if the clock was set back.
        if (elapsed >= 0 && elapsed < RENEW_AGAIN_MS) {
          if (reason) throw reason;
          return response;
        }
        try {
          token = await renewToken(sent);
        } catch (err) {
          console.warn("[Turso] No new token:", err);
          // As after any request without a connection, the next sync tries again at once.
          if (!isNetworkError(err)) {
            reason = err;
            failedAt = Date.now();
          }
          throw err;
        }
      }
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
