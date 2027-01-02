import React, { useEffect, useState } from "react";
import { View } from "react-native";
import { useAtom } from "jotai";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Text } from "@/components/ui/text";
import { sizeOfUpdate } from "@/db/dict-download";
import { useDatabase } from "@/db/provider";
import { dismissedDictUpdateAtom } from "@/stores/settings";

const OUTDATED =
  "This version of Jiten needs a newer dictionary than the one on this device. Until you have it, some words and details can be missing. Your lists, books and progress are not affected.";

interface DictUpdateOfferProps {
  /** Not if the app needs the update. */
  isDismissible?: boolean;
}

/** Beside the app, which goes on with the installed dictionary until the new one is there. */
export function DictUpdateOffer(props: DictUpdateOfferProps) {
  const { downloadStatus: status, backgroundStatus, isDictOutdated, startDownload } = useDatabase();
  const isDismissible = props.isDismissible && !isDictOutdated;
  const [dismissed, setDismissed] = useAtom(dismissedDictUpdateAtom);

  const update = "update" in status ? status.update : undefined;
  const [size, setSize] = useState<string | null>(null);
  useEffect(() => {
    if (!update) return;
    let isCurrent = true;
    sizeOfUpdate(update).then(
      (known) => isCurrent && setSize(known),
      (err) => console.warn("[DB] Could not tell the size of the update:", err),
    );
    return () => {
      isCurrent = false;
    };
  }, [update]);

  if (status.state === "downloading" || status.state === "preparing") {
    const progress = status.state === "downloading" ? ` ${Math.round(status.progress * 100)}%` : "";
    return (
      <Card className="mb-4">
        <Text className="text-sm text-muted-foreground">{`Updating the dictionary...${progress}`}</Text>
      </Card>
    );
  }

  if (status.state === "ready" && status.opensAtNextStart) {
    return (
      <Card className="mb-4">
        <Text className="text-sm text-foreground">
          The dictionary was updated. The new one opens the next time you start Jiten.
        </Text>
      </Card>
    );
  }

  if (!update && isDictOutdated)
    return (
      <Card className="mb-4">
        <Text className="text-sm text-foreground">
          {`${OUTDATED} You can download it here as soon as Jiten reaches its dictionary server.`}
        </Text>
      </Card>
    );
  if (!update || (isDismissible && dismissed === update.version)) return null;
  // The full dictionary is the new one, and is on its way by itself.
  const full = backgroundStatus.find((item) => item.key === "full-dict")?.state;
  if (full === "pending" || full === "downloading") return null;

  const hasFailed = status.state === "error";
  return (
    <Card className="mb-4">
      <Text className="text-sm text-foreground">
        {hasFailed
          ? "The dictionary was not updated. You can go on with the installed one."
          : isDictOutdated
            ? OUTDATED
            : "A dictionary update is available."}
      </Text>
      {hasFailed && (
        <Text className="mt-1 text-sm text-destructive">
          {status.message === "opfs-lock"
            ? "The database is locked by another tab. Close any other Jiten tabs first."
            : status.message}
        </Text>
      )}
      <View className="mt-3 flex-row gap-2">
        <Button
          size="sm"
          label={hasFailed ? "Try again" : size ? `Update (${size})` : "Update"}
          onPress={startDownload}
        />
        {isDismissible && (
          <Button
            size="sm"
            variant="ghost"
            label="Not now"
            onPress={() => setDismissed(update.version)}
          />
        )}
      </View>
    </Card>
  );
}
