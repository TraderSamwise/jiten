import React, { useRef, useState } from "react";
import { View } from "react-native";
import { Text } from "@/components/ui/text";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { useSync } from "@/db/sync-provider";
import { confirm } from "@/lib/confirm";
import { runSyncChoice } from "@/lib/sync-choice";

interface HardSyncModalProps {
  visible: boolean;
  onClose: () => void;
}

export function HardSyncModal({ visible, onClose }: HardSyncModalProps) {
  const { replaceWithCloud } = useSync();
  const [syncing, setSyncing] = useState(false);
  const runRef = useRef<AbortController | null>(null);

  function cancel() {
    runRef.current?.abort();
    onClose();
  }

  async function handleHardSync() {
    const run = new AbortController();
    runRef.current = run;
    setSyncing(true);
    await runSyncChoice(async () => {
      try {
        await replaceWithCloud({
          signal: run.signal,
          mayLose: (reason) =>
            confirm(
              "Hard Sync",
              `Some changes on this device may not have been uploaded, and will be lost if you go on.${reason ? ` (${reason})` : ""}`,
            ),
        });
      } finally {
        if (!run.signal.aborted) onClose();
      }
    });
    setSyncing(false);
  }

  return (
    <Dialog
      visible={visible}
      onClose={cancel}
      title="Hard Sync"
      actions={
        <View className="flex-row gap-2">
          <Button className="flex-1" variant="outline" label="Cancel" onPress={cancel} />
          <Button
            className="flex-1"
            variant="destructive"
            label={syncing ? "Syncing..." : "Hard Sync"}
            onPress={handleHardSync}
            disabled={syncing}
          />
        </View>
      }
    >
      <Text className="mt-1 text-sm text-muted-foreground">
        This will clear your lists, flashcards, books, notes and progress from this device and
        download them again from the cloud. Changes that haven{"'"}t been synced are uploaded first.
        Books under Recent that you never saved are only on this device, and will be removed. Review
        and practice history that is only on this device is kept, and so are the settings of default
        study lists. Their words are restored when the app next starts.
      </Text>
    </Dialog>
  );
}
