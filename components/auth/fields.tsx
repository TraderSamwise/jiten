import React from "react";
import {
  Platform,
  TextInput,
  type TextInputKeyPressEvent,
  type TextInputProps,
} from "react-native";
import { AnnouncedText } from "@/components/ui/announced-text";
import { cn } from "@/lib/utils";

interface FieldProps extends TextInputProps {
  label: string;
  ref?: React.Ref<TextInput>;
}

/** Else a browser submits as long as the key is down, and then the next step too. */
function ignoreHeldEnter(event: TextInputKeyPressEvent) {
  const { key, repeat } = event.nativeEvent as { key: string; repeat?: boolean };
  if (key === "Enter" && repeat) event.preventDefault();
}

function Field({ label, className, ...props }: FieldProps) {
  return (
    <TextInput
      className={cn(
        "min-h-12 rounded-lg border border-border bg-background px-4 py-0 text-foreground mb-3 placeholder:text-muted-foreground",
        className,
      )}
      placeholder={label}
      accessibilityLabel={label}
      // On a phone the keyboard goes. In a browser only the focus would be lost.
      blurOnSubmit={Platform.OS !== "web"}
      onKeyPress={ignoreHeldEnter}
      {...props}
    />
  );
}

export function EmailField(props: TextInputProps) {
  return (
    <Field
      label="Email"
      autoCapitalize="none"
      autoCorrect={false}
      keyboardType="email-address"
      autoComplete="email"
      {...props}
    />
  );
}

export function PasswordField({ label = "Password", ...props }: Partial<FieldProps>) {
  return <Field label={label} secureTextEntry returnKeyType="go" {...props} />;
}

/** Comes up in place of another step, whose focus it takes over. */
export function CodeField(props: TextInputProps) {
  return (
    <Field
      label="Verification code"
      className="text-center text-lg tracking-widest"
      keyboardType="number-pad"
      autoComplete="one-time-code"
      autoFocus
      returnKeyType="go"
      {...props}
    />
  );
}

/** `sent` counts the codes: another one is told like the first. */
export function CodeSent({ sent, children }: { sent: number; children: string }) {
  return (
    <AnnouncedText key={sent} className="text-muted-foreground text-center mb-4">
      {children}
    </AnnouncedText>
  );
}

export function FormError({ error }: { error: string }) {
  return error ? (
    <AnnouncedText className="text-destructive text-sm mb-3">{error}</AnnouncedText>
  ) : null;
}
