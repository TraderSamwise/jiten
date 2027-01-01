import React from "react";
import { Platform, View } from "react-native";
import { Button } from "@/components/ui/button";
import { Text } from "@/components/ui/text";
import { whyNotStored } from "@/db/not-stored";
import { useDatabase } from "@/db/provider";

/** The full dictionary and the course have notes of their own. */
const KEYS = ["audio", "strokes", "extended"];

/** In Settings, as a word without its recording or a kanji without its strokes says nothing. */
export function FailedDownloadsNote() {
  const { backgroundStatus, retryBackgroundDownloads } = useDatabase();
  const failed = backgroundStatus.filter(
    ({ key, state }) => state === "error" && KEYS.includes(key),
  );
  if (failed.length === 0) return null;
  // The browser cannot store these, so they are not downloaded again in this tab.
  const refusals = failed.flatMap(({ key }) => (Platform.OS === "web" && whyNotStored(key)) || []);
  return (
    <View className="mb-4 items-center px-8">
      <Text className="text-center text-sm text-muted-foreground">
        {[
          `Could not be downloaded: ${failed.map(({ label }) => label).join(", ")}.`,
          ...refusals,
        ].join(" ")}
      </Text>
      {refusals.length < failed.length && (
        <Button
          className="mt-3"
          variant="outline"
          size="sm"
          label="Try again"
          onPress={retryBackgroundDownloads}
        />
      )}
    </View>
  );
}
