type ClerkError = {
  code?: string;
  longMessage?: string;
  long_message?: string;
  message?: string;
};

/** Its message is for the user. */
export class SignInError extends Error {}

/** Without a connection at the start, Clerk may not load at all until the next one. */
export const NOT_LOADED =
  "The sign-in service has not loaded yet. Check your connection and try again. If that does not help, close Jiten and open it again.";
export const NO_CONNECTION =
  "The sign-in service could not be reached. Check your connection and try again.";
export const WRONG_CODE =
  "That code is not right. Check that it is the one from the latest email, or have a new one sent.";
/** After a code that was right, for a step that the pages do not have. */
export const NOT_ENOUGH =
  "Your code was right, but the sign-in service asks for something that Jiten cannot do yet. Please write to us: the address is on the support page.";
const TOO_MANY_TRIES = "There were too many tries. Please wait a few minutes and try again.";

const SENTENCES: Record<string, string> = {
  form_code_incorrect: WRONG_CODE,
  verification_expired: "That code has expired. Please have a new one sent.",
  verification_failed: "There were too many wrong codes. Please have a new one sent.",
  too_many_requests: TOO_MANY_TRIES,
  verification_code_too_many_requests: TOO_MANY_TRIES,
  verification_code_rate_limit_exceeded: TOO_MANY_TRIES,
};

const firstError = (err: unknown) => (err as { errors?: ClerkError[] } | null)?.errors?.[0];

export const clerkErrorCode = (err: unknown) => firstError(err)?.code;

export function clerkErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof SignInError) return err.message;
  const first = firstError(err);
  if (first)
    return (
      SENTENCES[first.code ?? ""] ??
      first.longMessage ??
      first.long_message ??
      first.message ??
      fallback
    );
  // Clerk has no code for this.
  if (err instanceof Error && /Network error/.test(err.message)) return NO_CONNECTION;
  return fallback;
}

/** Made anew from every answer of Clerk's, also from one that changes nothing. */
interface FromAnswer {
  firstFactorVerification?: object;
  verifications?: object;
}

/**
 * Sends a request of Clerk's `signIn` or `signUp`. On a phone, or in a browser that is offline,
 * one that does not get through ends without an error, and leaves the resource as it was.
 */
export async function answered<T extends FromAnswer>(
  resource: T,
  request: (resource: T) => Promise<T>,
): Promise<T> {
  const part = (r: T) => r.firstFactorVerification ?? r.verifications;
  const before = part(resource);
  const result = await request(resource);
  if (part(result) === before) throw new SignInError(NO_CONNECTION);
  return result;
}
