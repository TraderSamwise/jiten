import { clerkErrorMessage, NO_CONNECTION, SignInError } from "@/lib/clerk-errors";
import { isNetworkError } from "@/db/sync-engine";
import { withLimit } from "@/lib/with-limit";
import type { AuthState } from "@/lib/auth";

const LIMIT_MS = 10_000; // Clerk alone can go on trying for minutes

/**
 * Signs out for good, or fails with words for the user. On a phone without a connection Clerk
 * would end the session in the app only, and the next start would bring it back.
 */
export async function endSession({
  getToken,
  signOut,
}: Pick<AuthState, "getToken" | "signOut">): Promise<void> {
  try {
    const token = await withLimit(getToken({ skipCache: true }), LIMIT_MS).catch((err) => {
      if (isNetworkError(err)) throw err;
      return ""; // The session has ended already, or the server says why with the next request.
    });
    // This is how Clerk says that there is no connection.
    if (token === null) throw new SignInError(NO_CONNECTION);
    await withLimit(signOut(), LIMIT_MS);
  } catch (err) {
    const fallback = "The sign-in service did not answer as expected. Please try again.";
    throw new Error(isNetworkError(err) ? NO_CONNECTION : clerkErrorMessage(err, fallback), {
      cause: err,
    });
  }
}
