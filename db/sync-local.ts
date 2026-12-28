/** The sync engine's own bookkeeping and transactions on this device's database. */
import { isClosedUserDbConnectionError, isStorageFullError } from "./db-errors";
import { generateId } from "./helpers";
import type { WrappedUserDb } from "./user-db";

export const EPOCH = "1970-01-01T00:00:00.000Z";
export const LAST_PULLED_AT_KEY = "last_pulled_at";
export const LAST_PUSHED_AT_KEY = "last_pushed_at";
export const LAST_SEEN_PUSH_VERSION_KEY = "last_seen_push_version";
/** The server's version when this device last knew all it holds, and when it compared. */
export const COMPARED_VERSION_KEY = "compared_version";
export const COMPARED_AT_KEY = "compared_at";

/** The mark of the last `writeForSure`. */
export const STORED_KEY = "last_change_stored";
/** Something large that `writeForSure` stores for a moment, to see that it can. */
const ROOM_KEY = "room";
const ROOM_BYTES = 256 * 1024;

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
  db: { runAsync: (sql: string) => Promise<unknown> },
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

/** The transaction of a `writeForSure` is gone, or there is no room for it. */
export class NotStoredError extends Error {
  constructor() {
    super("The database could not store the change. Check that this device has storage left.");
    this.name = "NotStoredError";
  }
}

/**
 * `writeTogether` for work that must be stored whole or not at all. Native says nothing of
 * a transaction that was undone or not committed, but a mark set first is then gone.
 *
 * `work` has to use the database it is given. Any statement can end the transaction, even
 * a read that needs room, and what follows would be stored on its own. So the mark is
 * looked for after each read and each refused write, and without it nothing more is done.
 */
export async function writeForSure<T>(
  db: WrappedUserDb,
  work: (tx: WrappedUserDb) => Promise<T>,
): Promise<T> {
  const mark = generateId();
  const checkMark = async () => {
    if ((await getSyncMeta(db, STORED_KEY)) !== mark) throw new NotStoredError();
  };

  // Native does not say why it refused a write. If there was no room for that one,
  // there is none for this either, now or at the commit, and then nothing is stored.
  let tookRoom = false;
  const takeRoom = async () => {
    if (tookRoom) return;
    tookRoom = true;
    await db
      .runAsync("INSERT OR REPLACE INTO sync_meta (key, value) VALUES (?, hex(zeroblob(?)))", [
        ROOM_KEY,
        ROOM_BYTES / 2,
      ])
      .catch((err) => {
        throw isStorageFullError(err) ? err : new NotStoredError();
      });
  };

  let lost: { reason: unknown } | null = null;
  const orLost = async (check: () => Promise<void>) => {
    try {
      await check();
    } catch (reason) {
      lost = { reason };
      throw reason;
    }
  };
  const read = async <R>(statement: () => Promise<R>): Promise<R> => {
    if (lost) throw lost.reason;
    try {
      return await statement();
    } finally {
      await orLost(checkMark);
    }
  };
  const tx: WrappedUserDb = {
    getAllAsync: (sql, params) => read(() => db.getAllAsync(sql, params)),
    getFirstAsync: (sql, params) => read(() => db.getFirstAsync(sql, params)),
    runAsync: async (sql, params) => {
      if (lost) throw lost.reason;
      try {
        return await db.runAsync(sql, params);
      } catch (err) {
        await orLost(async () => {
          if (isStorageFullError(err) || isClosedUserDbConnectionError(err)) throw err;
          await checkMark();
          await takeRoom();
        });
        throw err;
      }
    },
    alone: (more) => more(tx),
    sync: db.sync,
  };

  let result!: T;
  await writeTogether(db, async () => {
    await setSyncMeta(db, STORED_KEY, mark);
    result = await work(tx);
    if (lost) throw lost.reason;
  });
  // A commit that failed can leave the transaction open, with the mark still to be seen in it.
  await db.runAsync("ROLLBACK").catch(() => {});
  await checkMark();
  if (tookRoom)
    await db.runAsync("DELETE FROM sync_meta WHERE key = ?", [ROOM_KEY]).catch(() => {});
  return result;
}
