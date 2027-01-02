import React from "react";
import { View } from "react-native";
import {
  AppleAuthenticationButton,
  AppleAuthenticationButtonStyle,
  AppleAuthenticationButtonType,
} from "expo-apple-authentication";
import type { ButtonProps } from "@/components/auth/ProviderButtons";

interface NativeAppleButtonProps extends ButtonProps {
  isDark: boolean;
  height: number;
  radius: number;
}

/** The one that Apple draws, in the phone's language. Only for a build that has Apple's sheet. */
export default function NativeAppleButton({
  isDark,
  height,
  radius,
  disabled,
  onPress,
}: NativeAppleButtonProps) {
  const { WHITE, BLACK } = AppleAuthenticationButtonStyle;
  return (
    <View pointerEvents={disabled ? "none" : "auto"} style={{ opacity: disabled ? 0.5 : 1 }}>
      <AppleAuthenticationButton
        buttonType={AppleAuthenticationButtonType.CONTINUE}
        buttonStyle={isDark ? WHITE : BLACK}
        cornerRadius={radius}
        style={{ height, width: "100%" }}
        onPress={onPress}
      />
    </View>
  );
}
