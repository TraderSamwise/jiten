import { claimsOf } from "./token-claims";
import { signOutsSoFar } from "./turso-token";
import { withLimit } from "./with-limit";

/** The device's other writes wait for this request, see `deleteWholeAccount()`. */
const DELETE_LIMIT_MS = 30_000;
const SESSION_LIMIT_MS = 10_000; // Clerk alone goes on trying for minutes
/** Clerk's server allows up to 10 minutes, and removing the data from the cloud takes some. */
const RECENT_MINUTES = 5;

/** Nobody can say whether the account still exists. The message says what the user can do. */
export class UnclearAccountError extends Error {}

export interface AccountDeletion {
  /** Fails if the account cannot be deleted now. For before anything is done about its data. */
  check: () => Promise<void>;
  /** Ends well only if the account is known to be gone. Nobody may sign out meanwhile. */
  run: () => Promise<void>;
}

/** What this needs of Clerk, read anew each time as both change. */
interface ClerkState {
  readonly user?: { id: string; deleteSelfEnabled: boolean; delete: () => Promise<void> } | null;
  readonly session?: {
    getToken: (options: { skipCache: boolean }) => Promise<string | null>;
  } | null;
  setActive: (state: { session: null }) => Promise<void>;
}

const statusOf = (err: unknown) => (err as { status?: number } | null)?.status ?? 0;
/** The server has no such session, as it ended elsewhere or its account is deleted. */
export const isSessionGone = (err: unknown) => [401, 404].includes(statusOf(err));

/** From Clerk's server, as its own copy stays good for a minute after the account is gone. */
const askForToken = async ({ session }: ClerkState) =>
  session ? withLimit(session.getToken({ skipCache: true }), SESSION_LIMIT_MS) : null;

async function requireSession(
  clerk: ClerkState,
  userId: string,
  endedMessage: string,
): Promise<string> {
  let token: string | null;
  try {
    token = await askForToken(clerk);
  } catch (err) {
    if (isSessionGone(err)) throw new UnclearAccountError(endedMessage, { cause: err });
    throw new Error("The sign-in service did not answer.", { cause: err });
  }
  // This is how Clerk says that there is no connection.
  if (!token) throw new Error("There is no connection to the sign-in service.");
  // Goes on only for the account that it was asked for. One that cannot be read is the server's to judge.
  // Clerk sends what follows for whoever is signed in by now, so that is looked at last.
  if ((claimsOf(token)?.sub ?? userId) !== userId || clerk.user?.id !== userId)
    throw new UnclearAccountError(endedMessage);
  return token;
}

const signInFirst = (cause?: unknown) =>
  new Error(
    "For this you have to have signed in within the last few minutes. Please sign out, sign in again and then delete the account. Signing out clears nothing on this device.",
    { cause },
  );

/**
 * Whether the token says that the last sign-in is too old. Its claim `fva` has the minutes since
 * the first and the second factor were verified, -1 for none. In any other form it says nothing.
 */
function isSignInOld(token: string): boolean {
  const ages = claimsOf(token)?.fva;
  return (
    Array.isArray(ages) &&
    ages.length === 2 &&
    ages.every((age) => typeof age === "number") &&
    Math.max(...ages) > RECENT_MINUTES
  );
}

function refusal(err: unknown): unknown {
  const { errors } = err as { errors?: { code: string }[] };
  const wantsSignIn = errors?.some(({ code }) => code === "session_reverification_required");
  return wantsSignIn ? signInFirst(err) : err;
}

/** For when `delete()` has ended without an error, and there was a session just before. */
async function isGone(clerk: ClerkState, userId: string): Promise<boolean> {
  if (clerk.user?.id !== userId) return true;
  // Clerk's answer need not say who is still signed in.
  return askForToken(clerk).then(() => false, isSessionGone);
}

/** Of this account only, whoever is signed in by the time it goes on. */
export function accountDeletion(clerk: ClerkState, userId: string): AccountDeletion {
  return {
    async check() {
      if (!clerk.user?.deleteSelfEnabled) throw new Error("This account cannot be deleted here.");
      // The server refuses then, but only after the cloud was cleared.
      const token = await requireSession(
        clerk,
        userId,
        "You are no longer signed in to this account. If you deleted it before, try to sign in: if that is not possible, it is gone.",
      );
      if (isSignInOld(token)) throw signInFirst();
    },

    async run() {
      const { user } = clerk;
      if (!user) throw new Error("You are not signed in.");
      const signOuts = signOutsSoFar();
      // Or a session that has ended already would look like a deleted account.
      await requireSession(
        clerk,
        userId,
        "You are no longer signed in to this account, so it was not deleted now. Your data may no longer be in the cloud, but it is still on this device.\n\nPlease sign in again, and it is uploaded if it is missing there. If that is not possible, the account is gone.",
      );
      let hasFailed = false;
      try {
        await withLimit(user.delete(), DELETE_LIMIT_MS);
      } catch (err) {
        const status = statusOf(err);
        if (status >= 400 && status < 500 && !isSessionGone(err)) throw refusal(err);
        hasFailed = true;
      }
      // Without an error it can have failed too: on a phone, or in a browser that is offline,
      // Clerk says nothing of a request that did not get through.
      if (!hasFailed && (await isGone(clerk, userId)) && signOutsSoFar() === signOuts) {
        // Clerk need not have noticed, and the app would go on showing the account.
        if (clerk.user)
          await withLimit(clerk.setActive({ session: null }), SESSION_LIMIT_MS).catch((err) =>
            console.warn("[Account] Clerk could not end the session:", err),
          );
        return;
      }
      throw new UnclearAccountError(
        "There was no clear answer, so your account may or may not have been deleted. Your data may no longer be in the cloud, but it is still on this device.\n\nPlease try again in a few minutes. If you are signed out by then, try to sign in: if that is not possible, the account is gone. If you keep the account, your data is uploaded if it is missing there.",
      );
    },
  };
}
