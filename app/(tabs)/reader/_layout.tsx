import React from "react";
import { Stack } from "expo-router";
import { guardPages } from "@/components/FeatureGuard";
import { SafeBackButton, webHeaderStyle } from "@/lib/navigation";
import { useFeature } from "@/stores/flags";

export { ErrorBoundary } from "@/components/ErrorBoundary";

const backButton = ({ tintColor }: { tintColor?: string }) => (
  <SafeBackButton fallback="/reader" tintColor={tintColor} />
);

const PageLayout = guardPages(
  { "browse-syosetu": "syosetu", "novel-syosetu": "syosetu", "primitive/[id]": "rtk" },
  "/reader",
);

export default function ReaderLayout() {
  const hasSyosetu = useFeature("syosetu");
  return (
    <Stack
      screenLayout={PageLayout}
      screenOptions={{ headerLeft: backButton, headerStyle: webHeaderStyle }}
    >
      <Stack.Screen name="index" options={{ title: "Library", headerLeft: () => null }} />
      <Stack.Screen name="browse" options={{ title: "Browse Aozora" }} />
      <Stack.Screen
        name="browse-syosetu"
        options={{ title: hasSyosetu ? "Browse Syosetu" : "Library" }}
      />
      <Stack.Screen name="novel-syosetu" options={{ title: "Chapters" }} />
      <Stack.Screen name="[bookId]" options={{ title: "Reader", headerShown: false }} />
      <Stack.Screen name="word/[id]" options={{ title: "Word" }} />
      <Stack.Screen name="kanji/[literal]" options={{ title: "Kanji" }} />
      <Stack.Screen name="counter/[counterId]" options={{ title: "Counter" }} />
      <Stack.Screen name="name/[id]" options={{ title: "Name" }} />
      <Stack.Screen name="primitive/[id]" options={{ title: "Primitive" }} />
    </Stack>
  );
}
