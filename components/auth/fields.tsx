import React from "react";
import { TextInput, type TextInputProps } from "react-native";
import { AnnouncedText } from "@/components/ui/announced-text";
import { cn } from "@/lib/utils";

interface FieldProps extends TextInputProps {
  label: string;
  ref?: React.Ref<TextInput>;
}

function Field({ label, className, ...props }: FieldProps) {
  return (
    <TextInput
      className={cn(
        "h-12 rounded-lg border border-border bg-background px-4 text-foreground mb-3",
        className,
      )}
      placeholder={label}
      accessibilityLabel={label}
      placeholderTextColor="#9ca3af"
      {...props}
    />
  );
}

export function EmailField(props: TextInputProps) {
  return (
    <Field
      label="Email"
      autoCapitalize="none"
      keyboardType="email-address"
      textContentType="emailAddress"
      {...props}
    />
  );
}

export function PasswordField({ label = "Password", ...props }: Partial<FieldProps>) {
  return <Field label={label} secureTextEntry returnKeyType="go" {...props} />;
}

export function CodeField(props: TextInputProps) {
  return (
    <Field
      label="Verification code"
      className="text-center text-lg tracking-widest"
      keyboardType="number-pad"
      returnKeyType="go"
      {...props}
    />
  );
}

export function FormError({ error }: { error: string }) {
  return error ? (
    <AnnouncedText className="text-destructive text-sm mb-3">{error}</AnnouncedText>
  ) : null;
}
