import React, { useEffect, useRef } from "react";
import { View } from "react-native";
import { useRouter } from "expo-router";
import { FormError } from "@/components/auth/fields";
import { Button } from "@/components/ui/button";
import { Text } from "@/components/ui/text";
import { useProviderSignIn } from "@/hooks/useProviderSignIn";
import { useAuth, useIsAccountConfirmed, withClerk } from "@/lib/auth";
import { NOT_LOADED, SignInError } from "@/lib/clerk-errors";

const NO_ANSWER = "The sign-in did not go through. Check your connection and try again.";

/** Where Apple and Google send the browser back to. The root layout leaves it once signed in. */
function SsoCallbackScreen() {
  const { signIn, error, run, openSession } = useProviderSignIn();
  const { isSignedIn } = useAuth();
  const isConfirmed = useIsAccountConfirmed();
  const router = useRouter();
  const hasStarted = useRef(false);

  useEffect(() => {
    // Once signed in, this page is mounted anew like all others, and has nothing left to do.
    if (!signIn || isSignedIn || hasStarted.current) return;
    hasStarted.current = true;
    run(async () => {
      if (signIn.status && (await openSession())) return;
      // Without a status nobody asked a provider, or Clerk's server has not said what came of it.
      if (!signIn.status && !isConfirmed) throw new SignInError(NO_ANSWER);
      // Not in the effect: before there are pages, expo-router would mount the whole app anew.
      await new Promise((resolve) => setTimeout(resolve));
      router.replace("/sign-in");
    }, "Sign in failed");
  }, [signIn]);

  // The pages only come before Clerk has loaded if that takes too long.
  const message = error || (signIn ? "" : NOT_LOADED);
  return (
    <View className="flex-1 justify-center px-8 bg-background">
      {message ? (
        <>
          <FormError error={message} />
          <Button label="Back to Sign In" onPress={() => router.replace("/sign-in")} />
        </>
      ) : (
        <Text className="text-muted-foreground text-center">Signing in...</Text>
      )}
      {/* A first sign-in makes an account, and Clerk's bot check then shows itself in here. */}
      <View id="clerk-captcha" />
    </View>
  );
}

export default withClerk(SsoCallbackScreen);
