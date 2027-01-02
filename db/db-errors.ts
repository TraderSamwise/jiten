import { SYNC_UNAVAILABLE } from "@/lib/sync-unavailable";
import { isElsewhereError } from "./web-lock";

/**
 * The database is gone from under the caller: its account has left, or another window
 * has it now. Nothing is wrong with it. Also as the cause of Drizzle's error around it.
 */
export function isClosedUserDbConnectionError(err: unknown): boolean {
  if (isElsewhereError(err)) return true;
  const cause = (err as { cause?: unknown } | null | undefined)?.cause;
  return [err, cause].some((e) =>
    (e instanceof Error ? e.message : String(e)).includes("Null connection"),
  );
}

const userDbErrors = new WeakSet<object>();

/** Notes that the user's own database gave it, for only that one may ever be offered a reset. */
export const noteUserDbError = (err: unknown) => void userDbErrors.add(Object(err));

/** Also as the cause of Drizzle's error around it. */
export const isUserDbError = (err: unknown) =>
  [err, (err as { cause?: unknown } | null | undefined)?.cause].some((e) =>
    userDbErrors.has(Object(e)),
  );

/**
 * The browser's quota or the disk is used up. Native cannot tell: it drops the reason.
 * Also as the cause of Drizzle's error around it.
 */
export function isStorageFullError(err: unknown): boolean {
  const cause = (err as { cause?: unknown } | null | undefined)?.cause;
  return [err, cause].some((e) => /database or disk is full/i.test(String(e)));
}

/** Says nothing of the data here, as a hard sync may be about to clear it, or have done so. */
const SERVER_FULL_MESSAGE =
  "Your space in the cloud is full, so nothing new can be stored there. Please write to us: the address is on the support page.";

/** SQLite words it as it does for a full device, and then the user would clear the wrong one. */
export const isServerFullError = (err: unknown) =>
  err instanceof Error &&
  err.name.startsWith("Libsql") &&
  (isStorageFullError(err) || (err as { code?: unknown }).code === "SQLITE_FULL");

/** What the user is told if the cloud takes nothing new from them, or null for any other error. */
export function serverRefusalMessage(err: unknown): string | null {
  if (isServerFullError(err)) return SERVER_FULL_MESSAGE;
  // The host's word once the reads or writes of the month are used up.
  return (err as { code?: unknown } | null)?.code === "BLOCKED" ? SYNC_UNAVAILABLE : null;
}

/** SQLite met a page that makes no sense. Also as the cause of Drizzle's error around it. */
export function isDamageError(err: unknown): boolean {
  const cause = (err as { cause?: unknown } | null | undefined)?.cause;
  return [err, cause].some((e) => /malformed/i.test(String(e)));
}

// How a failed web DB open should be treated. "lock" = another tab holds the
// OPFS sync-access handle (recognised release messages). "io" = a raw
// SQLITE_IOERR (code 10) which on web is almost always that same contention
// surfacing after the release handshake timed out while the holder was busy.
// Both are transient and retry-worthy — neither should jump straight to the
// destructive recovery screen. "not-loaded" = SQLite itself or its worker did not
// arrive, which says nothing of the database. "fatal" = anything else.
export type OpenFailure = "lock" | "io" | "not-loaded" | "fatal";

export function classifyOpenError(err: unknown): OpenFailure {
  const msg = String(err);
  // First, as the browser's own reason is in it, and that of a file cut short has "code 10".
  if (msg.includes("SQLite could not be loaded")) return "not-loaded";
  if (
    msg.includes("createSyncAccessHandle") ||
    msg.includes("NoModificationAllowedError") ||
    msg.includes("Access Handles cannot be created") ||
    msg.includes("Invalid VFS state")
  ) {
    return "lock";
  }
  // Match code 10 as a whole token so "code 100"/"code 101" (unrelated) don't
  // get mistaken for the code-10 disk-I/O error.
  if (msg.includes("disk I/O error") || /\bcode\s+10\b/.test(msg)) return "io";
  return "fatal";
}
