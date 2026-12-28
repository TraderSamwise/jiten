import { isClosedUserDbConnectionError, isStorageFullError } from "@/db/db-errors";
import { STORAGE_FULL_MESSAGE } from "@/db/storage-full";
import { alert } from "@/lib/confirm";

/** Acts on the user's choice for a refresh, and says why if this device could not. */
export async function runSyncChoice(act: () => Promise<void>): Promise<void> {
  try {
    await act();
  } catch (err) {
    console.error("sync choice error:", err);
    // The account has left, or another window has the database and says so.
    if (isClosedUserDbConnectionError(err)) return;
    const reason = err instanceof Error ? err.message : String(err);
    alert("Sync failed", isStorageFullError(err) ? STORAGE_FULL_MESSAGE : reason);
  }
}
