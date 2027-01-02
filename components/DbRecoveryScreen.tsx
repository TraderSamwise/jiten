import { useState, useEffect, useRef } from "react";
import { View, ScrollView, Platform, StyleSheet, Text } from "react-native";
import * as SQLite from "expo-sqlite";
import { isDamageError } from "@/db/db-errors";
import { getDataOwner } from "@/db/data-owner";
import { getSyncMeta } from "@/db/sync-local";
import { recovery, type PhoneRecovery } from "@/db/phone-recovery";
import type { WrappedUserDb } from "@/db/user-db";
import { rescueBackupFile } from "@/lib/backup-file";
import { STORAGE_FULL_MESSAGE } from "@/db/storage-full";
import { alert, confirm } from "@/lib/confirm";
import { type BackupOutcome, describeUnread } from "@/lib/data-backup";
import type { MadeFile } from "@/lib/file-transfer";
import { withShortFile } from "@/lib/read-around-damage";
import { restartApp } from "@/lib/restart-app";
import { forgetOldLibrary } from "@/lib/website-library";
import { withLimit } from "@/lib/with-limit";
import { Pressable } from "@/components/ui/pressable";

/** The `source` of an error for which the database does not open. */
export const DATABASE_INIT = "Database Init";

interface RecoveryError {
  message: string;
  source: string;
  stack?: string;
}

interface DbRecoveryScreenProps {
  error: RecoveryError;
  /** Where another try may open it. */
  onRetry?: () => void;
  onDismiss: () => void;
}

// Module-level DB ref — set by user-provider after init
let recoveryDb: WrappedUserDb | null = null;
// Module-level auth state — set by app layout after auth loads, and null until then
let isUserSignedIn: boolean | null = null;
export function setRecoveryDb(db: WrappedUserDb | null) {
  recoveryDb = db;
}

export function getRecoveryDb(): WrappedUserDb | null {
  return recoveryDb;
}

export function setRecoverySignedIn(signedIn: boolean) {
  isUserSignedIn = signedIn;
}

async function saveBackup(backup: MadeFile) {
  try {
    await backup.share();
  } catch (err) {
    alert("Export failed", err instanceof Error ? err.message : String(err));
  }
}

/** False if all is still as it was. */
async function resetDatabase(): Promise<boolean> {
  if (Platform.OS === "web") {
    forgetOldLibrary();
    try {
      await SQLite.deleteDatabaseAsync("user.db");
    } catch {
      try {
        const root = await navigator.storage.getDirectory();
        await root.removeEntry("user.db");
      } catch {}
    }
    window.location.reload();
    return true;
  }
  try {
    await recovery.phone?.reset();
  } catch (err) {
    console.error("[Recovery] Reset failed:", err);
    alert("Not reset", "Nothing was deleted. Please close Jiten, open it again and try once more.");
    return false;
  }
  await restartApp("Please close and reopen the app to complete the reset.");
  return true;
}

/** A connection of the app that is still at work can keep the one of this screen waiting. */
const OPEN_LIMIT_MS = 10_000;

export function DbRecoveryScreen({ error, onRetry, onDismiss }: DbRecoveryScreenProps) {
  const dark = Platform.OS === "web" ? document.documentElement.classList.contains("dark") : false;
  const s = dark ? darkStyles : styles;

  const { phone } = recovery;
  const [backupState, setBackupState] = useState<"opening" | "idle" | "running" | "done" | "no-db">(
    phone ? "opening" : recoveryDb ? "idle" : "no-db",
  );
  const [backup, setBackup] = useState<(BackupOutcome & MadeFile) | null>(null);
  /**
   * When this device last synced: undefined if that is not known, null if it never did with an
   * account that can be signed in to now.
   */
  const [lastSync, setLastSync] = useState<string | null>();
  const [showStack, setShowStack] = useState(false);

  /** The data is sound then, and a reset would lose it for nothing. */
  const [isFull, setIsFull] = useState(error.message === STORAGE_FULL_MESSAGE);
  const isShown = useRef(true);
  const closeOnPhone = useRef<(() => Promise<void>) | null>(null);

  const readLastSync = async () => {
    // Alone, as a read that fails must not reload the page.
    const at = await recoveryDb?.alone((own) =>
      withShortFile(own, async (db) =>
        (await getDataOwner(db)) ? getSyncMeta(db, "last_sync_completed_at") : null,
      ),
    );
    if (isShown.current) setLastSync(at && formatTimeAgo(new Date(at)));
  };

  const release = async () => {
    const close = closeOnPhone.current;
    closeOnPhone.current = null;
    await close?.().catch(() => {});
  };

  /** What can be read is offered for a backup before anything that takes it away. */
  const openOnPhone = async (from: PhoneRecovery) => {
    setBackupState("opening");
    const open = async () => {
      if ((await from.lacksRoom()) && isShown.current) setIsFull(true);
      const { db, close } = await from.open();
      // One that was asked for earlier can come late, when there is another.
      if (!isShown.current || closeOnPhone.current) return close();
      closeOnPhone.current = close;
      recoveryDb = db;
      setBackupState("idle");
    };
    // It may still open after that, and is offered then.
    await withLimit(open(), OPEN_LIMIT_MS).catch((err) => {
      console.warn("[Recovery] Could not open the database:", err);
      setBackupState("no-db");
    });
  };

  useEffect(() => {
    isShown.current = true;
    const start = phone ? openOnPhone(phone) : Promise.resolve();
    start
      .then(readLastSync)
      .catch((err) => console.warn("[Recovery] Could not read the last sync:", err));
    return () => {
      isShown.current = false;
      if (!phone) return;
      recoveryDb = null;
      release();
    };
  }, []);

  const isBusy = backupState === "opening" || backupState === "running";

  const askAndReset = async (title: string) => {
    if (!(await confirm(title, describeLoss(isUserSignedIn, lastSync)))) return;
    await release();
    if ((await resetDatabase()) || !phone) return;
    // One that came late meanwhile was closed by the reset.
    await release();
    await openOnPhone(phone);
  };

  const runBackup = async () => {
    if (!recoveryDb) return;
    setBackupState("running");
    try {
      setBackup(await recoveryDb.alone(rescueBackupFile));
      setBackupState("done");
    } catch (err) {
      console.error("[Recovery] Backup failed entirely:", err);
      alert("The backup could not be made", err instanceof Error ? err.message : String(err));
      setBackupState("idle");
    }
  };

  const canSyncBack = isUserSignedIn === true && lastSync !== null;

  return (
    <ScrollView style={s.container} contentContainerStyle={s.content}>
      <Text style={s.title}>Database Error</Text>

      <View style={s.section}>
        <Text style={s.sectionTitle}>{error.source}</Text>
        <Text style={s.errorMessage}>{isFull ? STORAGE_FULL_MESSAGE : error.message}</Text>
      </View>

      {error.stack && (
        <Pressable onPress={() => setShowStack(!showStack)} aria-expanded={showStack}>
          <Text style={s.toggleText}>{showStack ? "Hide" : "Show"} Stack Trace</Text>
        </Pressable>
      )}
      {error.stack && showStack && (
        <View style={s.section}>
          <Text style={s.stackTrace}>{error.stack}</Text>
        </View>
      )}

      {/* Recovery instructions */}
      {!isFull && (
        <View style={s.section}>
          <Text style={s.sectionTitle}>How to recover</Text>
          <Text style={s.infoText}>
            {onRetry &&
              'First tap "Try Again": what was in the way may be gone by now. Only if that does not help, go on with these steps.\n\n'}
            {describeCloudCopy(isUserSignedIn, lastSync)}
            {"\n\n"}
            <Text style={s.stepLabel}>Step 1:</Text> Download a local backup below.{" "}
            {lastSync === null
              ? "Your data is only on this device."
              : "Changes made since the last sync, your review history and your game scores are only on this device."}
            {"\n\n"}
            <Text style={s.stepLabel}>Step 2:</Text>{" "}
            {canSyncBack
              ? 'Tap "Force Sync". This resets the local database and downloads your synced data again.'
              : 'Tap "Reset Database" to clear the corruption. If you use cloud sync, then sign in to download your synced data again.'}
            {"\n\n"}
            <Text style={s.stepLabel}>Step 3:</Text> Import the backup in Settings.
          </Text>
          {!(canSyncBack && lastSync) && (
            <Text style={s.warningText}>
              Without a backup or cloud sync, resetting will permanently delete all local data.
            </Text>
          )}
        </View>
      )}

      {/* Backup section */}
      <View style={s.section}>
        <Text style={s.sectionTitle}>Local Backup</Text>
        {backupState === "opening" && (
          <Text style={s.infoText}>Looking for what can be backed up...</Text>
        )}
        {backupState === "no-db" && (
          <Text style={s.infoText}>Database could not be opened. Backup is not available.</Text>
        )}
        {backupState === "idle" && (
          <Text style={s.infoText}>
            Attempt to back up your data before resetting. This reads each table individually — even
            if some fail, you'll get a partial backup.
          </Text>
        )}
        {backupState === "running" && <Text style={s.infoText}>Backing up tables...</Text>}
        {backupState === "done" && backup && (
          <Text style={s.successText}>
            Backed up {backup.succeeded.length} table{backup.succeeded.length !== 1 ? "s" : ""}
            {backup.unread.length > 0 && `. Could not be read: ${describeUnread(backup)}`}
            {(error.source === DATABASE_INIT || isDamageError(error.message)) &&
              ". What was already lost is not in it."}
          </Text>
        )}
      </View>

      {/* Actions */}

      {onRetry && backupState !== "running" && (
        <Pressable style={s.button} onPress={onRetry}>
          <Text style={s.buttonText}>Try Again</Text>
          <Text style={s.buttonSubtext}>Open it once more. Nothing is deleted</Text>
        </Pressable>
      )}

      {/* In front of whatever takes the data away */}
      {backupState === "idle" && (
        <Pressable style={s.button} onPress={runBackup}>
          <Text style={s.buttonText}>Back Up Data</Text>
          <Text style={s.buttonSubtext}>Save lists, flashcards, and books as a JSON file</Text>
        </Pressable>
      )}

      {backupState === "done" && backup && (
        <Pressable style={s.button} onPress={() => saveBackup(backup)}>
          <Text style={s.buttonText}>Download Backup</Text>
          <Text style={s.buttonSubtext}>
            {backup.succeeded.length} table{backup.succeeded.length !== 1 ? "s" : ""} backed up
            {backup.unread.length > 0 ? ", not all of it" : ""}
          </Text>
        </Pressable>
      )}

      {/* Force sync — primary action for signed-in users */}
      {canSyncBack && !isFull && !isBusy && (
        <Pressable style={s.buttonSuccess} onPress={() => askAndReset("Force Sync?")}>
          <Text style={s.buttonText}>Force Sync</Text>
          <Text style={s.buttonSubtext}>Reset local database and restore from cloud</Text>
        </Pressable>
      )}

      {/* Sign in — a page of its own, which a database that fails to open would cover too */}
      {isUserSignedIn === false && error.source !== DATABASE_INIT && (
        <Pressable
          style={s.buttonSuccess}
          onPress={() => {
            if (Platform.OS === "web") {
              window.location.href = "/sign-in";
            }
            // On native, auth is handled differently — user can dismiss and navigate
          }}
        >
          <Text style={s.buttonText}>Sign In</Text>
          <Text style={s.buttonSubtext}>
            {lastSync
              ? "Sign in to restore your data from the cloud"
              : "Enable cloud sync to protect your data"}
          </Text>
        </Pressable>
      )}

      {!isFull && !isBusy && (
        <Pressable style={s.buttonDanger} onPress={() => askAndReset("Reset Database?")}>
          <Text style={s.buttonText}>Reset Database</Text>
          <Text style={s.buttonSubtext}>
            {canSyncBack
              ? "Delete local data (synced data stays in the cloud)"
              : "Delete all local data — cannot be undone"}
          </Text>
        </Pressable>
      )}

      <Pressable style={s.buttonOutline} onPress={onDismiss}>
        <Text style={s.buttonOutlineText}>Dismiss</Text>
        <Text style={s.buttonOutlineSubtext}>Continue using the app without fixing</Text>
      </Pressable>
    </ScrollView>
  );
}

function describeCloudCopy(signedIn: boolean | null, lastSync: string | null | undefined) {
  const account =
    signedIn === null
      ? "It is not known whether you are signed in."
      : signedIn
        ? "You are signed in."
        : "You are not signed in.";
  const synced =
    lastSync === undefined
      ? "It is not known when this device last synced."
      : lastSync
        ? `This device last synced ${lastSync}, and the cloud has your data as of then.`
        : "There is no cloud backup of the data on this device.";
  return `${account} ${synced}`;
}

/** For the question before a reset. */
function describeLoss(signedIn: boolean | null, lastSync: string | null | undefined) {
  const all = "Everything on this device is lost: your lists, cards, books and notes.";
  if (lastSync === null) return `${all} There is no copy of it in the cloud.`;
  if (lastSync === undefined)
    return `${all} Only what is in the cloud comes back, and it is not known when this device last synced.`;
  return signedIn
    ? `What you did since the last sync, ${lastSync}, is lost, and so are your review history and your game scores. The rest comes back from the cloud, with the account that it was synced to.`
    : `${all} What was synced ${lastSync} comes back once you sign in.`;
}

function formatTimeAgo(date: Date): string {
  const seconds = Math.floor((Date.now() - date.getTime()) / 1000);
  // The clock was ahead then, or is behind now.
  if (seconds < 0) return "some time ago";
  if (seconds < 60) return "just now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: "#fff",
  },
  content: {
    padding: 20,
    paddingTop: 60,
  },
  title: {
    fontSize: 22,
    fontWeight: "700",
    color: "#d32f2f",
    marginBottom: 16,
  },
  section: {
    marginBottom: 12,
    padding: 12,
    backgroundColor: "#f5f5f5",
    borderRadius: 8,
  },
  sectionTitle: {
    fontSize: 13,
    fontWeight: "600",
    color: "#666",
    marginBottom: 4,
  },
  errorMessage: {
    fontSize: 14,
    color: "#d32f2f",
    fontFamily: "monospace",
  },
  stackTrace: {
    fontSize: 10,
    color: "#666",
    fontFamily: "monospace",
  },
  toggleText: {
    fontSize: 13,
    color: "#1976D2",
    marginBottom: 8,
  },
  infoText: {
    fontSize: 14,
    color: "#333",
  },
  successText: {
    fontSize: 14,
    color: "#2e7d32",
  },
  warningText: {
    fontSize: 13,
    color: "#bf360c",
    marginTop: 8,
  },
  stepLabel: {
    fontWeight: "700",
  },
  button: {
    backgroundColor: "#1976D2",
    padding: 14,
    borderRadius: 8,
    alignItems: "center",
    marginTop: 12,
  },
  buttonSuccess: {
    backgroundColor: "#2e7d32",
    padding: 14,
    borderRadius: 8,
    alignItems: "center" as const,
    marginTop: 12,
  },
  buttonDanger: {
    backgroundColor: "#d32f2f",
    padding: 14,
    borderRadius: 8,
    alignItems: "center" as const,
    marginTop: 12,
  },
  buttonText: {
    color: "#fff",
    fontSize: 16,
    fontWeight: "600",
  },
  buttonSubtext: {
    color: "rgba(255,255,255,0.8)",
    fontSize: 12,
    marginTop: 2,
  },
  buttonOutline: {
    borderWidth: 1,
    borderColor: "#1976D2",
    padding: 14,
    borderRadius: 8,
    alignItems: "center",
    marginTop: 12,
  },
  buttonOutlineText: {
    color: "#1976D2",
    fontSize: 16,
    fontWeight: "600",
  },
  buttonOutlineSubtext: {
    color: "#666",
    fontSize: 12,
    marginTop: 2,
  },
});

const darkStyles = StyleSheet.create({
  ...styles,
  container: { flex: 1, backgroundColor: "#0a0a0a" },
  section: { marginBottom: 12, padding: 12, backgroundColor: "#1a1a1a", borderRadius: 8 },
  sectionTitle: { fontSize: 13, fontWeight: "600", color: "#999", marginBottom: 4 },
  errorMessage: {
    fontSize: 14,
    color: "#ef5350",
    fontFamily: "monospace",
  },
  stackTrace: {
    fontSize: 10,
    color: "#999",
    fontFamily: "monospace",
  },
  toggleText: {
    fontSize: 13,
    color: "#42a5f5",
    marginBottom: 8,
  },
  infoText: {
    fontSize: 14,
    color: "#ccc",
  },
  successText: {
    fontSize: 14,
    color: "#66bb6a",
  },
  warningText: {
    fontSize: 13,
    color: "#ff9800",
    marginTop: 8,
  },
  title: { fontSize: 22, fontWeight: "700", color: "#ef5350", marginBottom: 16 },
  buttonOutline: {
    borderWidth: 1,
    borderColor: "#1976D2",
    padding: 14,
    borderRadius: 8,
    alignItems: "center",
    marginTop: 12,
  },
  buttonOutlineText: { color: "#42a5f5", fontSize: 16, fontWeight: "600" },
  buttonOutlineSubtext: { color: "#888", fontSize: 12, marginTop: 2 },
});
