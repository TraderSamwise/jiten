import React, { useState } from "react";
import { View } from "react-native";
import { Pressable } from "@/components/ui/pressable";
import { Text } from "@/components/ui/text";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { useUserDb } from "@/db/user-provider";
import { buildListExport, listExportFilename } from "@/lib/list-transfer";
import { makeFile } from "@/lib/file-transfer";
import { jsonPieces } from "@/lib/json-pieces";
import { alert } from "@/lib/confirm";

interface ExportListModalProps {
  visible: boolean;
  onClose: () => void;
  listId: string;
  listName: string;
}

export function ExportListModal({ visible, onClose, listId, listName }: ExportListModalProps) {
  const userDb = useUserDb();
  const [includeStudy, setIncludeStudy] = useState(false);
  const [exporting, setExporting] = useState(false);

  async function handleExport() {
    if (!userDb) return;
    setExporting(true);
    try {
      const data = await buildListExport(userDb, listId, includeStudy);
      const name = listExportFilename(listName);
      const file = await makeFile(name, jsonPieces(data), "application/json");
      await file.share();
      onClose();
    } catch (err) {
      alert("Export Error", String(err));
    } finally {
      setExporting(false);
    }
  }

  return (
    <Dialog
      visible={visible}
      onClose={onClose}
      title="Export List"
      actions={
        <View className="flex-row gap-2">
          <Button className="flex-1" variant="outline" label="Cancel" onPress={onClose} />
          <Button
            className="flex-1"
            label={exporting ? "Exporting..." : "Export"}
            onPress={handleExport}
            disabled={exporting}
          />
        </View>
      }
    >
      <Text className="text-sm text-muted-foreground mb-4">{listName}</Text>

      {/* Include study progress toggle */}
      <Text className="text-sm font-medium text-muted-foreground mb-2">Include study progress</Text>
      <View
        role="group"
        accessibilityLabel="Include study progress"
        className="flex-row gap-2 mb-1"
      >
        <Pressable
          onPress={() => setIncludeStudy(false)}
          selected={!includeStudy}
          className={`flex-1 items-center rounded-lg border py-2 ${
            !includeStudy ? "border-primary bg-primary/10" : "border-border"
          }`}
        >
          <Text
            className={`text-sm font-medium ${
              !includeStudy ? "text-primary" : "text-muted-foreground"
            }`}
          >
            No
          </Text>
        </Pressable>
        <Pressable
          onPress={() => setIncludeStudy(true)}
          selected={includeStudy}
          className={`flex-1 items-center rounded-lg border py-2 ${
            includeStudy ? "border-primary bg-primary/10" : "border-border"
          }`}
        >
          <Text
            className={`text-sm font-medium ${
              includeStudy ? "text-primary" : "text-muted-foreground"
            }`}
          >
            Yes
          </Text>
        </Pressable>
      </View>
    </Dialog>
  );
}
