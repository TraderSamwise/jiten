import * as React from "react";
import { View, type ViewProps } from "react-native";
import { GestureDetector } from "react-native-gesture-handler";
import { pointerTap } from "@/lib/beside-gesture";

interface TapAreaProps extends ViewProps {
  /** May come once more from a control inside, which has `onPress` for keys and screen readers. */
  onTap: () => void;
}

/** Keeps the taps inside it from the gesture around it, such as the one that turns a card. */
export function TapArea({ onTap, ...props }: TapAreaProps) {
  return (
    <GestureDetector gesture={pointerTap(onTap)}>
      <View {...props} />
    </GestureDetector>
  );
}
