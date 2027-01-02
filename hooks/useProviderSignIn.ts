import { useSignIn, useSignUp } from "@clerk/clerk-expo";
import { useAuthRequest } from "@/hooks/useAuthRequest";
import { NOT_LOADED, SignInError } from "@/lib/clerk-errors";
import {
  askProvider,
  PROVIDER_NAMES,
  sessionFromProvider,
  type Provider,
} from "@/lib/provider-sign-in";

/** Signs in with Apple or Google, which makes the account if it is the first time. */
export function useProviderSignIn() {
  const { signIn, setActive, isLoaded } = useSignIn();
  const { signUp } = useSignUp();
  const { error, loading, run } = useAuthRequest();

  /** For what a provider has already answered. False if the user refused there. */
  async function openSession(answer = signIn): Promise<boolean> {
    if (!isLoaded || !signUp || !answer) throw new SignInError(NOT_LOADED);
    const session = await sessionFromProvider(answer, signUp);
    if (session) await setActive({ session });
    return !!session;
  }

  const signInWith = (provider: Provider) =>
    run(async () => {
      if (!isLoaded) throw new SignInError(NOT_LOADED);
      const answer = await askProvider(signIn, provider);
      if (answer) await openSession(answer);
    }, `Sign in with ${PROVIDER_NAMES[provider]} failed`);

  return { signIn, error, loading, run, signInWith, openSession };
}
