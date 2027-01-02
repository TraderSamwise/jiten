import React from "react";
import { Platform, View } from "react-native";
import { Button } from "@/components/ui/button";
import { Text } from "@/components/ui/text";
import { whyNotStored } from "@/db/not-stored";
import { useDatabase } from "@/db/provider";

const namesOf = (files: { label: string }[]) => files.map(({ label }) => label).join(", ");

/**
 * In Settings, as a word without its recording or a kanji without its strokes says nothing. Not
 * of a newer file that is to come beside one in use, unless it arrives damaged. The full
 * dictionary and the course have notes of their own.
 */
export function MissingFilesNote() {
  const { backgroundStatus, retryBackgroundDownloads, recordings, strokesDb, extendedDb } =
    useDatabase();
  const inUse: Record<string, unknown> = {
    // In a browser a page can also have them in packs.
    audio: recordings,
    strokes: strokesDb,
    extended: extendedDb,
  };
  const lacking = (wanted: string) =>
    backgroundStatus.filter(({ key, state }) => state === wanted && key in inUse && !inUse[key]);
  const failed = lacking("error");
  const waiting = lacking("deferred");
  // The full dictionary says it in its own note, beside the words that are missing.
  const damaged = backgroundStatus.filter(({ key, reason }) => key !== "full-dict" && reason);
  if (failed.length + waiting.length + damaged.length === 0) return null;
  // The browser cannot store these, so they are not downloaded again in this tab.
  const refusals = failed.flatMap(({ key }) => (Platform.OS === "web" && whyNotStored(key)) || []);
  return (
    <View className="mb-4 items-center px-8">
      <Text className="text-center text-sm text-muted-foreground">
        {[
          failed.length > 0 && `Could not be loaded: ${namesOf(failed)}.`,
          ...refusals,
          ...damaged.map(({ label, reason }) => `${label}: ${reason}`),
          waiting.length > 0 && `Will be downloaded once you are on Wi-Fi: ${namesOf(waiting)}.`,
        ]
          .filter(Boolean)
          .join(" ")}
      </Text>
      {(refusals.length < failed.length || damaged.length > 0) && (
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
