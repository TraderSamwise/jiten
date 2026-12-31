import { AI_TOO_SLOW, AI_UNAVAILABLE, AI_UNUSABLE, AI_USED_UP } from "../../lib/ai-errors";
import { ApiError } from "./auth";

const AI_FAILED = "The AI could not answer. Try again in a moment.";

/**
 * The codes of a 429 that lasts until someone changes the account, unlike `rate_limit_exceeded`.
 * https://developers.openai.com/api/docs/guides/error-codes and, for the last, /guides/rate-limits
 */
const LASTING_REFUSALS = new Set([
  "insufficient_quota",
  "credit_balance_exhausted",
  "organization_spend_limit_exceeded",
  "project_spend_limit_exceeded",
  "api_key_spend_limit_exceeded",
  "organization_usage_limit_exceeded",
  "billing_not_active",
]);

/** OpenAI did not take the request, whatever was in it, so the user is not charged for it. */
export class OpenAiRefusedError extends ApiError {
  readonly name = "OpenAiRefusedError";

  constructor(
    status: number,
    message: string,
    readonly code?: "ai_unavailable",
  ) {
    super(status, message);
  }
}

interface OpenAIResponseContent {
  type?: string;
  text?: string;
  refusal?: string;
}

interface OpenAIResponseOutput {
  type?: string;
  content?: OpenAIResponseContent[];
}

interface OpenAIResponseBody {
  output_text?: string;
  output?: OpenAIResponseOutput[];
  status?: string;
  incomplete_details?: { reason?: string };
}

interface CreateStructuredJsonOptions {
  logPrefix: string;
  model: string;
  instructions: string;
  input: unknown;
  schemaName: string;
  schema: object;
  maxOutputTokens: number;
  timeoutMs?: number;
}

function extractOutputText(response: OpenAIResponseBody): string | null {
  if (typeof response.output_text === "string") return response.output_text;
  for (const output of response.output ?? []) {
    if (output?.type !== "message") continue;
    for (const content of output.content ?? []) {
      if (content?.type === "output_text" && typeof content.text === "string") {
        return content.text;
      }
      if (content?.type === "refusal" && typeof content.refusal === "string") {
        throw new ApiError(400, content.refusal);
      }
    }
  }
  return null;
}

function errorOf(logPrefix: string, status: number, body: string): ApiError {
  let error: { code?: unknown; type?: unknown } | undefined;
  try {
    error = JSON.parse(body)?.error;
  } catch {
    // Not from the API itself, such as the error page of a host.
  }
  // The type is the broader of the two, and can be the only one that names the reason.
  const isUsedUp =
    status === 429 && [error?.code, error?.type].some((name) => LASTING_REFUSALS.has(String(name)));
  // The server's own key or model, which no user can have caused.
  const isMisconfigured = status === 401 || error?.code === "model_not_found";
  const reason = isUsedUp
    ? "OpenAI refused: out of credit or at a spending limit"
    : isMisconfigured
      ? "OpenAI refused: the API key or the model"
      : "OpenAI error";
  console.error(`[${logPrefix}] ${reason}`, status, body.slice(0, 500));
  if (isUsedUp) return new OpenAiRefusedError(503, AI_USED_UP, "ai_unavailable");
  if (isMisconfigured) return new OpenAiRefusedError(503, AI_UNAVAILABLE, "ai_unavailable");
  // Any other status can be the fault of what was asked, which must not be free to repeat.
  return status === 429 || status === 503
    ? new OpenAiRefusedError(502, AI_FAILED)
    : new ApiError(502, AI_FAILED);
}

/** `fetch` and reading its answer fail the same two ways: out of time, or out of reach. */
function connectionError(logPrefix: string, err: unknown): ApiError {
  console.error(`[${logPrefix}] No answer from OpenAI`, err);
  const isTimeout = (err as { name?: string } | null)?.name === "TimeoutError";
  return isTimeout ? new ApiError(504, AI_TOO_SLOW) : new ApiError(502, AI_FAILED);
}

export async function createStructuredJson({
  logPrefix,
  model,
  instructions,
  input,
  schemaName,
  schema,
  maxOutputTokens,
  timeoutMs = 20_000,
}: CreateStructuredJsonOptions): Promise<unknown> {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) {
    console.error(`[${logPrefix}] Missing OPENAI_API_KEY`);
    throw new OpenAiRefusedError(503, AI_UNAVAILABLE, "ai_unavailable");
  }

  const response = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    signal: AbortSignal.timeout(timeoutMs),
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model,
      store: false,
      instructions,
      input: [
        {
          role: "user",
          content: [
            {
              type: "input_text",
              text: JSON.stringify(input),
            },
          ],
        },
      ],
      reasoning: { effort: "low" },
      text: {
        verbosity: "low",
        format: {
          type: "json_schema",
          name: schemaName,
          strict: true,
          schema,
        },
      },
      max_output_tokens: maxOutputTokens,
    }),
  }).catch((err) => {
    throw connectionError(logPrefix, err);
  });

  if (!response.ok) {
    throw errorOf(logPrefix, response.status, await response.text().catch(() => ""));
  }

  const data = (await response.json().catch((err) => {
    throw connectionError(logPrefix, err);
  })) as OpenAIResponseBody;
  const outputText = extractOutputText(data);
  if (!outputText) {
    // A response cut off by max_output_tokens carries no output text — report it
    // as truncation rather than the misleading "empty".
    if (data.status === "incomplete") {
      console.error(`[${logPrefix}] Incomplete response`, data.incomplete_details?.reason);
      throw new ApiError(502, "The AI's answer was cut short. Try again.");
    }
    console.error(`[${logPrefix}] Missing output text`);
    throw new ApiError(502, AI_UNUSABLE);
  }

  try {
    return JSON.parse(outputText);
  } catch {
    console.error(`[${logPrefix}] Non-JSON response`);
    throw new ApiError(502, AI_FAILED);
  }
}
