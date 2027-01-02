import React, { useRef, useState } from "react";
import { View, type TextInput } from "react-native";
import { useSignUp } from "@clerk/clerk-expo";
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
import { Button } from "@/components/ui/button";
import { useAuthRequest } from "@/hooks/useAuthRequest";
import { answered, NOT_ENOUGH, NOT_LOADED, SignInError } from "@/lib/clerk-errors";
import { withClerk } from "@/lib/auth";
import { noteNothingElsewhere } from "@/lib/nothing-elsewhere";

function SignUpScreen() {
  const { signUp, setActive, isLoaded } = useSignUp();
  const router = useRouter();
  const { error, loading, run, clearError } = useAuthRequest();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [pendingVerification, setPendingVerification] = useState(false);
  const [code, setCode] = useState("");
  const [sent, setSent] = useState(0);
  const [isBack, setIsBack] = useState(false);
  const passwordRef = useRef<TextInput>(null);

  const handleSignUp = () =>
    run(async () => {
      if (!isLoaded) throw new SignInError(NOT_LOADED);
      await answered(signUp, (r) => r.create({ emailAddress: email.trim(), password }));
      await answered(signUp, (r) => r.prepareEmailAddressVerification({ strategy: "email_code" }));
      setSent(1);
      setPendingVerification(true);
    }, "Sign up failed");

  const handleVerify = () =>
    run(async () => {
      if (!isLoaded) throw new SignInError(NOT_LOADED);
      const result = await answered(signUp, (r) =>
        r.attemptEmailAddressVerification({ code: code.trim() }),
      );
      if (result.status !== "complete") throw new SignInError(NOT_ENOUGH, { cause: result.status });
      // First, as the sync begins with the session.
      if (result.createdUserId) await noteNothingElsewhere(result.createdUserId);
      await setActive({ session: result.createdSessionId });
    }, "Verification failed");

  const handleResendCode = () =>
    run(async () => {
      if (!isLoaded) throw new SignInError(NOT_LOADED);
      await answered(signUp, (r) => r.prepareEmailAddressVerification({ strategy: "email_code" }));
      setSent((n) => n + 1);
      setCode("");
    }, "Failed to resend code");

  function handleBack() {
    setIsBack(true);
    setPendingVerification(false);
    setCode("");
    clearError();
  }

  return (
    <AuthPage title="Create Account">
      {!pendingVerification ? (
        <>
          <ProviderButtons />

          <EmailField
            value={email}
            onChangeText={setEmail}
            autoFocus={isBack}
            returnKeyType="next"
            onSubmitEditing={() => passwordRef.current?.focus()}
            blurOnSubmit={false}
          />

          <PasswordField
            ref={passwordRef}
            value={password}
            onChangeText={setPassword}
            autoComplete="new-password"
            onSubmitEditing={handleSignUp}
          />

          {/* Clerk's bot check goes in here on the website, if someone has to do something for it. */}
          <View id="clerk-captcha" />

          <FormError error={error} />

          <Button
            label={loading ? "Creating account..." : "Sign Up"}
            onPress={handleSignUp}
            disabled={loading}
          />

          <Button
            className="mt-3"
            variant="ghost"
            label="Already have an account? Sign In"
            onPress={() => router.dismissTo("/sign-in")}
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
            label={loading ? "Verifying..." : "Verify Email"}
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
            label="Use a different email"
            onPress={handleBack}
          />
        </>
      )}
    </AuthPage>
  );
}

export default withClerk(SignUpScreen);
