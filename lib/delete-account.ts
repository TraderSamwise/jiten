import { clerkErrorCode, NO_CONNECTION, SignInError } from "./clerk-errors";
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

/** Whoever asks has to show first that the account is theirs. The message is for where that cannot be done. */
export class OldSignInError extends SignInError {
  constructor(options?: ErrorOptions) {
    super(
      "For this you have to have signed in within the last few minutes. Please sign out, sign in again and then delete the account. Signing out clears nothing on this device.",
      options,
    );
  }
}

/** Shows that whoever holds the device is the owner of the account, which counts like a new sign-in. */
export interface OwnerCheck {
  /** Those that the account has, the better one first. */
  ways: ("password" | "code")[];
  /** Where a code goes, as far as it may be shown. */
  email: string;
  sendCode: () => Promise<void>;
  /** Ends well only if Clerk's server took the password or the code. */
  prove: (way: "password" | "code", secret: string) => Promise<void>;
}

export interface AccountDeletion {
  /**
   * Fails if the account cannot be deleted now. For before anything is done about its data. With an
   * `OldSignInError` it can be after `askOwner()`, which `hasProved` then tells of.
   */
  check: (hasProved?: boolean) => Promise<void>;
  askOwner: () => Promise<OwnerCheck>;
  /** Ends well only if the account is known to be gone. Nobody may sign out meanwhile. */
  run: () => Promise<void>;
}

interface Verification {
  status: string | null;
  supportedFirstFactors:
    | { strategy: string; emailAddressId?: string; safeIdentifier?: string }[]
    | null;
}

/** What this needs of Clerk, read anew each time as both change. */
interface ClerkState {
  readonly user?: { id: string; deleteSelfEnabled: boolean; delete: () => Promise<void> } | null;
  readonly session?: {
    getToken: (options: { skipCache: boolean }) => Promise<string | null>;
    startVerification: (params: { level: "first_factor" }) => Promise<Verification>;
    prepareFirstFactorVerification: (factor: {
      strategy: "email_code";
      emailAddressId: string;
    }) => Promise<Verification>;
    attemptFirstFactorVerification: (
      attempt:
        | { strategy: "password"; password: string }
        | { strategy: "email_code"; code: string },
    ) => Promise<Verification>;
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

/**
 * Whether the token says that the last sign-in is too old. Its claim `fva` has the minutes since
 * the first and the second factor were verified, -1 for none. In any other form it says nothing.
 * `askOwner()` renews the first only, and no account has a second that it could ask for.
 */
function isSignInOld(token: string, hasProved: boolean): boolean {
  const ages = claimsOf(token)?.fva;
  return (
    Array.isArray(ages) &&
    ages.length === 2 &&
    ages.every((age) => typeof age === "number") &&
    (hasProved ? ages[0] : Math.max(...ages)) > RECENT_MINUTES
  );
}

const SIGNED_OUT = "You are no longer signed in to this account.";

/** On a phone, or in a browser that is offline, a request that fails ends with nothing in it. */
async function verification(request: Promise<Verification>): Promise<Verification> {
  let isLate = false;
  const result = await withLimit(request, SESSION_LIMIT_MS, () => (isLate = true)).catch((err) => {
    if (isSessionGone(err)) throw new SignInError(SIGNED_OUT, { cause: err });
    throw isLate ? new SignInError(NO_CONNECTION, { cause: err }) : err;
  });
  if (!result.status) throw new SignInError(NO_CONNECTION);
  return result;
}

function refusal(err: unknown): unknown {
  const { errors } = err as { errors?: { code: string }[] };
  const wantsSignIn = errors?.some(({ code }) => code === "session_reverification_required");
  return wantsSignIn ? new OldSignInError({ cause: err }) : err;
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
    async check(hasProved = false) {
      if (!clerk.user?.deleteSelfEnabled) throw new Error("This account cannot be deleted here.");
      // The server refuses then, but only after the cloud was cleared.
      const token = await requireSession(
        clerk,
        userId,
        "You are no longer signed in to this account. If you deleted it before, try to sign in: if that is not possible, it is gone.",
      );
      if (isSignInOld(token, hasProved)) throw new OldSignInError();
    },

    async askOwner() {
      // Kept, so that what is proved is proved for this account, whoever signs in meanwhile.
      const { session, user } = clerk;
      if (!session || user?.id !== userId) throw new SignInError(SIGNED_OUT);
      const { supportedFirstFactors } = await verification(
        session.startVerification({ level: "first_factor" }),
      );
      const hasPassword = !!supportedFirstFactors?.some((f) => f.strategy === "password");
      const mail = supportedFirstFactors?.find((f) => f.strategy === "email_code");
      const ways: OwnerCheck["ways"] = [];
      if (hasPassword) ways.push("password");
      if (mail?.emailAddressId) ways.push("code");
      if (ways.length === 0) throw new OldSignInError();
      return {
        ways,
        email: mail?.safeIdentifier ?? "your email address",
        async sendCode() {
          const emailAddressId = mail?.emailAddressId ?? "";
          await verification(
            session.prepareFirstFactorVerification({ strategy: "email_code", emailAddressId }),
          );
        },
        async prove(way, secret) {
          const attempt =
            way === "password"
              ? ({ strategy: "password", password: secret } as const)
              : ({ strategy: "email_code", code: secret.trim() } as const);
          const { status } = await verification(
            session.attemptFirstFactorVerification(attempt),
          ).catch((err) => {
            if (clerkErrorCode(err) !== "form_password_incorrect") throw err;
            // Clerk's words for it point to the sign-in page.
            const orCode = ways.includes("code") ? ", or have a code sent" : "";
            throw new SignInError(`That password is not right. Try again${orCode}.`);
          });
          if (status !== "complete") throw new OldSignInError({ cause: status });
        },
      };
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
