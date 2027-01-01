import React from "react";
import { Platform, View } from "react-native";
import { BehindCover } from "@/components/BehindCover";

/**
 * The app, and `cover` in front of it if there is one. A navigator that goes forgets its page,
 * and with it an article that was shared and waits for the library.
 */
export function CoverApp({
  cover,
  children,
}: {
  cover: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <View style={{ flex: 1 }}>
      <BehindCover isCovered={!!cover}>{children}</BehindCover>
      {cover && (
        <View
          role="dialog"
          aria-modal
          style={{
            position: Platform.OS === "web" ? ("fixed" as any) : "absolute",
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
          }}
        >
          {cover}
        </View>
      )}
    </View>
  );
}
