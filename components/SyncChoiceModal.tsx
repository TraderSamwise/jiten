import React, { useRef } from "react";
import { Modal, Platform, Pressable, View } from "react-native";
import { Text } from "@/components/ui/text";
import { Button } from "@/components/ui/button";
import type { SyncChoice } from "@/db/sync-provider";

interface SyncChoiceModalProps {
  visible: boolean;
  onChoice: (choice: SyncChoice) => void;
  title?: string;
  description?: string;
}

export function SyncChoiceModal(props: SyncChoiceModalProps) {
  return props.visible ? <SyncChoiceDialog {...props} /> : null;
}

function SyncChoiceDialog({
  onChoice,
  title = "Existing Local Data",
  description = "You have data on this device. Merge it with what is in your cloud account, or delete it and use only the cloud data?",
}: SyncChoiceModalProps) {
  // A second tap can come before the dialog has gone, and undo what the first one chose.
  const isChosen = useRef(false);
  const choose = (choice: SyncChoice) => {
    if (isChosen.current) return;
    isChosen.current = true;
    onChoice(choice);
  };

  return (
    <Modal visible transparent animationType="fade">
      <Pressable className="flex-1 justify-center px-6 bg-black/50">
        <View
          className="rounded-2xl border border-border bg-background p-5"
          style={
            Platform.OS === "web"
              ? { maxWidth: 500, width: "100%", alignSelf: "center" }
              : undefined
          }
        >
          <Text className="text-lg font-semibold text-foreground mb-2">{title}</Text>
          <Text className="text-sm text-muted-foreground mb-4">{description}</Text>
          <View className="gap-2">
            <Button label="Merge" variant="default" onPress={() => choose("merge")} />
            <Button label="Use Cloud Data" variant="outline" onPress={() => choose("use-cloud")} />
          </View>
        </View>
      </Pressable>
    </Modal>
  );
}
