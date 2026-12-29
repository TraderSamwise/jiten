import { AiNotAllowedError } from "./ai-errors";

/** Clerk has no token for someone who is offline either, so this has to serve both. */
export const NO_ACCOUNT =
  "Sign in to use this. If you are signed in, check your internet connection and try again.";

/** What the account that is signed in said about sending text to OpenAI, see `AiConsent`. */
interface Consent {
  isAllowed: () => boolean;
  /** Asks the user. */
  ask: () => Promise<boolean>;
}

let current: Consent | null = null;

/** Returns what takes it back, for when the account goes. */
export function setAiConsent(consent: Consent): () => void {
  current = consent;
  return () => {
    if (current === consent) current = null;
  };
}

/** For right before sending, as the answer can have been taken back since it was given. */
export function assertAiAllowed(): void {
  if (!current?.isAllowed()) throw new AiNotAllowedError();
}

/** Ends well only once the user allows it, now or before. */
export async function requireAiConsent(): Promise<void> {
  if (!current) throw new Error(NO_ACCOUNT);
  if (!current.isAllowed() && !(await current.ask())) throw new AiNotAllowedError();
}
