import React from "react";
import { Platform, View } from "react-native";
import { LoadFailed } from "@/components/LoadFailed";
import { Text } from "@/components/ui/text";
import { whyNotStored } from "@/db/not-stored";
import { useDatabase } from "@/db/provider";

/** In the place of what needs a file that is downloaded in the background. */
export function DataNotReady({ what, file }: { what: string; file: "extended" }) {
  const { backgroundStatus, retryBackgroundDownloads } = useDatabase();
  const state = backgroundStatus.find(({ key }) => key === file)?.state;
  const hasFailed = state === "error";
  // The browser cannot store it, so it is not downloaded again in this tab.
  const refusal = hasFailed && Platform.OS === "web" && whyNotStored(file);
  if (hasFailed && !refusal)
    return (
      <LoadFailed
        message={`${what} is not available, because its data could not be loaded.`}
        onRetry={retryBackgroundDownloads}
      />
    );
  return (
    <View className="px-8">
      <Text className="mt-2 text-center text-muted-foreground">
        {refusal
          ? `${what} is not available. ${refusal}`
          : state === "deferred"
            ? `${what} will be available once you are on Wi-Fi, where its data is downloaded.`
            : `${what} will be available once its data is downloaded.`}
      </Text>
    </View>
  );
}
