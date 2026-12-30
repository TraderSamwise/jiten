import React, { useEffect, useRef } from "react";
import { View } from "react-native";
import { useRouter } from "expo-router";
import { FormError } from "@/components/auth/fields";
import { Button } from "@/components/ui/button";
import { Text } from "@/components/ui/text";
import { useProviderSignIn } from "@/hooks/useProviderSignIn";
import { withClerk } from "@/lib/auth";

/** Where Apple and Google send the browser back to. The root layout leaves it once signed in. */
function SsoCallbackScreen() {
  const { signIn, error, run, openSession } = useProviderSignIn();
  const router = useRouter();
  const hasStarted = useRef(false);

  useEffect(() => {
    if (!signIn || hasStarted.current) return;
    hasStarted.current = true;
    run(async () => {
      // Without a status nobody asked a provider: the page was opened by its address.
      if (!signIn.status || !(await openSession())) router.replace("/sign-in");
    }, "Sign in failed");
  }, [signIn]);

  return (
    <View className="flex-1 justify-center px-8 bg-background">
      {error ? (
        <>
          <FormError error={error} />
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
