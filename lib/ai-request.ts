import { assertAiAllowed, NO_ACCOUNT, requireAiConsent } from "./ai-consent";
import {
  AI_TOO_SLOW,
  AiQuotaError,
  AiUnavailableError,
  AiUnreachableError,
  AiUnusableResponseError,
} from "./ai-errors";
import { createApiClient } from "./api-client";
import { getApiErrorMessage } from "./api-error";
import { withLimit } from "./with-limit";

/** Past the server's function ceiling of 60s, so that what it says about a slow AI comes first. */
const REQUEST_TIMEOUT_MS = 70_000;

/** Offline, Clerk goes on trying to renew a sign-in for minutes. */
const TOKEN_TIMEOUT_MS = 15_000;

const NO_CONNECTION = "Could not reach Jiten. Check your internet connection and try again.";

export interface AiAccess {
  apiBaseUrl?: string;
  getToken: () => Promise<string | null>;
}

/**
 * Sends one request to an AI route and returns the body of its answer. The only way there, so
 * that nothing is sent before the user allows it. Always ends once the user has answered, and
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
  await requireAiConsent();

  // AbortController + timer rather than AbortSignal.timeout: React Native
  // polyfills the controller but not that static factory.
  const controller = new AbortController();

  const exchange = async () => {
    const asked = getToken().catch((err) => {
      console.warn("[ai] no session token", err);
      return null;
    });
    const token = await withLimit(asked, TOKEN_TIMEOUT_MS).catch(() => {
      throw new AiUnreachableError(NO_CONNECTION);
    });
    if (!token) throw new Error(NO_ACCOUNT);

    assertAiAllowed();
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
    if (code === "ai_unavailable") throw new AiUnavailableError(message);
    throw new Error(message);
  };

  return withLimit(exchange(), REQUEST_TIMEOUT_MS, () => controller.abort()).catch((err) => {
    throw controller.signal.aborted ? new Error(AI_TOO_SLOW) : err;
  });
}
