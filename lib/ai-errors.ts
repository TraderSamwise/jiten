/**
 * Errors shared by every AI-backed feature. All are settled outcomes: the quota is already
 * spent, so a caller that retries pays twice for the same answer, or the user said no.
 */

/** What the user reads, from the server or, if that is silent too, from the app. */
export const AI_TOO_SLOW = "The AI took too long to answer. Try again in a moment.";
export const AI_UNUSABLE = "The AI sent back no usable answer. Try again.";

/** The daily AI quota is spent — stop generating, don't retry. */
export class AiQuotaError extends Error {
  readonly code = "quota_exceeded";
  readonly name = "AiQuotaError";
}

/** The request was answered, but nothing it returned was usable. */
export class AiUnusableResponseError extends Error {
  readonly code = "unusable_response";
  readonly name = "AiUnusableResponseError";
}

/** The user has not allowed text to go to the AI, so nothing was sent. */
export class AiNotAllowedError extends Error {
  readonly name = "AiNotAllowedError";
  constructor() {
    super("AI features are off, so nothing was sent. Try again to allow them.");
  }
}

/** True for outcomes that a retry cannot improve. */
export function isSettledAiFailure(err: unknown): boolean {
  return (
    err instanceof AiQuotaError ||
    err instanceof AiUnusableResponseError ||
    err instanceof AiNotAllowedError
  );
}
