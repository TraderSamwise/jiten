import React, { useState } from "react";
import { Switch, View } from "react-native";
import { Text } from "@/components/ui/text";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Separator } from "@/components/ui/separator";
import { useUserDb } from "@/db/user-provider";
import { useSync } from "@/db/sync-provider";
import { DATA_CATEGORIES, deleteSelectedData } from "@/db/sync-helpers";
import { useBookmarkStore } from "@/stores/bookmarks";
import { confirm, alert } from "@/lib/confirm";
import { reasonOf } from "@/lib/reason-of";

const CATEGORY_KEYS = Object.keys(DATA_CATEGORIES);

interface DeleteDataModalProps {
  visible: boolean;
  onClose: () => void;
}

export function DeleteDataModal({ visible, onClose }: DeleteDataModalProps) {
  const userDb = useUserDb();
  const { tursoClient, triggerSync } = useSync();
  const [selected, setSelected] = useState<Set<string>>(new Set(CATEGORY_KEYS));
  const [deleting, setDeleting] = useState(false);

  const allDataSelected = CATEGORY_KEYS.every((k) => selected.has(k));

  function toggleCategory(key: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function toggleAll() {
    if (allDataSelected) {
      setSelected(new Set());
    } else {
      setSelected(new Set(CATEGORY_KEYS));
    }
  }

  async function handleDelete() {
    if (!userDb) return;
    if (selected.size === 0) return;

    const proceed = await confirm(
      "Delete Data?",
      "This will delete the selected data. This cannot be undone.",
    );
    if (!proceed) return;

    setDeleting(true);
    try {
      await deleteSelectedData(userDb, tursoClient, selected);
      // Reload bookmark store after deletions
      useBookmarkStore.getState().load(userDb);
      // Sync soft-deletes to remote
      if (tursoClient) await triggerSync();

      onClose();
    } catch (err) {
      alert("Delete Error", reasonOf(err));
    } finally {
      setDeleting(false);
    }
  }

  return (
    <Dialog
      visible={visible}
      onClose={onClose}
      title="Delete Data"
      actions={
        <View className="flex-row gap-2">
          <Button className="flex-1" variant="outline" label="Cancel" onPress={onClose} />
          <Button
            className="flex-1"
            variant="destructive"
            label={deleting ? "Deleting..." : "Delete"}
            onPress={handleDelete}
            disabled={deleting || selected.size === 0}
          />
        </View>
      }
    >
      {/* Select All */}
      <View className="mt-3 flex-row items-center justify-between py-2">
        <Text className="text-sm font-medium text-foreground">Select All</Text>
        <Switch value={allDataSelected} onValueChange={toggleAll} />
      </View>

      <Separator className="my-1" />

      {/* Data categories */}
      {CATEGORY_KEYS.map((key) => (
        <View key={key} className="flex-row items-center justify-between py-2">
          <Text className="text-sm text-foreground">{DATA_CATEGORIES[key].label}</Text>
          <Switch value={selected.has(key)} onValueChange={() => toggleCategory(key)} />
        </View>
      ))}
    </Dialog>
  );
}
