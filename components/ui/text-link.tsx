import * as React from "react";
import type { TextProps } from "react-native";
import { Text } from "./text";

interface TextLinkProps extends TextProps {
  onPress: () => void;
}

/** A link inside a text. react-native-web gives a text neither a stop for Tab nor the Enter key. */
export function TextLink({ onPress, ...props }: TextLinkProps) {
  const keyboard = {
    tabIndex: 0,
    onKeyDown: (event: { key: string }) => event.key === "Enter" && onPress(),
  };
  return <Text accessibilityRole="link" onPress={onPress} {...keyboard} {...props} />;
}
