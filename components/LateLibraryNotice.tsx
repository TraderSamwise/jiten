import React, { useState } from "react";
import { View } from "react-native";
import { useIsFocused } from "@react-navigation/native";
import { Button } from "@/components/ui/button";
import { Text } from "@/components/ui/text";
import { useIsWaitingForLastAccount } from "@/db/last-account";
import { useSync } from "@/db/sync-provider";
import { useAnnouncement } from "@/hooks/useAnnouncement";
import { restartApp } from "@/lib/restart-app";
import { cn } from "@/lib/utils";

function useSays() {
  const { lastError } = useSync();
  const isSavingLast = useIsWaitingForLastAccount();
  if (isSavingLast)
    return "Your library opens once the work of the last account is saved, which is taking unusually long. If you try again now, what is not saved yet is lost.";
  const reason = lastError?.replace(/[.\s]+$/, "");
  return `${
    reason
      ? `Your library could not be opened yet: ${reason}.`
      : "Your library is taking unusually long to open."
  } It opens by itself if it still can.`;
}

/**
 * That the library has not opened for too long, and a way to try again. That starts the app
 * anew: another try beside the first would wait for the same thing.
 */
export function LateLibrary({
  isShown = true,
  className,
}: {
  isShown?: boolean;
  className?: string;
}) {
  const { isLibraryLate } = useSync();
  const says = useSays();
  // Once, and not each time that a page with it comes back.
  const [isTold, setIsTold] = useState(false);
  const isNews = isLibraryLate && (isShown || isTold);
  if (isTold !== isNews) setIsTold(isNews);
  useAnnouncement(isTold && says);
  if (!isLibraryLate || !isShown) return null;
  return (
    <View className={cn("gap-2", className)}>
      <Text className="text-sm text-secondary-foreground">{says}</Text>
      <Button
        className="self-start"
        size="sm"
        label="Try again"
        onPress={() => restartApp("Please close Jiten and open it again.")}
      />
    </View>
  );
}

/** With a row of its own on every page of the tabs, as each waits for the library. */
export function LateLibraryNotice() {
  // A start at "/" has expo-router put other tabs below the ones in use.
  const isOnScreen = useIsFocused();
  // While an answer is carried out, the page over the tabs says it.
  const { answering } = useSync();
  return (
    <LateLibrary
      isShown={isOnScreen && !answering}
      className="border-t border-border bg-secondary px-4 py-3"
    />
  );
}
