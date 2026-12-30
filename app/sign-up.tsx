import React, { useRef, useState } from "react";
import { View, type TextInput, KeyboardAvoidingView, Platform } from "react-native";
import { useSignUp } from "@clerk/clerk-expo";
import { useRouter } from "expo-router";
import { CodeField, EmailField, FormError, PasswordField } from "@/components/auth/fields";
import { ProviderButtons } from "@/components/auth/ProviderButtons";
import { PageLinks } from "@/components/PageLinks";
import { AnnouncedText } from "@/components/ui/announced-text";
import { Text } from "@/components/ui/text";
import { Button } from "@/components/ui/button";
import {
  answered,
  clerkErrorMessage,
  NOT_ENOUGH,
  NOT_LOADED,
  SignInError,
} from "@/lib/clerk-errors";
import { withClerk } from "@/lib/auth";
import { useSafeGoBack } from "@/lib/navigation";

function SignUpScreen() {
  const { signUp, setActive, isLoaded } = useSignUp();
  const router = useRouter();
  const goBack = useSafeGoBack("/dictionary");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [pendingVerification, setPendingVerification] = useState(false);
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const passwordRef = useRef<TextInput>(null);

  async function handleSignUp() {
    if (!isLoaded) return setError(NOT_LOADED);
    setError("");
    setLoading(true);
    try {
      await answered(signUp, (r) => r.create({ emailAddress: email, password }));
      await answered(signUp, (r) => r.prepareEmailAddressVerification({ strategy: "email_code" }));
      setPendingVerification(true);
    } catch (err) {
      setError(clerkErrorMessage(err, "Sign up failed"));
    } finally {
      setLoading(false);
    }
  }

  async function handleVerify() {
    if (!isLoaded) return;
    setError("");
    setLoading(true);
    try {
      const result = await answered(signUp, (r) => r.attemptEmailAddressVerification({ code }));
      if (result.status !== "complete") throw new SignInError(NOT_ENOUGH, { cause: result.status });
      await setActive({ session: result.createdSessionId });
    } catch (err) {
      setError(clerkErrorMessage(err, "Verification failed"));
    } finally {
      setLoading(false);
    }
  }

  async function handleResendCode() {
    if (!isLoaded) return;
    setError("");
    setLoading(true);
    try {
      await answered(signUp, (r) => r.prepareEmailAddressVerification({ strategy: "email_code" }));
      setCode("");
    } catch (err) {
      setError(clerkErrorMessage(err, "Failed to resend code"));
    } finally {
      setLoading(false);
    }
  }

  function handleBack() {
    setPendingVerification(false);
    setCode("");
    setError("");
  }

  return (
    <KeyboardAvoidingView
      className="flex-1 bg-background"
      behavior={Platform.OS === "ios" ? "padding" : "height"}
    >
      <View className="flex-1 justify-center px-8">
        <Text className="text-3xl font-bold text-foreground text-center mb-8">Create Account</Text>

        {!pendingVerification ? (
          <>
            <ProviderButtons />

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
              textContentType="newPassword"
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
            <AnnouncedText className="text-muted-foreground text-center mb-4">
              {`We sent a verification code to ${email}`}
            </AnnouncedText>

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

        <Button className="mt-3" variant="ghost" label="Back" onPress={goBack} />
        <PageLinks className="mt-6 justify-center" />
      </View>
    </KeyboardAvoidingView>
  );
}

export default withClerk(SignUpScreen);
