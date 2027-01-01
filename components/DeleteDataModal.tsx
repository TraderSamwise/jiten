import React, { useState } from "react";
import { View } from "react-native";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Separator } from "@/components/ui/separator";
import { SwitchRow } from "@/components/ui/switch-row";
import { recovery } from "@/db/phone-recovery";
import { useUserDb } from "@/db/user-provider";
import { useSync } from "@/db/sync-provider";
import { DATA_CATEGORIES, deleteSelectedData } from "@/db/sync-helpers";
import { useBookmarkStore } from "@/stores/bookmarks";
import { confirm, alert } from "@/lib/confirm";
import { reasonOf } from "@/lib/reason-of";
import { useFeature } from "@/stores/flags";

const CATEGORY_KEYS = Object.keys(DATA_CATEGORIES);

interface DeleteDataModalProps {
  visible: boolean;
  onClose: () => void;
}

export function DeleteDataModal({ visible, onClose }: DeleteDataModalProps) {
  const userDb = useUserDb();
  const { tursoClient, triggerSync } = useSync();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [deleting, setDeleting] = useState(false);

  // Without the course its progress is not named, and goes only along with all the rest.
  const hasRtk = useFeature("rtk");
  const shownKeys = CATEGORY_KEYS.filter((key) => key !== "course" || hasRtk);
  const allDataSelected = shownKeys.every((k) => selected.has(k));
  const chosen = new Set(
    allDataSelected ? CATEGORY_KEYS : shownKeys.filter((key) => selected.has(key)),
  );

  // Nothing is chosen the next time either.
  function close() {
    setSelected(new Set());
    onClose();
  }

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
    if (chosen.size === 0) return;

    const proceed = await confirm(
      "Delete Data?",
      "This will delete the selected data. This cannot be undone.",
    );
    if (!proceed) return;

    setDeleting(true);
    try {
      await deleteSelectedData(userDb, tursoClient, chosen);
      let notForgotten: unknown = null;
      try {
        if (allDataSelected) recovery.phone?.forget();
      } catch (err) {
        // Told at the end, as it must not keep the rest from being done.
        notForgotten = err;
      }
      // Reload bookmark store after deletions
      useBookmarkStore.getState().load(userDb);
      // Also without a connection so far: another device may just have made the account's database.
      // Nobody waits for that, as it can take a while and the data here is deleted.
      const sent = triggerSync();
      if (tursoClient) await sent;
      if (notForgotten) throw notForgotten;

      close();
      alert("Deleted", "The data that you chose is deleted.");
    } catch (err) {
      alert("Delete Error", reasonOf(err));
    } finally {
      setDeleting(false);
    }
  }

  return (
    <Dialog
      visible={visible}
      onClose={close}
      title="Delete Data"
      actions={
        <View className="flex-row gap-2">
          <Button className="flex-1" variant="outline" label="Cancel" onPress={close} />
          <Button
            className="flex-1"
            variant="destructive"
            label={deleting ? "Deleting..." : "Delete"}
            onPress={handleDelete}
            disabled={deleting || chosen.size === 0}
          />
        </View>
      }
    >
      {/* Select All */}
      <SwitchRow
        label="Select All"
        value={allDataSelected}
        onValueChange={toggleAll}
        className="mt-3 py-2"
        labelClassName="font-medium"
      />

      <Separator className="my-1" />

      {/* Data categories */}
      {shownKeys.map((key) => (
        <SwitchRow
          key={key}
          label={DATA_CATEGORIES[key].label}
          value={selected.has(key)}
          onValueChange={() => toggleCategory(key)}
          className="py-2"
        />
      ))}
    </Dialog>
  );
}
