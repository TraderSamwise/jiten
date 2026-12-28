import { AI_TOO_SLOW, AiQuotaError, AiUnusableResponseError } from "./ai-errors";
import { createApiClient } from "./api-client";
import { getApiErrorMessage } from "./api-error";

/** Past the server's function ceiling of 60s, so that what it says about a slow AI comes first. */
const REQUEST_TIMEOUT_MS = 70_000;

const NO_CONNECTION = "Could not reach Jiten. Check your internet connection and try again.";
/** Clerk has no token for someone who is offline either, so this has to serve both. */
const NO_TOKEN =
  "Could not confirm your sign-in. Check your internet connection. Sign in again if you are signed out.";

export interface AiAccess {
  apiBaseUrl?: string;
  getToken: () => Promise<string | null>;
}

/**
 * Sends one request to an AI route and returns the body of its answer. Always ends, and
 * throws an error whose message can be shown as it is. `failure` is for an answer without one.
 */
export async function requestAi(
  { apiBaseUrl, getToken }: AiAccess,
  failure: string,
  send: (
    client: ReturnType<typeof createApiClient>,
    options: { init: RequestInit },
  ) => Promise<{ ok: boolean; json: () => Promise<unknown> }>,
): Promise<unknown> {
  if (!apiBaseUrl) throw new Error("API base URL is not configured.");

  // AbortController + timer rather than AbortSignal.timeout: React Native
  // polyfills the controller but not that static factory.
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error(AI_TOO_SLOW));
    }, REQUEST_TIMEOUT_MS);
  });

  const exchange = async () => {
    const token = await getToken().catch((err) => {
      console.warn("[ai] no session token", err);
      return null;
    });
    if (!token) throw new Error(NO_TOKEN);

    const client = createApiClient(apiBaseUrl, token);
    const response = await send(client, { init: { signal: controller.signal } }).catch((err) => {
      console.warn("[ai] the request did not get through", err);
      throw new Error(NO_CONNECTION);
    });
    const body = await response.json().catch(() => null);
    if (response.ok && body) return body;

    const message = getApiErrorMessage(body, failure);
    const code = (body as { code?: string } | null)?.code;
    // Both mean "stop generating for today" — only the message differs.
    if (code === "quota_exceeded" || code === "global_quota_exceeded") {
      throw new AiQuotaError(message);
    }
    if (code === "unusable_response") throw new AiUnusableResponseError(message);
    throw new Error(message);
  };

  // The timeout is raced as well as signalled: the sign-in cannot be aborted.
  return Promise.race([exchange(), timeout]).finally(() => clearTimeout(timer));
}
