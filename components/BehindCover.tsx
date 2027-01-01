import React, { useEffect, useRef } from "react";
import { Platform, View } from "react-native";

/** The app while something stands in front of it: it stays mounted, and nobody gets to it. */
export function BehindCover({
  isCovered,
  children,
}: {
  isCovered: boolean;
  children: React.ReactNode;
}) {
  const screens = useRef<View>(null);

  useEffect(() => {
    if (Platform.OS !== "web") return;
    (screens.current as unknown as HTMLElement | null)?.toggleAttribute("inert", isCovered);
  }, [isCovered]);

  return (
    <View
      ref={screens}
      style={{ flex: 1 }}
      // Else it would come and go with the props below, and the native pages in it move house.
      collapsable={false}
      accessibilityElementsHidden={isCovered}
      importantForAccessibility={isCovered ? "no-hide-descendants" : "auto"}
    >
      {children}
    </View>
  );
}
