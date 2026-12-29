import React, { useState } from "react";
import { Switch, View } from "react-native";
import { Text } from "@/components/ui/text";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Separator } from "@/components/ui/separator";
import { useUserDb } from "@/db/user-provider";
import { useSync } from "@/db/sync-provider";
import { DATA_CATEGORIES, deleteSelectedData, wipeAccountData } from "@/db/sync-helpers";
import { useBookmarkStore } from "@/stores/bookmarks";
import { confirm, alert } from "@/lib/confirm";
import { changeDataOwner } from "@/db/data-owner";
import { endSyncPause, pauseSync } from "@/db/sync-pause";
import type { WrappedUserDb } from "@/db/user-db";
import { UnclearAccountError, type AccountDeletion } from "@/lib/delete-account";
import { reasonOf } from "@/lib/reason-of";
import { useFeature } from "@/stores/flags";

const CATEGORY_KEYS = Object.keys(DATA_CATEGORIES);

interface DeleteDataModalProps {
  visible: boolean;
  onClose: () => void;
  isSignedIn: boolean;
  accountDeletion?: AccountDeletion;
}

export function DeleteDataModal({
  visible,
  onClose,
  isSignedIn,
  accountDeletion,
}: DeleteDataModalProps) {
  const userDb = useUserDb();
  const { tursoClient, triggerSync, withoutSync, clearCloud } = useSync();
  const [selected, setSelected] = useState<Set<string>>(new Set(CATEGORY_KEYS));
  const [deleteAcc, setDeleteAcc] = useState(false);
  const [deleting, setDeleting] = useState(false);

  /** Nobody may sign out before the outcome is known, see `lib/delete-account.ts`. */
  const isLocked = deleting && deleteAcc;
  const close = isLocked ? () => {} : onClose;

  // Without the course its progress is not named, and goes only along with all the rest.
  const hasRtk = useFeature("rtk");
  const shownKeys = CATEGORY_KEYS.filter((key) => key !== "course" || hasRtk);
  const allDataSelected = shownKeys.every((k) => selected.has(k));
  const chosen = new Set(
    allDataSelected ? CATEGORY_KEYS : shownKeys.filter((key) => selected.has(key)),
  );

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

  /** The cloud first: once the account is gone, nobody can clear it any more. */
  async function deleteWholeAccount(db: WrappedUserDb, account: AccountDeletion) {
    try {
      await account.check();
      await clearCloud();
    } catch (err) {
      if (err instanceof UnclearAccountError) throw err;
      throw new Error(`Your account was not deleted. ${reasonOf(err)}`);
    }
    let isDeleted = false;
    try {
      // Anew, as clearing the cloud can have taken most of it.
      await pauseSync(db);
      await changeDataOwner(db, null, async (tx) => {
        await wipeAccountData(tx);
        // In here, so that the device keeps its data if this fails. If it works, the account's
        // database closes, but a transaction under way ends first.
        await account.run();
        isDeleted = true;
      });
    } catch (err) {
      // The next sync is held back then, as the account may go at any moment.
      if (err instanceof UnclearAccountError) throw err;
      // Else it need not wait. If this fails, it waits for a few minutes.
      if (!isDeleted) await endSyncPause(db).catch(() => {});
      throw new Error(
        isDeleted
          ? `Your account and its cloud data were deleted, but the data on this device could not be cleared: ${reasonOf(err)}`
          : `Your account was not deleted: ${reasonOf(err)}\n\nYour data is no longer in the cloud, but it is still on this device. Please try again. Otherwise the next sync uploads it again.`,
      );
    }
  }

  async function handleDelete() {
    if (!userDb) return;
    if (chosen.size === 0 && !deleteAcc) return;

    const isAccountDelete = deleteAcc && isSignedIn && accountDeletion;
    const label = isAccountDelete
      ? "This will permanently delete your account and all data. This cannot be undone."
      : "This will delete the selected data. This cannot be undone.";

    const proceed = await confirm(isAccountDelete ? "Delete Account?" : "Delete Data?", label);
    if (!proceed) return;

    setDeleting(true);
    try {
      if (isAccountDelete) {
        await withoutSync(() => deleteWholeAccount(userDb, accountDeletion));
      } else {
        await deleteSelectedData(userDb, tursoClient, chosen);
        // Reload bookmark store after deletions
        useBookmarkStore.getState().load(userDb);
        // Sync soft-deletes to remote
        if (tursoClient) await triggerSync();
      }

      onClose();
    } catch (err) {
      alert("Delete Error", reasonOf(err));
    } finally {
      setDeleting(false);
    }
  }

  const buttonLabel = deleting
    ? "Deleting..."
    : deleteAcc && isSignedIn
      ? "Delete Account"
      : "Delete";

  return (
    <Dialog
      visible={visible}
      onClose={close}
      title="Delete Data"
      actions={
        <View className="flex-row gap-2">
          <Button
            className="flex-1"
            variant="outline"
            label="Cancel"
            onPress={close}
            disabled={isLocked}
          />
          <Button
            className="flex-1"
            variant="destructive"
            label={buttonLabel}
            onPress={handleDelete}
            disabled={deleting || (chosen.size === 0 && !deleteAcc)}
          />
        </View>
      }
    >
      {/* Select All */}
      <View className="mt-3 flex-row items-center justify-between py-2">
        <Text className="text-sm font-medium text-foreground">Select All</Text>
        <Switch
          value={deleteAcc || allDataSelected}
          onValueChange={toggleAll}
          disabled={deleteAcc}
        />
      </View>

      <Separator className="my-1" />

      {/* Data categories */}
      {shownKeys.map((key) => (
        <View key={key} className="flex-row items-center justify-between py-2">
          <Text className="text-sm text-foreground">{DATA_CATEGORIES[key].label}</Text>
          <Switch
            value={deleteAcc || selected.has(key)}
            onValueChange={() => toggleCategory(key)}
            disabled={deleteAcc}
          />
        </View>
      ))}

      {/* Delete Account section (signed-in only) */}
      {isSignedIn && accountDeletion && (
        <>
          <Separator className="my-2" />
          <View className="flex-row items-center justify-between py-2">
            <View className="flex-1 mr-3">
              <Text className="text-sm text-foreground">Delete Account</Text>
              <Text className="text-xs text-muted-foreground">
                Permanently deletes your account and all cloud data.
              </Text>
            </View>
            <Switch value={deleteAcc} onValueChange={setDeleteAcc} disabled={deleting} />
          </View>
        </>
      )}
    </Dialog>
  );
}
