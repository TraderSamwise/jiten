import React, { useState } from "react";
import { View } from "react-native";
import { Text } from "@/components/ui/text";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { useUserDb } from "@/db/user-provider";
import { useSync } from "@/db/sync-provider";
import { recovery } from "@/db/phone-recovery";
import { wipeAccountData } from "@/db/sync-helpers";
import { alert } from "@/lib/confirm";
import { changeDataOwner } from "@/db/data-owner";
import { endSyncPause, pauseSync } from "@/db/sync-pause";
import type { WrappedUserDb } from "@/db/user-db";
import { useAiAllowed } from "@/hooks/useAiAllowed";
import { useAuth } from "@/lib/auth";
import { UnclearAccountError, type AccountDeletion } from "@/lib/delete-account";
import { forgetNothingElsewhere } from "@/lib/nothing-elsewhere";
import { reasonOf } from "@/lib/reason-of";

interface DeleteAccountModalProps {
  visible: boolean;
  onClose: () => void;
  accountDeletion: AccountDeletion;
}

export function DeleteAccountModal({ visible, onClose, accountDeletion }: DeleteAccountModalProps) {
  const userDb = useUserDb();
  const { userId } = useAuth();
  const { withoutSync, clearCloud } = useSync();
  const [isAiAllowed, setAiAllowed] = useAiAllowed();
  /** Nobody may sign out before the outcome is known, see `lib/delete-account.ts`. */
  const [deleting, setDeleting] = useState(false);
  const close = deleting ? () => {} : onClose;

  /**
   * The cloud first: once the account is gone, this device cannot clear it any more. False if it is not
   * available: the server then deletes it by itself when it hears that the account is gone.
   */
  async function deleteWholeAccount(db: WrappedUserDb, account: AccountDeletion) {
    let isEmptied: boolean;
    try {
      await account.check();
      isEmptied = await clearCloud();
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
        // The device keeps this by the id of the account, which would stay behind.
        if (isAiAllowed) setAiAllowed(false);
        if (userId) await forgetNothingElsewhere(userId);
      });
      recovery.phone?.forget();
    } catch (err) {
      // The next sync is held back then, as the account may go at any moment.
      if (err instanceof UnclearAccountError) throw err;
      // Else it need not wait. If this fails, it waits for a few minutes.
      if (!isDeleted) await endSyncPause(db).catch(() => {});
      if (isDeleted)
        throw new Error(
          `Your account ${isEmptied ? "and its cloud data were" : "was"} deleted, but the data on this device could not be cleared: ${reasonOf(err)}${isEmptied ? "" : "\n\nThe server now deletes its data in the cloud by itself."}`,
        );
      throw new Error(
        `Your account was not deleted: ${reasonOf(err)}\n\nYour data may no longer be in the cloud, but it is still on this device. Please try again. If you keep the account, your data is uploaded if it is missing there.`,
      );
    }
    return isEmptied;
  }

  async function handleDelete() {
    if (!userDb) return;
    setDeleting(true);
    try {
      const isEmptied = await withoutSync(() => deleteWholeAccount(userDb, accountDeletion));
      onClose();
      alert(
        "Account deleted",
        isEmptied
          ? "Your account is deleted, with all its data in the cloud and on this device."
          : "Your account is deleted, with all its data on this device. The server now deletes its data in the cloud by itself.",
      );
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
      title="Delete Account"
      actions={
        <View className="flex-row gap-2">
          <Button
            className="flex-1"
            variant="outline"
            label="Cancel"
            onPress={close}
            disabled={deleting}
          />
          <Button
            className="flex-1"
            variant="destructive"
            label={deleting ? "Deleting..." : "Delete Account"}
            onPress={handleDelete}
            disabled={deleting || !userDb}
          />
        </View>
      }
    >
      <Text className="mt-1 text-sm text-foreground">
        This permanently deletes your account, all its data in the cloud and the data on this
        device: lists, flashcards, history, books and notes. It cannot be undone.
      </Text>
      <Text className="mt-2 text-sm text-muted-foreground">
        To keep a copy, close this and use Export Data first.
      </Text>
    </Dialog>
  );
}
