import React from "react";
import { Platform, View } from "react-native";
import { Button } from "@/components/ui/button";
import { Text } from "@/components/ui/text";
import { whyNotStored } from "@/db/not-stored";
import { useDatabase } from "@/db/provider";

/**
 * In Settings, as a word without its recording or a kanji without its strokes says nothing. Not
 * of a newer file that did not come beside one in use. The full dictionary and the course have
 * notes of their own.
 */
export function FailedDownloadsNote() {
  const { backgroundStatus, retryBackgroundDownloads, audioDb, strokesDb, extendedDb } =
    useDatabase();
  const inUse: Record<string, unknown> = {
    audio: audioDb,
    strokes: strokesDb,
    extended: extendedDb,
  };
  const failed = backgroundStatus.filter(
    ({ key, state }) => state === "error" && key in inUse && !inUse[key],
  );
  if (failed.length === 0) return null;
  // The browser cannot store these, so they are not downloaded again in this tab.
  const refusals = failed.flatMap(({ key }) => (Platform.OS === "web" && whyNotStored(key)) || []);
  return (
    <View className="mb-4 items-center px-8">
      <Text className="text-center text-sm text-muted-foreground">
        {[`Could not be loaded: ${failed.map(({ label }) => label).join(", ")}.`, ...refusals].join(
          " ",
        )}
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
