import React from "react";
import { View } from "react-native";
import { LoadFailed } from "@/components/LoadFailed";
import { Text } from "@/components/ui/text";
import { useDatabase } from "@/db/provider";

/** In the place of what needs a file that is downloaded in the background. */
export function DataNotReady({ what, file }: { what: string; file: "strokes" | "extended" }) {
  const { backgroundStatus, retryBackgroundDownloads } = useDatabase();
  const hasFailed = backgroundStatus.some(({ key, state }) => key === file && state === "error");
  if (hasFailed)
    return (
      <LoadFailed
        message={`${what} is not available, because its data could not be loaded.`}
        onRetry={retryBackgroundDownloads}
      />
    );
  return (
    <View className="px-8">
      <Text className="mt-2 text-center text-muted-foreground">
        {`${what} will be available once its data is downloaded.`}
      </Text>
    </View>
  );
}
