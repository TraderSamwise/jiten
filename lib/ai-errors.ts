/**
 * Errors shared by every AI-backed feature. All are settled outcomes: the quota is already
 * spent, so a caller that retries pays twice for the same answer, the user said no, or the
 * AI is not to be had for now.
 */

/** What the user reads, from the server or, if that is silent too, from the app. */
export const AI_TOO_SLOW = "The AI took too long to answer. Try again in a moment.";
export const AI_UNUSABLE = "The AI sent back no usable answer. Try again.";
export const REST_WORKS = "Everything else works as usual.";
export const AI_USED_UP = `The AI is used up for now. ${REST_WORKS}`;
export const AI_UNAVAILABLE = `The AI is not available at the moment. ${REST_WORKS}`;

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

/** The AI answers nobody for now, and trying again soon does not help. */
export class AiUnavailableError extends Error {
  readonly code = "ai_unavailable";
  readonly name = "AiUnavailableError";
}

/** The sign-in was not confirmed in time, as without a connection. Another try would only wait as long. */
export class AiUnreachableError extends Error {
  readonly name = "AiUnreachableError";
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
    err instanceof AiUnavailableError ||
    err instanceof AiUnreachableError ||
    err instanceof AiNotAllowedError
  );
}
