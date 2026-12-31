import React, { useRef, useState } from "react";
import { View, type TextInput, KeyboardAvoidingView, Platform } from "react-native";
import { useSignIn } from "@clerk/clerk-expo";
import { useRouter } from "expo-router";
import { CodeField, EmailField, FormError, PasswordField } from "@/components/auth/fields";
import { ResetPassword, type SignIn } from "@/components/auth/ResetPassword";
import { PageLinks } from "@/components/PageLinks";
import { AnnouncedText } from "@/components/ui/announced-text";
import { Text } from "@/components/ui/text";
import { Button } from "@/components/ui/button";
import { useAuthRequest } from "@/hooks/useAuthRequest";
import {
  answered,
  clerkErrorCode,
  clerkErrorMessage,
  NOT_ENOUGH,
  NOT_ENOUGH_YET,
  NOT_LOADED,
  SignInError,
} from "@/lib/clerk-errors";
import { withClerk } from "@/lib/auth";
import { useSafeGoBack } from "@/lib/navigation";

function SignInScreen() {
  const { signIn, setActive, isLoaded } = useSignIn();
  const router = useRouter();
  const goBack = useSafeGoBack("/dictionary");
  const { error, loading, run, clearError } = useAuthRequest();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [step, setStep] = useState<"password" | "verification" | "reset">("password");
  const [code, setCode] = useState("");
  const passwordRef = useRef<TextInput>(null);

  function goTo(next: typeof step) {
    setCode("");
    clearError();
    setStep(next);
  }

  /** Goes on from Clerk's answer to a password that was right, or that was just set. */
  async function proceed(result: SignIn) {
    if (!isLoaded) throw new SignInError(NOT_LOADED);
    if (result.status === "complete") {
      await setActive({ session: result.createdSessionId });
    } else if (
      result.status === "needs_second_factor" ||
      (result.status as string) === "needs_client_trust"
    ) {
      // Client trust (new device) or MFA — send email verification code
      await answered(result, (r) => r.prepareSecondFactor({ strategy: "email_code" })).catch(
        (err) => {
          // The account has another second factor, such as an app for codes.
          if (clerkErrorCode(err) !== "strategy_for_user_invalid") throw err;
          throw new SignInError(NOT_ENOUGH_YET);
        },
      );
      goTo("verification");
    } else {
      throw new Error(`Clerk wants something else: ${result.status}`);
    }
  }

  const handleSignIn = () =>
    run(async () => {
      if (!isLoaded) throw new SignInError(NOT_LOADED);
      await proceed(
        await answered(signIn, (r) => r.create({ identifier: email.trim(), password })),
      );
    }, "Sign in failed");

  function handleReset(result: SignIn) {
    setPassword(""); // The old one, or a wrong one.
    goTo("password");
    run(async () => {
      try {
        await proceed(result);
      } catch (err) {
        const cause = clerkErrorMessage(err, "Please sign in with it.");
        throw new SignInError(`Your new password is set, but you are not signed in yet. ${cause}`);
      }
    }, "");
  }

  const handleVerify = () =>
    run(async () => {
      if (!isLoaded) throw new SignInError(NOT_LOADED);
      const result = await answered(signIn, (r) =>
        r.attemptSecondFactor({ strategy: "email_code", code: code.trim() }),
      );
      if (result.status !== "complete") throw new SignInError(NOT_ENOUGH, { cause: result.status });
      await setActive({ session: result.createdSessionId });
    }, "Verification failed");

  const handleResendCode = () =>
    run(async () => {
      if (!isLoaded) throw new SignInError(NOT_LOADED);
      await answered(signIn, (r) => r.prepareSecondFactor({ strategy: "email_code" }));
      setCode("");
    }, "Failed to resend code");

  return (
    <KeyboardAvoidingView
      className="flex-1 bg-background"
      behavior={Platform.OS === "ios" ? "padding" : "height"}
    >
      <View className="flex-1 justify-center px-8">
        <Text className="text-3xl font-bold text-foreground text-center mb-8">Jiten</Text>

        {step === "reset" ? (
          <ResetPassword
            email={email}
            onChangeEmail={setEmail}
            onReset={handleReset}
            onBack={() => goTo("password")}
          />
        ) : step === "password" ? (
          <>
            <EmailField
              value={email}
              onChangeText={setEmail}
              returnKeyType="next"
              onSubmitEditing={() => passwordRef.current?.focus()}
              blurOnSubmit={false}
            />

            <PasswordField
              ref={passwordRef}
              value={password}
              onChangeText={setPassword}
              textContentType="password"
              onSubmitEditing={handleSignIn}
            />

            <FormError error={error} />

            <Button
              label={loading ? "Signing in..." : "Sign In"}
              onPress={handleSignIn}
              disabled={loading}
            />

            <Button
              className="mt-3"
              variant="ghost"
              label="Forgot password?"
              onPress={() => goTo("reset")}
              disabled={loading}
            />

            <Button
              variant="ghost"
              label="Don't have an account? Sign Up"
              onPress={() => router.push("/sign-up")}
            />
          </>
        ) : (
          <>
            <AnnouncedText className="text-muted-foreground text-center mb-4">
              {`We sent a verification code to ${email}`}
            </AnnouncedText>

            <CodeField value={code} onChangeText={setCode} onSubmitEditing={handleVerify} />

            <FormError error={error} />

            <Button
              label={loading ? "Verifying..." : "Verify"}
              onPress={handleVerify}
              disabled={loading}
            />

            <Button
              className="mt-2"
              variant="ghost"
              label="Resend code"
              onPress={handleResendCode}
              disabled={loading}
            />

            <Button
              className="mt-1"
              variant="ghost"
              label="Back to Sign In"
              onPress={() => goTo("password")}
            />
          </>
        )}

        <Button className="mt-3" variant="ghost" label="Back" onPress={goBack} />
        <PageLinks className="mt-6 justify-center" />
      </View>
    </KeyboardAvoidingView>
  );
}

export default withClerk(SignInScreen);
