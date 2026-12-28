/** The sync engine's own bookkeeping and transactions on this device's database. */
import { generateId } from "./helpers";
import type { WrappedUserDb } from "./user-db";

export const EPOCH = "1970-01-01T00:00:00.000Z";
export const LAST_PULLED_AT_KEY = "last_pulled_at";
export const LAST_PUSHED_AT_KEY = "last_pushed_at";
export const LAST_SEEN_PUSH_VERSION_KEY = "last_seen_push_version";
/** The mark of the last `writeForSure`. */
export const STORED_KEY = "last_change_stored";
/** Something large that `writeForSure` stores for a moment, to see that it can. */
const ROOM_KEY = "room";
const ROOM_BYTES = 256 * 1024;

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

/**
 * `writeTogether` for work that must be stored whole or not at all. Native says nothing of
 * a transaction that was undone or not committed, but a mark set first is then gone.
 * After a write is refused, `work` may leave it out and go on only if `mayGoOn` passes.
 */
export async function writeForSure<T>(
  db: WrappedUserDb,
  work: (mayGoOn: () => Promise<void>) => Promise<T>,
): Promise<T> {
  const mark = generateId();
  const notStored = () =>
    new Error("The database could not store the change. Check that this device has storage left.");
  const checkMark = async () => {
    if ((await getSyncMeta(db, STORED_KEY)) !== mark) throw notStored();
  };
  let tookRoom = false;
  // Native does not say why it refused a write. If there was no room for that one,
  // there is none for this either, now or at the commit, and then nothing is stored.
  const mayGoOn = async () => {
    await checkMark();
    if (tookRoom) return;
    tookRoom = true;
    await db
      .runAsync("INSERT OR REPLACE INTO sync_meta (key, value) VALUES (?, hex(zeroblob(?)))", [
        ROOM_KEY,
        ROOM_BYTES / 2,
      ])
      .catch(() => {
        throw notStored();
      });
  };
  let result!: T;
  await writeTogether(db, async () => {
    await setSyncMeta(db, STORED_KEY, mark);
    result = await work(mayGoOn);
  });
  // A commit that failed can leave the transaction open, with the mark still to be seen in it.
  await db.runAsync("ROLLBACK").catch(() => {});
  await checkMark();
  if (tookRoom)
    await db.runAsync("DELETE FROM sync_meta WHERE key = ?", [ROOM_KEY]).catch(() => {});
  return result;
}
