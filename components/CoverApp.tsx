import React from "react";
import { Platform, View } from "react-native";

/**
 * In front of the app, which stays mounted behind it: a navigator that goes forgets its page,
 * and with it an article that was shared and waits for the library.
 */
export function CoverApp({ children }: { children: React.ReactNode }) {
  return (
    <View
      aria-modal
      style={{
        position: Platform.OS === "web" ? ("fixed" as any) : "absolute",
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
      }}
    >
      {children}
    </View>
  );
}
