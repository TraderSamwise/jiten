type ClerkError = {
  code?: string;
  longMessage?: string;
  long_message?: string;
  message?: string;
  meta?: { paramName?: string };
};

/** Its message is for the user. */
export class SignInError extends Error {}

/** Without a connection at the start, Clerk may not load at all until the next one. */
export const NOT_LOADED =
  "The sign-in service has not loaded yet. Check your connection and try again. If that does not help, close Jiten and open it again.";
export const NO_CONNECTION =
  "The sign-in service could not be reached. Check your connection and try again.";
export const NO_EMAIL = "Please enter your email address.";
const INVALID_EMAIL = "That email address is not valid. Please check how it is written.";
export const NO_CODE = "Please enter the code.";
export const WRONG_CODE =
  "That code is not right. Check that it is the one from the latest email, or have a new one sent.";
/** After a code that was right, for a step that the pages do not have. */
export const NOT_ENOUGH =
  "Your code was right, but the sign-in service asks for something that Jiten cannot do yet. Please write to us: the address is on the support page.";
/** The same after a password. */
export const NOT_ENOUGH_YET =
  "Your password was right, but the sign-in service asks for something that Jiten cannot do yet. Please write to us: the address is on the support page.";
const TOO_MANY_TRIES = "There were too many tries. Please wait a few minutes and try again.";

const NO_PASSWORD =
  "This account cannot sign in with a password. Please write to us: the address is on the support page.";
const OUTDATED = "This has taken too long and has to be started again. Please go back.";
const BOT_CHECK =
  "The check that you are not a robot did not work. Please reload the page and try again.";

/** What Clerk calls a field of the forms, and what is said if it is empty or not in the right form. */
const FIELDS: Record<string, { empty: string; invalid?: string }> = {
  identifier: { empty: NO_EMAIL, invalid: INVALID_EMAIL },
  email_address: { empty: NO_EMAIL, invalid: INVALID_EMAIL },
  password: { empty: "Please enter your password." },
  code: { empty: NO_CODE, invalid: WRONG_CODE },
};

/** For what Clerk says in words of its own, or with the name of a parameter. The rest can be read. */
const SENTENCES: Record<string, string> = {
  form_password_incorrect:
    'That password is not right. Try again, or tap "Forgot password?" to choose a new one.',
  form_identifier_not_found:
    "There is no account with this email address. Check how it is written, or sign up.",
  form_code_incorrect: WRONG_CODE,
  verification_expired: "That code has expired. Please have a new one sent.",
  verification_failed: "There were too many wrong codes. Please have a new one sent.",
  too_many_requests: TOO_MANY_TRIES,
  verification_code_too_many_requests: TOO_MANY_TRIES,
  verification_code_rate_limit_exceeded: TOO_MANY_TRIES,
  signup_rate_limit_exceeded: TOO_MANY_TRIES,
  strategy_for_user_invalid: NO_PASSWORD,
  no_password_set: NO_PASSWORD,
  resource_not_found: OUTDATED,
  sign_up_outdated_verification: OUTDATED,
  captcha_invalid: BOT_CHECK,
  captcha_missing_token: BOT_CHECK,
  captcha_unavailable: BOT_CHECK,
  captcha_client_attempts_exceeded: BOT_CHECK,
  session_exists: "You are signed in already.",
};

const firstError = (err: unknown) => (err as { errors?: ClerkError[] } | null)?.errors?.[0];

/** Of a field that Clerk does not take as it is. */
function fieldSentence({ code, meta, longMessage }: ClerkError): string | undefined {
  // By its words if it does not name the field: "Identifier is invalid."
  const isEmail = /^(identifier|email)/i.test(longMessage ?? "");
  const field = FIELDS[meta?.paramName ?? (isEmail ? "identifier" : "")];
  if (code === "form_param_format_invalid") return field?.invalid;
  if (code === "form_param_nil" || code === "form_conditional_param_missing") return field?.empty;
}

export const clerkErrorCode = (err: unknown) => firstError(err)?.code;

export function clerkErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof SignInError) return err.message;
  const first = firstError(err);
  if (first)
    return (
      SENTENCES[first.code ?? ""] ??
      fieldSentence(first) ??
      first.longMessage ??
      first.long_message ??
      first.message ??
      fallback
    );
  // What clerk-js finds itself comes without the server's list.
  const own = SENTENCES[(err as { code?: string } | null)?.code ?? ""];
  if (own) return own;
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
