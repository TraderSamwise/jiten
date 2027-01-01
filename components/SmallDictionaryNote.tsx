import React, { useEffect, useState } from "react";
import { Platform, View } from "react-native";
import { Button } from "@/components/ui/button";
import { Text } from "@/components/ui/text";
import type { BackgroundDownloadItem } from "@/db/dict-download";
import { whyNotStored } from "@/db/not-stored";
import { useDatabase } from "@/db/provider";
import { hasAllEntries } from "@/db/search";

const COMING = "The full dictionary is being downloaded.";
const NEXT: Partial<Record<BackgroundDownloadItem["state"], string>> = {
  pending: COMING,
  downloading: COMING,
  importing: COMING,
  deferred: "The full dictionary will be downloaded once you are on Wi-Fi.",
  error: "The full dictionary could not be downloaded.",
};

/** Below "nothing found" while only the small dictionary is there, which may just lack the word. */
export function SmallDictionaryNote() {
  const { dictDb, backgroundStatus, retryBackgroundDownloads } = useDatabase();
  const [isSmall, setIsSmall] = useState(false);
  useEffect(() => {
    if (!dictDb) return;
    let isCurrent = true;
    hasAllEntries(dictDb).then(
      (hasAll) => isCurrent && setIsSmall(!hasAll),
      (err) => console.warn("[DB] Could not tell which dictionary this is:", err),
    );
    return () => {
      isCurrent = false;
    };
  }, [dictDb]);
  if (!isSmall) return null;

  const state = backgroundStatus.find(({ key }) => key === "full-dict")?.state;
  const hasFailed = state === "error";
  // The browser cannot store it, so it is not downloaded again in this tab.
  const refusal = hasFailed && Platform.OS === "web" && whyNotStored("full-dict");
  const next = refusal || (state && NEXT[state]) || "The full dictionary is still to come.";
  return (
    <View className="items-center px-8 pt-2">
      <Text className="text-center text-sm text-muted-foreground">
        {`Only the most common words are here so far. ${next}`}
      </Text>
      {hasFailed && !refusal && (
        <Button
          className="mt-3"
          label="Try again"
          variant="outline"
          size="sm"
          onPress={retryBackgroundDownloads}
        />
      )}
    </View>
  );
}
