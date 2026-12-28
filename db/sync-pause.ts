/**
 * No sync for a while, once the cloud is told to remove an account's rows. That request, and
 * the one that deletes the account, can still arrive after the app has given up on them. Kept
 * in the database, as the app can end meanwhile, or another window take over.
 */
import { getSyncMeta, setSyncMeta } from "./sync-local";
import type { WrappedUserDb } from "./user-db";

const PAUSED_UNTIL_KEY = "sync_paused_until";
/** Longer than all of those requests together may take. */
const PAUSE_MS = 5 * 60_000;

export const pauseSync = (db: WrappedUserDb) =>
  setSyncMeta(db, PAUSED_UNTIL_KEY, String(Date.now() + PAUSE_MS));

export const endSyncPause = (db: WrappedUserDb) =>
  db.runAsync("DELETE FROM sync_meta WHERE key = ?", [PAUSED_UNTIL_KEY]);

export class SyncPausedError extends Error {
  constructor() {
    super(
      "Syncing waits for a few minutes, as you were deleting your account. Your data is still on this device.",
    );
    this.name = "SyncPausedError";
  }
}

export async function requireNoSyncPause(db: WrappedUserDb): Promise<void> {
  const left = Number(await getSyncMeta(db, PAUSED_UNTIL_KEY)) - Date.now();
  // More than that is left only if the clock was set back.
  if (left > 0 && left <= PAUSE_MS) throw new SyncPausedError();
}
