import React, { useState } from "react";
import { View } from "react-native";
import { useSegments } from "expo-router";
import { useIsFocused } from "@react-navigation/native";
import { Button } from "@/components/ui/button";
import { Text } from "@/components/ui/text";
import { useSync } from "@/db/sync-provider";
import { useAnnouncement } from "@/hooks/useAnnouncement";
import { useIsUnderBanner } from "@/hooks/useIsUnderBanner";
import { useShowsSyncError } from "@/hooks/useShowsSyncError";

const SAYS =
  "The lists and books in your account are not here yet, as Jiten could not reach the cloud. It keeps trying, and they come by themselves.";

/**
 * For who has signed in on this device and sees only what was on it, or nothing. On the first page
 * of each tab, as a book, a game or a study session keeps its room.
 */
export function FirstSyncNotice() {
  const { isFirstSyncLate, syncStatus, isSilentSync, triggerSync } = useSync();
  const segments = useSegments() as string[];
  // A start at "/" has expo-router put other tabs below the ones in use.
  const isOnScreen = useIsFocused();
  const isUnderBanner = useIsUnderBanner(useShowsSyncError());
  // A try that the user sees has the banner.
  const isTrying = syncStatus === "syncing" && !isSilentSync;
  const isShown =
    isFirstSyncLate &&
    isOnScreen &&
    !isTrying &&
    !isUnderBanner &&
    segments[0] === "(tabs)" &&
    segments.length === 2;

  // Once, and not each time that a page with it comes back.
  const [isTold, setIsTold] = useState(false);
  const isNews = isFirstSyncLate && (isShown || isTold);
  if (isTold !== isNews) setIsTold(isNews);
  useAnnouncement(isTold && SAYS);

  if (!isShown) return null;
  return (
    <View className="gap-2 border-t border-border bg-secondary px-4 py-3">
      <Text className="text-sm text-secondary-foreground">{SAYS}</Text>
      <Button
        className="self-start"
        size="sm"
        label="Try again now"
        onPress={() => void triggerSync(true)}
      />
    </View>
  );
}
