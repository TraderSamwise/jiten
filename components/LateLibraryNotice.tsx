import React from "react";
import { View } from "react-native";
import { useIsFocused } from "@react-navigation/native";
import { AnnouncedText } from "@/components/ui/announced-text";
import { Button } from "@/components/ui/button";
import { useSync } from "@/db/sync-provider";
import { restartApp } from "@/lib/restart-app";
import { cn } from "@/lib/utils";

/**
 * That the library has not opened for too long, and a way to try again. That starts the app
 * anew: another try beside the first would wait for the same thing.
 */
export function LateLibrary({ className }: { className?: string }) {
  const { isLibraryLate, lastError } = useSync();
  if (!isLibraryLate) return null;
  return (
    <View className={cn("gap-2", className)}>
      <AnnouncedText className="text-sm text-secondary-foreground">
        {lastError
          ? `Your library could not be opened yet: ${lastError}`
          : "Your library is taking unusually long to open."}{" "}
        It opens by itself if it still can.
      </AnnouncedText>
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
  if (!isOnScreen || answering) return null;
  return <LateLibrary className="border-t border-border bg-secondary px-4 py-3" />;
}
