import React from "react";
import { ActivityIndicator, Platform, View } from "react-native";
import { Text } from "@/components/ui/text";

/** On web, gate screens render inside the 960px container but need to
 *  break out to fill the full viewport (no navbar backdrop is mounted). */
export function FullScreenGate({ children }: { children: React.ReactNode }) {
  if (Platform.OS !== "web") {
    return <View className="flex-1 items-center justify-center bg-background">{children}</View>;
  }
  return (
    <View
      style={{
        position: "fixed" as any,
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        display: "flex" as any,
        alignItems: "center",
        justifyContent: "center",
      }}
      className="bg-background"
    >
      {children}
    </View>
  );
}

/** The same for each thing that a start waits for, so that they look like one. */
export function OpeningJiten({ children }: { children?: React.ReactNode }) {
  return (
    <FullScreenGate>
      <ActivityIndicator size="large" />
      <Text className="mt-4 text-muted-foreground">Opening Jiten...</Text>
      {children}
    </FullScreenGate>
  );
}
