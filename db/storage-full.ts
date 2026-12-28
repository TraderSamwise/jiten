/** On web, a write that finds no room is undone by SQLite, and the database is sound. */
import { alert } from "@/lib/confirm";
import { captureException } from "@/lib/sentry";

export const STORAGE_FULL_MESSAGE =
  "There is no storage left for Jiten on this device. Nothing new can be saved until you free up some space.";

/** Syncs keep trying meanwhile, and each alert holds the page until it is closed. */
const TELL_AGAIN_MS = 5 * 60_000;
let toldAt = -Infinity;

/** So that who asked for the work behind it is told once, not twice. */
export const wasStorageFullTold = (since: number) => toldAt >= since;

/** Not the recovery screen, nor a reload: neither makes room, and a reset loses everything. */
export function reportStorageFull(err: unknown, sql?: string) {
  if (Date.now() - toldAt < TELL_AGAIN_MS) return;
  captureException(err, {
    tags: { type: "database", refused: "true" },
    extra: { sql: sql?.slice(0, 500) },
  });
  alert("Storage full", STORAGE_FULL_MESSAGE);
  // After the alert, as time passes while it is open.
  toldAt = Date.now();
}
