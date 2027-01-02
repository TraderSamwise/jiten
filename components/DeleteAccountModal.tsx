import React, { useState } from "react";
import { View } from "react-native";
import { AnnouncedText } from "@/components/ui/announced-text";
import { Text } from "@/components/ui/text";
import { CodeField, CodeSent, FormError, PasswordField } from "@/components/auth/fields";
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
import { useAuthRequest } from "@/hooks/useAuthRequest";
import { useAuth } from "@/lib/auth";
import { clerkErrorMessage, SignInError } from "@/lib/clerk-errors";
import {
  OldSignInError,
  UnclearAccountError,
  type AccountDeletion,
  type OwnerCheck,
} from "@/lib/delete-account";
import { forgetNothingElsewhere } from "@/lib/nothing-elsewhere";
import { reasonOf } from "@/lib/reason-of";

const NOT_OPEN =
  "Your library is not open at the moment, so nothing was deleted. Please try again.";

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
  /**
   * Set while the user has to show that the account is theirs. With the deletion of that account,
   * as another window can sign another one in meanwhile.
   */
  const [asked, setAsked] = useState<{ owner: OwnerCheck; deletion: AccountDeletion } | null>(null);
  const [way, setWay] = useState<OwnerCheck["ways"][number]>("password");
  const [secret, setSecret] = useState("");
  const [sent, setSent] = useState(0);
  const { error, loading, run, clearError } = useAuthRequest();
  const isBusy = deleting || loading;

  function forgetOwner() {
    setAsked(null);
    setSecret("");
    setSent(0);
    clearError();
  }

  function close() {
    if (isBusy) return;
    forgetOwner();
    onClose();
  }

  const sendCode = ({ sendCode: send }: OwnerCheck) =>
    run(async () => {
      await send();
      setSent((n) => n + 1);
      setSecret("");
    }, "The code could not be sent.");

  function choose(next: typeof way, owner: OwnerCheck) {
    setWay(next);
    setSecret("");
    clearError();
    if (next === "code") void sendCode(owner);
  }

  async function askOwner() {
    const owner = await accountDeletion.askOwner();
    setAsked({ owner, deletion: accountDeletion });
    choose(owner.ways[0], owner);
  }

  /**
   * The cloud first: once the account is gone, this device cannot clear it any more. False if it is not
   * available: the server then deletes it by itself when it hears that the account is gone.
   */
  async function deleteWholeAccount(
    db: WrappedUserDb,
    account: AccountDeletion,
    hasProved: boolean,
  ) {
    let isEmptied: boolean;
    try {
      await account.check(hasProved);
      isEmptied = await clearCloud();
    } catch (err) {
      if (err instanceof UnclearAccountError || err instanceof OldSignInError) throw err;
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

  /** With `proven`, the user has just shown that this account is theirs. */
  async function handleDelete(proven?: AccountDeletion) {
    if (!userDb) return;
    setDeleting(true);
    try {
      const isEmptied = await withoutSync(() =>
        deleteWholeAccount(userDb, proven ?? accountDeletion, !!proven),
      ).catch(async (err) => {
        // Nothing has been touched yet.
        if (!(err instanceof OldSignInError) || proven) throw err;
        await askOwner().catch((cause) => {
          const reason = clerkErrorMessage(cause, err.message);
          throw new Error(`Your account was not deleted. ${reason}`, { cause });
        });
      });
      if (isEmptied === undefined) return;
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

  const proveAndDelete = ({ owner, deletion }: NonNullable<typeof asked>) =>
    run(async () => {
      // The button is off then, but not the field.
      if (!userDb) throw new SignInError(NOT_OPEN);
      await owner.prove(way, secret);
      forgetOwner();
      await handleDelete(deletion);
    }, "That did not work. Please try again.");

  return (
    <Dialog
      visible={visible}
      onClose={close}
      title="Delete Account"
      hasField
      actions={
        <View className="flex-row gap-2">
          <Button
            className="flex-1"
            variant="outline"
            label="Cancel"
            onPress={close}
            disabled={isBusy}
          />
          <Button
            className="flex-1"
            variant="destructive"
            label={deleting ? "Deleting..." : loading ? "Please wait..." : "Delete Account"}
            onPress={() => (asked ? proveAndDelete(asked) : handleDelete())}
            disabled={isBusy || !userDb}
          />
        </View>
      }
    >
      {asked ? (
        <ProveOwner
          owner={asked.owner}
          way={way}
          secret={secret}
          onChangeSecret={setSecret}
          sent={sent}
          error={error}
          isBusy={isBusy}
          onChoose={(next) => choose(next, asked.owner)}
          onSendCode={() => sendCode(asked.owner)}
          onSubmit={() => proveAndDelete(asked)}
        />
      ) : (
        <>
          <Text className="mt-1 text-sm text-foreground">
            This permanently deletes your account, all its data in the cloud and the data on this
            device: lists, flashcards, history, books and notes. It cannot be undone.
          </Text>
          <Text className="mt-2 text-sm text-muted-foreground">
            To keep a copy, close this and use Export Data first.
          </Text>
        </>
      )}
    </Dialog>
  );
}

interface ProveOwnerProps {
  owner: OwnerCheck;
  way: OwnerCheck["ways"][number];
  secret: string;
  onChangeSecret: (secret: string) => void;
  /** How many codes were sent. */
  sent: number;
  error: string;
  isBusy: boolean;
  onChoose: (way: OwnerCheck["ways"][number]) => void;
  onSendCode: () => void;
  onSubmit: () => void;
}

/** In the place of the text, if the sign-in is not recent. The account is deleted right after it. */
function ProveOwner({
  owner,
  way,
  secret,
  onChangeSecret,
  sent,
  error,
  isBusy,
  onChoose,
  onSendCode,
  onSubmit,
}: ProveOwnerProps) {
  const field = { value: secret, onChangeText: onChangeSecret, onSubmitEditing: onSubmit };
  return (
    <View className="mt-1">
      <AnnouncedText className="mb-3 text-sm text-foreground">
        {way === "password"
          ? "To be sure that it is you, enter your password. Your account is then deleted for good."
          : "To be sure that it is you, enter the code from the email. Your account is then deleted for good."}
      </AnnouncedText>
      {way === "password" ? (
        <PasswordField {...field} autoComplete="current-password" autoFocus />
      ) : (
        <>
          {sent > 0 && (
            <CodeSent
              sent={sent}
            >{`We sent a ${sent > 1 ? "new " : ""}code to ${owner.email}`}</CodeSent>
          )}
          <CodeField {...field} />
        </>
      )}
      <FormError error={error} />
      {way === "code" && (
        <Button
          size="sm"
          variant="ghost"
          label={sent > 0 ? "Resend code" : "Send code"}
          onPress={onSendCode}
          disabled={isBusy}
        />
      )}
      {owner.ways
        .filter((other) => other !== way)
        .map((other) => (
          <Button
            key={other}
            size="sm"
            variant="ghost"
            label={other === "code" ? "Send me a code instead" : "Use my password instead"}
            onPress={() => onChoose(other)}
            disabled={isBusy}
          />
        ))}
      {way === "code" && (
        <Text className="mt-2 text-xs text-muted-foreground">
          If no email comes, sign out, sign in again and then delete the account. You are not asked
          for a code then.
        </Text>
      )}
    </View>
  );
}
