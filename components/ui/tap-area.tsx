import * as React from "react";
import { Keyboard, Platform, View, type TextInput, type ViewProps } from "react-native";
import { GestureDetector } from "react-native-gesture-handler";
import { pointerTap } from "@/lib/beside-gesture";

interface TapAreaProps extends ViewProps {
  /** May come once more from a control inside, which has `onPress` for keys and screen readers. */
  onTap: () => void;
}

/** What a tap on a field, or on what belongs to it, does. */
export function focusField(field: TextInput | null) {
  // Android's Back hides the keyboard and leaves the focus, and `focus()` would then do nothing.
  if (Platform.OS === "android" && !Keyboard.isVisible()) field?.blur();
  field?.focus();
}

/** Keeps the taps inside it from the gesture around it, such as the one that turns a card. */
export function TapArea({ onTap, ...props }: TapAreaProps) {
  return (
    <GestureDetector gesture={pointerTap(onTap)}>
      <View {...props} />
    </GestureDetector>
  );
}
