import React from "react";
import { View } from "react-native";

/**
 * Keeps the room of a reading that is not shown yet, and lets no screen reader have it. If a
 * control is around it, that needs a label too: iOS puts together the texts inside, hidden or not.
 */
export function HiddenReading({ children }: { children: React.ReactNode }) {
  return (
    <View aria-hidden pointerEvents="none" style={{ opacity: 0 }}>
      {children}
    </View>
  );
}
