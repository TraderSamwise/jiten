import React, { useState } from "react";
import { useSignIn } from "@clerk/clerk-expo";
import { CodeField, EmailField, FormError, PasswordField } from "@/components/auth/fields";
import { AnnouncedText } from "@/components/ui/announced-text";
import { Button } from "@/components/ui/button";
import { useAuthRequest } from "@/hooks/useAuthRequest";
import { answered, clerkErrorCode, NOT_LOADED, SignInError, WRONG_CODE } from "@/lib/clerk-errors";

export type SignIn = NonNullable<ReturnType<typeof useSignIn>["signIn"]>;

/** What Clerk says of an address without an account, or of an account without a password. */
const NOTHING_TO_RESET = [
  "form_identifier_not_found",
  "strategy_for_user_invalid",
  "no_password_set",
];

interface ResetPasswordProps {
  email: string;
  onChangeEmail: (email: string) => void;
  /** Signs in with what Clerk says once the new password is set. */
  onReset: (signIn: SignIn) => Promise<void>;
  onBack: () => void;
}

export function ResetPassword({ email, onChangeEmail, onReset, onBack }: ResetPasswordProps) {
  const { signIn, isLoaded } = useSignIn();
  const { error, loading, run, clearError } = useAuthRequest();
  const [step, setStep] = useState<"email" | "code" | "password">("email");
  const [wasSent, setWasSent] = useState(false);
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");

  async function askForCode() {
    if (!isLoaded) throw new SignInError(NOT_LOADED);
    const attempt = await answered(
      signIn,
      ({ id }) => id,
      () => signIn.create({ identifier: email.trim() }),
    );
    const factor = attempt.supportedFirstFactors?.find(
      (f) => f.strategy === "reset_password_email_code",
    );
    if (!factor) return false;
    await answered(
      attempt,
      (r) => r.firstFactorVerification.strategy,
      (r) =>
        r.prepareFirstFactor({ strategy: factor.strategy, emailAddressId: factor.emailAddressId }),
    );
    return true;
  }

  const sendCode = () =>
    run(async () => {
      if (!/\S@\S/.test(email)) throw new SignInError("Please enter your email address.");
      // Nobody is told that there is no such account: the next step looks the same.
      const sent = await askForCode().catch((err) => {
        if (NOTHING_TO_RESET.includes(clerkErrorCode(err) ?? "")) return false;
        throw err;
      });
      setWasSent(sent);
      setCode("");
      setStep("code");
    }, "The code could not be sent");

  const verifyCode = () =>
    run(async () => {
      if (!isLoaded) throw new SignInError(NOT_LOADED);
      if (!wasSent) throw new SignInError(WRONG_CODE);
      await answered(
        signIn,
        ({ status }) => status,
        () => signIn.attemptFirstFactor({ strategy: "reset_password_email_code", code }),
      );
      setStep("password");
    }, "The code could not be checked");

  const savePassword = () =>
    run(async () => {
      if (!isLoaded) throw new SignInError(NOT_LOADED);
      const result = await answered(
        signIn,
        ({ status }) => status,
        () => signIn.resetPassword({ password, signOutOfOtherSessions: true }),
      );
      await onReset(result);
    }, "The password could not be changed");

  if (step === "email")
    return (
      <>
        <AnnouncedText className="text-muted-foreground text-center mb-4">
          We send you a code, and with it you can choose a new password.
        </AnnouncedText>
        <EmailField
          value={email}
          onChangeText={onChangeEmail}
          returnKeyType="go"
          onSubmitEditing={sendCode}
        />
        <FormError error={error} />
        <Button
          label={loading ? "Sending..." : "Send code"}
          onPress={sendCode}
          disabled={loading}
        />
        <Button
          className="mt-3"
          variant="ghost"
          label="Back to Sign In"
          onPress={onBack}
          disabled={loading}
        />
      </>
    );

  if (step === "code")
    return (
      <>
        <AnnouncedText className="text-muted-foreground text-center mb-4">
          {`If there is an account with a password for ${email.trim()}, we sent a code to that address.`}
        </AnnouncedText>
        <CodeField value={code} onChangeText={setCode} onSubmitEditing={verifyCode} />
        <FormError error={error} />
        <Button
          label={loading ? "One moment..." : "Continue"}
          onPress={verifyCode}
          disabled={loading}
        />
        <Button
          className="mt-2"
          variant="ghost"
          label="Resend code"
          onPress={sendCode}
          disabled={loading}
        />
        <Button
          className="mt-1"
          variant="ghost"
          label="Use a different email"
          onPress={() => {
            clearError();
            setStep("email");
          }}
          disabled={loading}
        />
      </>
    );

  return (
    <>
      <AnnouncedText className="text-muted-foreground text-center mb-4">
        Choose a new password. Your other devices are signed out, and keep their data.
      </AnnouncedText>
      <PasswordField
        label="New password"
        value={password}
        onChangeText={setPassword}
        textContentType="newPassword"
        onSubmitEditing={savePassword}
      />
      <FormError error={error} />
      <Button
        label={loading ? "Signing in..." : "Save and Sign In"}
        onPress={savePassword}
        disabled={loading}
      />
      <Button
        className="mt-3"
        variant="ghost"
        label="Back to Sign In"
        onPress={onBack}
        disabled={loading}
      />
    </>
  );
}
