import React, { useRef, useState } from "react";
import type { TextInput } from "react-native";
import { useSignIn } from "@clerk/clerk-expo";
import { useRouter } from "expo-router";
import { AuthPage } from "@/components/auth/AuthPage";
import {
  CodeField,
  CodeSent,
  EmailField,
  FormError,
  PasswordField,
} from "@/components/auth/fields";
import { ProviderButtons } from "@/components/auth/ProviderButtons";
import { ResetPassword } from "@/components/auth/ResetPassword";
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
import type { SignIn } from "@/lib/provider-sign-in";

function SignInScreen() {
  const { signIn, setActive, isLoaded } = useSignIn();
  const router = useRouter();
  const { error, loading, run, clearError } = useAuthRequest();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [step, setStep] = useState<"password" | "verification" | "reset">("password");
  const [code, setCode] = useState("");
  const [sent, setSent] = useState(0);
  const [startsIn, setStartsIn] = useState<"email" | "password">();
  const passwordRef = useRef<TextInput>(null);

  function goTo(next: typeof step) {
    setCode("");
    clearError();
    setStep(next);
  }

  function goBackToPassword(field: typeof startsIn) {
    setStartsIn(field);
    goTo("password");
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
      setSent(1);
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

  const handleReset = (result: SignIn) =>
    run(async () => {
      setPassword(""); // The old one, or a wrong one.
      try {
        await proceed(result);
      } catch (err) {
        goBackToPassword("password");
        const cause = clerkErrorMessage(err, "Please sign in with it.");
        throw new SignInError(`Your new password is set, but you are not signed in yet. ${cause}`);
      }
    }, "");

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
      setSent((n) => n + 1);
      setCode("");
    }, "Failed to resend code");

  return (
    <AuthPage title="Jiten" hasBack={step === "password"}>
      {step === "reset" ? (
        <ResetPassword
          email={email}
          onChangeEmail={setEmail}
          onReset={handleReset}
          onBack={() => goBackToPassword("email")}
        />
      ) : step === "password" ? (
        <>
          <ProviderButtons />

          <EmailField
            value={email}
            onChangeText={setEmail}
            autoComplete="username"
            autoFocus={startsIn === "email"}
            returnKeyType="next"
            onSubmitEditing={() => passwordRef.current?.focus()}
            blurOnSubmit={false}
          />

          <PasswordField
            ref={passwordRef}
            value={password}
            onChangeText={setPassword}
            autoComplete="current-password"
            autoFocus={startsIn === "password"}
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
          <CodeSent sent={sent}>
            {`We sent a ${sent > 1 ? "new" : "verification"} code to ${email}`}
          </CodeSent>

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
            onPress={() => goBackToPassword("email")}
          />
        </>
      )}
    </AuthPage>
  );
}

export default withClerk(SignInScreen);
