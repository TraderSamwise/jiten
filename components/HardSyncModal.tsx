import React, { useRef, useState } from "react";
import { Modal, Pressable, Platform, View } from "react-native";
import { Text } from "@/components/ui/text";
import { Button } from "@/components/ui/button";
import { useUserDb } from "@/db/user-provider";
import { useSync } from "@/db/sync-provider";
import { moveCardsInCloud } from "@/db/moved-cards";
import { resetLocalUserData } from "@/db/sync-helpers";
import { hydrateUserStores } from "@/lib/hydrate-user-stores";
import { alert } from "@/lib/confirm";

interface HardSyncModalProps {
  visible: boolean;
  onClose: () => void;
}

export function HardSyncModal({ visible, onClose }: HardSyncModalProps) {
  const userDb = useUserDb();
  const { triggerSync, withoutSync, tursoClient } = useSync();
  const [syncing, setSyncing] = useState(false);
  const cancelledRef = useRef(false);

  function cancel() {
    cancelledRef.current = true;
    onClose();
  }

  async function handleHardSync() {
    if (!userDb) return;
    setSyncing(true);
    cancelledRef.current = false;
    try {
      // A sync still running would record as compared what is wiped here.
      const cleared = await withoutSync(async () => {
        if (cancelledRef.current) return false;
        await moveCardsInCloud(userDb, tursoClient);
        await resetLocalUserData(userDb);
        await hydrateUserStores(userDb);
        return true;
      });
      if (!cleared) return;
      const result = await triggerSync(true);
      onClose();
      if (!result.ok)
        alert(
          "Not Downloaded Yet",
          `This device was cleared, but the download failed: ${result.error} It is tried again while the app is open.`,
        );
    } catch (err) {
      alert("Hard Sync Failed", String(err));
    } finally {
      setSyncing(false);
    }
  }

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={cancel}>
      <Pressable className="flex-1 justify-center px-6 bg-black/50" onPress={cancel}>
        <Pressable onPress={() => {}}>
          <View
            className="rounded-2xl border border-border bg-background p-5"
            style={
              Platform.OS === "web"
                ? { maxWidth: 500, width: "100%", alignSelf: "center" }
                : undefined
            }
          >
            <Text className="text-lg font-semibold text-foreground mb-2">Hard Sync</Text>
            <Text className="text-sm text-muted-foreground mb-4">
              This will clear your lists, flashcards, books, notes and progress from this device and
              download them again from the cloud. Changes that haven{"'"}t been synced will be lost.
              Review and practice history that is only on this device is kept, and so are the
              settings of default study lists. Their words are restored when the app next starts.
            </Text>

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
          </View>
        </Pressable>
      </Pressable>
    </Modal>
  );
}
