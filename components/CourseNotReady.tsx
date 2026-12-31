import React from "react";
import { Platform, View } from "react-native";
import { LoadFailed } from "@/components/LoadFailed";
import { Button } from "@/components/ui/button";
import { Text } from "@/components/ui/text";
import { whyNotStored } from "@/db/not-stored";
import { useDatabase } from "@/db/provider";

/** In the place of the course until its file is there. */
export function CourseNotReady() {
  const { backgroundStatus, courseDownload, retryBackgroundDownloads } = useDatabase();
  const state = backgroundStatus.find(({ key }) => key === "course")?.state;
  // The browser cannot store it, so it is not downloaded again in this tab.
  const refusal = state === "error" && Platform.OS === "web" && whyNotStored("course");
  if (state === "error" && !refusal)
    return (
      <LoadFailed
        message="The course could not be downloaded."
        onRetry={retryBackgroundDownloads}
      />
    );
  return (
    <View className="items-center px-8 py-10">
      <Text className="text-center text-base text-muted-foreground">
        {refusal
          ? `The course could not be downloaded. ${refusal}`
          : state === "deferred"
            ? "The course will be downloaded once you are on Wi-Fi."
            : "The course is being downloaded."}
      </Text>
      {state === "deferred" && courseDownload && (
        <Button
          className="mt-4"
          variant="outline"
          label={`Download now (${(courseDownload.sizeBytes / 1e6).toFixed(1)} MB)`}
          onPress={courseDownload.startNow}
        />
      )}
    </View>
  );
}
