import React, { useState } from "react";
import { useSignIn } from "@clerk/clerk-expo";
import {
  CodeField,
  CodeSent,
  EmailField,
  FormError,
  PasswordField,
} from "@/components/auth/fields";
import { AnnouncedText } from "@/components/ui/announced-text";
import { Button } from "@/components/ui/button";
import { useAuthRequest } from "@/hooks/useAuthRequest";
import {
  answered,
  clerkErrorCode,
  NO_CODE,
  NO_EMAIL,
  NOT_LOADED,
  SignInError,
  WRONG_CODE,
} from "@/lib/clerk-errors";
import { canLackPassword, offeredProviders, type SignIn } from "@/lib/provider-sign-in";

/** What Clerk says of an address without an account, or of an account without a password. */
const NOTHING_TO_RESET = [
  "form_identifier_not_found",
  "strategy_for_user_invalid",
  "no_password_set",
];

/** Where such accounts can be, as this page cannot tell whether this is one. */
function withoutPassword(): string {
  if (!canLackPassword()) return "";
  return offeredProviders().length > 0
    ? " An account made with Apple or Google has none: go back and sign in with that."
    : " An account made with Apple or Google has none, and can only be opened on jiten.tokyo or in a version of Jiten with those buttons.";
}

interface ResetFactor {
  strategy: "reset_password_email_code";
  emailAddressId: string;
}

interface ResetPasswordProps {
  email: string;
  onChangeEmail: (email: string) => void;
  /** The new password is set. Goes on with what Clerk says to that, and this step waits for it. */
  onReset: (signIn: SignIn) => Promise<void>;
  onBack: () => void;
}

export function ResetPassword({ email, onChangeEmail, onReset, onBack }: ResetPasswordProps) {
  const { signIn, isLoaded } = useSignIn();
  const { error, loading, run, clearError } = useAuthRequest();
  const [step, setStep] = useState<"email" | "code" | "password">("email");
  const [factor, setFactor] = useState<ResetFactor | null>(null);
  const [code, setCode] = useState("");
  const [sent, setSent] = useState(0);
  const [password, setPassword] = useState("");

  /** Null if there is no account with this address, or it has no password. */
  async function findWayToReset() {
    if (!isLoaded) throw new SignInError(NOT_LOADED);
    const attempt = await answered(signIn, (r) => r.create({ identifier: email.trim() }));
    const found = attempt.supportedFirstFactors?.find(
      (f) => f.strategy === "reset_password_email_code",
    );
    return found ? { strategy: found.strategy, emailAddressId: found.emailAddressId } : null;
  }

  /** Another code belongs to the same sign-in, so the last one stays good if this fails. */
  async function askForCode(way: ResetFactor | null) {
    if (!isLoaded) throw new SignInError(NOT_LOADED);
    try {
      const next = way ?? (await findWayToReset());
      if (next) await answered(signIn, (r) => r.prepareFirstFactor(next));
      return next;
    } catch (err) {
      if (NOTHING_TO_RESET.includes(clerkErrorCode(err) ?? "")) return null;
      throw err;
    }
  }

  const sendCode = (way: ResetFactor | null) =>
    run(async () => {
      if (!/\S@\S/.test(email)) throw new SignInError(NO_EMAIL);
      // Nobody is told that there is no such account: the next step looks the same.
      setFactor(await askForCode(way));
      setSent((n) => (step === "code" ? n + 1 : 1));
      setCode("");
      setStep("code");
    }, "The code could not be sent");

  const verifyCode = () =>
    run(async () => {
      if (!isLoaded) throw new SignInError(NOT_LOADED);
      if (!code.trim()) throw new SignInError(NO_CODE);
      if (!factor) throw new SignInError(WRONG_CODE);
      await answered(signIn, (r) =>
        r.attemptFirstFactor({ strategy: factor.strategy, code: code.trim() }),
      );
      setStep("password");
    }, "The code could not be checked");

  const savePassword = () =>
    run(async () => {
      if (!isLoaded) throw new SignInError(NOT_LOADED);
      await onReset(
        await answered(signIn, (r) => r.resetPassword({ password, signOutOfOtherSessions: true })),
      );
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
          autoFocus
          returnKeyType="go"
          onSubmitEditing={() => sendCode(null)}
        />
        <FormError error={error} />
        <Button
          label={loading ? "Sending..." : "Send code"}
          onPress={() => sendCode(null)}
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
        <CodeSent sent={sent}>
          {`If there is an account with a password for ${email.trim()}, we sent a ${sent > 1 ? "new " : ""}code to that address.${withoutPassword()}`}
        </CodeSent>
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
          onPress={() => sendCode(factor)}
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
        autoComplete="new-password"
        autoFocus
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
