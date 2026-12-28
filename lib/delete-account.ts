import { withLimit } from "./with-limit";

/** The device's other writes wait for this request, see `deleteWholeAccount()`. */
const DELETE_LIMIT_MS = 30_000;
const SESSION_LIMIT_MS = 10_000; // Clerk alone goes on trying for minutes

/** Nobody can say whether the account still exists. The message says what the user can do. */
export class UnclearAccountError extends Error {}

export interface AccountDeletion {
  /** Fails if the account cannot be deleted now. For before anything is done about its data. */
  check: () => Promise<void>;
  /** Ends well only if the account is known to be gone. */
  run: () => Promise<void>;
}

/** What this needs of Clerk, read anew each time as both change. */
interface ClerkState {
  readonly user?: { id: string; deleteSelfEnabled: boolean; delete: () => Promise<void> } | null;
  readonly session?: {
    getToken: (options: { skipCache: boolean }) => Promise<string | null>;
  } | null;
}

const statusOf = (err: unknown) => (err as { status?: number } | null)?.status ?? 0;
const isSessionGone = (err: unknown) => [401, 404].includes(statusOf(err));

/** From Clerk's server, as its own copy stays good for a minute after the account is gone. */
const askForToken = async ({ session }: ClerkState) =>
  session ? withLimit(session.getToken({ skipCache: true }), SESSION_LIMIT_MS) : null;

function refusal(err: unknown): unknown {
  const { errors } = err as { errors?: { code: string }[] };
  if (!errors?.some(({ code }) => code === "session_reverification_required")) return err;
  return new Error(
    "For this you have to have signed in within the last few minutes. Please sign out, sign in again and then delete the account.",
    { cause: err },
  );
}

export function accountDeletion(clerk: ClerkState): AccountDeletion {
  return {
    async check() {
      if (!clerk.user?.deleteSelfEnabled) throw new Error("This account cannot be deleted here.");
      let token: string | null;
      try {
        token = await askForToken(clerk);
      } catch (err) {
        if (isSessionGone(err))
          throw new UnclearAccountError(
            "You are no longer signed in to this account. If you deleted it before, it is gone. Delete Data clears what is left on this device.",
            { cause: err },
          );
        throw new Error("The sign-in service did not answer.", { cause: err });
      }
      // This is how Clerk says that there is no connection.
      if (!token) throw new Error("There is no connection to the sign-in service.");
    },

    async run() {
      const { user } = clerk;
      if (!user) throw new Error("You are not signed in.");
      try {
        await withLimit(user.delete(), DELETE_LIMIT_MS);
      } catch (err) {
        const status = statusOf(err);
        if (status >= 400 && status < 500 && !isSessionGone(err)) throw refusal(err);
      }
      // Clerk calls it a success too if the request failed on a phone, or in an offline browser.
      if (clerk.user?.id !== user.id) return;
      try {
        await askForToken(clerk);
      } catch (err) {
        if (isSessionGone(err)) return;
      }
      throw new UnclearAccountError(
        "There was no clear answer, so your account may or may not have been deleted. Your data is no longer in the cloud, but it is still on this device.\n\nPlease try again in a few minutes. If you are signed out by then, the account is gone, and Delete Data clears what is left here. If you keep the account, your data is uploaded again.",
      );
    },
  };
}
