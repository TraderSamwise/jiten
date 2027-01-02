import { Platform } from "react-native";
import type { useSignIn, useSignUp } from "@clerk/clerk-expo";
import {
  answered,
  clerkErrorCode,
  clerkErrorMessage,
  NO_CONNECTION,
  SignInError,
} from "@/lib/clerk-errors";
import { env } from "@/lib/env";
import { isNativeModuleAvailable } from "@/lib/native-guard";
import { noteNothingElsewhere } from "@/lib/nothing-elsewhere";

export type Provider = "apple" | "google";
export type SignIn = NonNullable<ReturnType<typeof useSignIn>["signIn"]>;
type SignUp = NonNullable<ReturnType<typeof useSignUp>["signUp"]>;

export const PROVIDER_NAMES: Record<Provider, string> = { apple: "Apple", google: "Google" };

/** Where the browser sheet comes back to. Clerk's list of allowed addresses has to have it. */
const APP_CALLBACK = "jiten://sso-callback";

/**
 * Those that are set up. On a phone only with Apple's sheet, which older builds lack although
 * this code can reach them over the air. Nor Google alone there: the App Store wants both.
 */
export function offeredProviders(): Provider[] {
  const isWeb = Platform.OS === "web";
  const hasAppleSheet = Platform.OS === "ios" && isNativeModuleAvailable("ExpoAppleAuthentication");
  if (!isWeb && !hasAppleSheet) return [];
  const providers: Provider[] = [];
  if (env.APPLE_SIGN_IN) providers.push("apple");
  if (env.GOOGLE_SIGN_IN && (isWeb || env.APPLE_SIGN_IN)) providers.push("google");
  return providers;
}

/** Whether accounts can be without a password, also where this device offers no button. */
export const canLackPassword = () => env.APPLE_SIGN_IN || env.GOOGLE_SIGN_IN;

/** Null if the user closed Apple's sheet. */
async function askApple(signIn: SignIn): Promise<SignIn | null> {
  // Not at the top, as an older build has nothing behind it.
  const Apple = await import("expo-apple-authentication");
  const { randomUUID } = await import("expo-crypto");
  let token: string | null;
  try {
    const credential = await Apple.signInAsync({
      requestedScopes: [Apple.AppleAuthenticationScope.EMAIL],
      nonce: randomUUID(), // Clerk takes a token once, and tells one from another by this.
    });
    token = credential.identityToken;
  } catch (err) {
    if ((err as { code?: string }).code === "ERR_REQUEST_CANCELED") return null;
    throw new SignInError(
      "Apple could not sign you in. Check your connection, and in the Settings app that this device is signed in to your Apple Account. Then try again.",
      { cause: err },
    );
  }
  if (!token) throw new Error("Apple gave no token");
  const proof = token;
  return answered(signIn, (r) => r.create({ strategy: "oauth_token_apple", token: proof }));
}

/** In the browser sheet of the system. Null if the user closed it. */
async function askInBrowserSheet(signIn: SignIn, provider: Provider): Promise<SignIn | null> {
  const { openAuthSessionAsync } = await import("expo-web-browser");
  await answered(signIn, (r) =>
    r.create({ strategy: `oauth_${provider}`, redirectUrl: APP_CALLBACK }),
  );
  const page = signIn.firstFactorVerification.externalVerificationRedirectURL;
  if (!page) throw new Error("Clerk gave no address to sign in at");
  const result = await openAuthSessionAsync(page.toString(), APP_CALLBACK);
  if (result.type !== "success") return null;
  const rotatingTokenNonce = new URL(result.url).searchParams.get("rotating_token_nonce") ?? "";
  return answered(signIn, (r) => r.reload({ rotatingTokenNonce }));
}

/** The page is left for the provider's, and `/sso-callback` goes on from there. */
async function leaveForProvider(signIn: SignIn, provider: Provider): Promise<null> {
  const { firstFactorVerification } = signIn;
  const { origin } = window.location;
  try {
    await signIn.authenticateWithRedirect({
      strategy: `oauth_${provider}`,
      redirectUrl: `${origin}/sso-callback`,
      redirectUrlComplete: `${origin}/`,
    });
  } catch (err) {
    // Clerk then fails over the answer that it did not get.
    const hasAnswer =
      clerkErrorCode(err) || signIn.firstFactorVerification !== firstFactorVerification;
    throw hasAnswer ? err : new SignInError(NO_CONNECTION, { cause: err });
  }
  return null;
}

/** Null if the user changed their mind, or the page is about to be left. */
export function askProvider(signIn: SignIn, provider: Provider): Promise<SignIn | null> {
  if (Platform.OS === "web") return leaveForProvider(signIn, provider);
  return provider === "apple" ? askApple(signIn) : askInBrowserSheet(signIn, provider);
}

/**
 * The session to open once the provider has answered. Makes the account if there is none yet.
 * Null if the user refused at the provider.
 */
export async function sessionFromProvider(signIn: SignIn, signUp: SignUp): Promise<string | null> {
  if (signIn.status === "complete") return signIn.createdSessionId;
  if (signIn.status === "needs_second_factor")
    throw new SignInError(
      "Your account asks for a second step, which Jiten cannot do after this sign-in. If your account has a password, please sign in with your email address and that.",
    );
  const { status, error } = signIn.firstFactorVerification;
  if (status === "transferable") {
    const account = await answered(signUp, (r) => r.create({ transfer: true }));
    if (account.status === "complete") {
      // As after a sign-up: before the session, as the sync begins with that.
      if (account.createdUserId) await noteNothingElsewhere(account.createdUserId);
      return account.createdSessionId;
    }
    throw new SignInError(
      "Something that an account needs did not come with this sign-in. Please sign up with your email address and a password.",
    );
  }
  if (error?.code === "oauth_access_denied") return null;
  if (error) throw new SignInError(clerkErrorMessage({ errors: [error] }, "Sign in failed"));
  // Clerk wants to be sure whose the account with this address is.
  if (["needs_first_factor", "needs_new_password"].includes(signIn.status ?? ""))
    throw new SignInError(
      "There is already an account with this email address. Please sign in with the address and your password, or choose “Forgot password?” on the sign-in page.",
    );
  throw new Error(`Clerk wants something else: ${signIn.status}, ${status}`);
}
