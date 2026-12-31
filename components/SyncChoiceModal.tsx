import React, { useRef } from "react";
import { View } from "react-native";
import { Text } from "@/components/ui/text";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import type { SyncChoice } from "@/db/sync-provider";

interface SyncChoiceModalProps {
  visible: boolean;
  /** False, once it is known, if the user thought better of it. The dialog then goes on. */
  onChoice: (choice: SyncChoice) => unknown;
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
  const choose = async (choice: SyncChoice) => {
    if (isChosen.current) return;
    isChosen.current = true;
    if ((await onChoice(choice)) === false) isChosen.current = false;
  };

  return (
    <Dialog
      visible
      title={title}
      actions={
        <View className="gap-2">
          <Button label="Merge" variant="default" onPress={() => choose("merge")} />
          <Button label="Use Cloud Data" variant="outline" onPress={() => choose("use-cloud")} />
        </View>
      }
    >
      <Text className="mt-1 text-sm text-muted-foreground">{description}</Text>
    </Dialog>
  );
}
