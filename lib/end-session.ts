import { clerkErrorMessage } from "@/lib/clerk-errors";
import { isNetworkError } from "@/db/sync-engine";
import { withLimit } from "@/lib/with-limit";
import type { AuthState } from "@/lib/auth";

const ANSWER_LIMIT_MS = 10_000; // Clerk alone goes on trying for minutes
const NO_ANSWER =
  "The sign-in service did not answer, so you are still signed in. Check your connection and try again.";
const REFUSED = "The sign-in service did not answer as expected. Please try again.";

/**
 * Signs out for good, or fails with words for the user. On a phone without a connection Clerk
 * would end the session in the app only, and the next start would bring it back.
 */
export async function endSession({
  getToken,
  signOut,
}: Pick<AuthState, "getToken" | "signOut">): Promise<void> {
  // Null is how Clerk says that there is no connection. Any refusal is an answer too.
  const answer = await withLimit(getToken({ skipCache: true }), ANSWER_LIMIT_MS).catch((err) =>
    isNetworkError(err) ? null : "refused",
  );
  if (answer === null) throw new Error(NO_ANSWER);
  // Without a limit: one that gets through late must not have been called a failure.
  await signOut().catch((err) => {
    const reason = isNetworkError(err) ? NO_ANSWER : clerkErrorMessage(err, REFUSED);
    throw new Error(reason, { cause: err });
  });
}
