/** The sync engine's own bookkeeping and transactions on this device's database. */
import type { WrappedUserDb } from "./user-db";

export const EPOCH = "1970-01-01T00:00:00.000Z";
export const LAST_PULLED_AT_KEY = "last_pulled_at";
export const LAST_PUSHED_AT_KEY = "last_pushed_at";
export const LAST_SEEN_PUSH_VERSION_KEY = "last_seen_push_version";
/** The server's version when this device last knew all it holds, and when it compared. */
export const COMPARED_VERSION_KEY = "compared_version";
export const COMPARED_AT_KEY = "compared_at";

/** Rows asked for at once. A thousand cards are under a tenth of what the server will send. */
export const PAGE_SIZE = 1000;

export const shifted = (at: string, ms: number) => new Date(Date.parse(at) + ms).toISOString();
export const placeholdersFor = (values: readonly unknown[]) => values.map(() => "?").join(", ");

export async function getSyncMeta(db: WrappedUserDb, key: string): Promise<string | null> {
  const row = await db.getFirstAsync<{ value: string }>(
    "SELECT value FROM sync_meta WHERE key = ?",
    [key],
  );
  return row?.value ?? null;
}

export async function setSyncMeta(db: WrappedUserDb, key: string, value: string): Promise<void> {
  await db.runAsync("INSERT OR REPLACE INTO sync_meta (key, value) VALUES (?, ?)", [key, value]);
}

/**
 * Run `work` as one transaction, without checking parent rows if `anyParent`.
 * BEGIN is outside the inner try: it fails (on web) if the app has a transaction
 * open on this connection, and a ROLLBACK would undo the app's work.
 */
export async function writeTogether(
  db: WrappedUserDb,
  work: () => Promise<void>,
  anyParent = false,
): Promise<void> {
  // SQLite ignores this pragma inside a transaction, so it goes around it.
  if (anyParent) await db.runAsync("PRAGMA foreign_keys = OFF");
  try {
    await db.runAsync("BEGIN");
    try {
      await work();
      await db.runAsync("COMMIT");
    } catch (err) {
      await db.runAsync("ROLLBACK").catch(() => {});
      throw err;
    }
  } finally {
    if (anyParent) await db.runAsync("PRAGMA foreign_keys = ON");
  }
}
