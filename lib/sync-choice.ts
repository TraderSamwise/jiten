import { isClosedUserDbConnectionError, isStorageFullError } from "@/db/db-errors";
import { STORAGE_FULL_MESSAGE, wasStorageFullTold } from "@/db/storage-full";
import { alert } from "@/lib/confirm";

/** What the choice is about when the user refreshes. */
export const REFRESH_QUESTION = {
  title: "Unsaved Local Changes",
  description:
    "You have local changes that haven't been synced yet. Merge them with the cloud's data, or use only the cloud's data and lose them?",
};

/** Acts on the user's choice for a refresh, and says why if this device could not. */
export async function runSyncChoice(act: () => Promise<void>): Promise<void> {
  const startedAt = Date.now();
  try {
    await act();
  } catch (err) {
    console.error("sync choice error:", err);
    // The account has left, or another window has the database and says so.
    if (isClosedUserDbConnectionError(err)) return;
    const isFull = isStorageFullError(err);
    if (isFull && wasStorageFullTold(startedAt)) return;
    const reason = err instanceof Error ? err.message : String(err);
    alert("Sync failed", isFull ? STORAGE_FULL_MESSAGE : reason);
  }
}
