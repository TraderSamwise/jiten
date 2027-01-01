/** The sync engine's own bookkeeping and transactions on this device's database. */
import { isClosedUserDbConnectionError, isDamageError, isStorageFullError } from "./db-errors";
import { generateId } from "./helpers";
import type { WrappedUserDb } from "./user-db";

export const EPOCH = "1970-01-01T00:00:00.000Z";

/** `sync_meta` key for whose data this is. Read and written by db/data-owner.ts. */
export const DATA_OWNER_KEY = "data_owner";
/** `sync_meta` key: the record of the owner that the rows in `built_in_lists` are of. */
export const ROWS_OF = "built_in_lists_of";
/**
 * `sync_meta` key for the versions of a built-in list in the cloud that what is here goes back to:
 * first the one that was last seen there, then those that this device wrote since, any of which
 * can have got there. Another one there is from a device that did not know of what was done here.
 */
export const KNOWN_VERSIONS = "built_in_known:";
/** `sync_meta` key for a book whose letter size was chosen here, and when, until the cloud has it. */
export const LETTER_SIZE_KEY = "letter_size:";
/**
 * `sync_meta` key for a book whose letter size got there, as this device learned, but which was
 * dated here since. By its date nobody can tell whether another device chose one after that.
 * It holds the version that got there.
 */
export const SIZE_UNSURE_KEY = "letter_size_unsure:";
/** `sync_meta` key: this build has noted each size here that the cloud did not have. */
export const SIZES_NOTED_KEY = "letter_sizes_noted";
/** `sync_meta` key for the place and the settings of each of those versions. */
export const VERSIONS_KEPT = "built_in_versions:";
/** `sync_meta` key for the settings of a list that this device had at the last sync (JSON). */
export const SETTINGS_HAD_KEY = "built_in_settings_had";
export const LAST_PULLED_AT_KEY = "last_pulled_at";
export const LAST_PUSHED_AT_KEY = "last_pushed_at";
export const LAST_SEEN_PUSH_VERSION_KEY = "last_seen_push_version";
/**
 * The server's version when this device last knew all it holds, and when it compared.
 * A new name for the first has every device compare once, after a compare missed something.
 */
export const COMPARED_VERSION_KEY = "compared_at_version";
export const COMPARED_AT_KEY = "compared_at";
/**
 * COMPARED_VERSION_KEY as noted only by builds that know `built_in_lists`. After an update, or after some
 * time on an older build, the two differ, and then what the cloud has in that table is unknown.
 */
export const LISTS_VERSION_KEY = "built_in_lists_at_version";
/** `moveCardsInCloud` has looked for cards that the cloud has under an old list id. */
export const CARDS_MOVED_KEY = "cards_moved_in_cloud";

const laterBy = (seconds: number) =>
  `COALESCE(strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+${seconds} seconds'), updated_at)`;

/**
 * Just after the version seen here. A device back after months must not win over what was
 * read on another since, which dating its changes today would do.
 */
export const NEXT_VERSION = laterBy(0.001);
/**
 * The same for a card that only moves to another list. Any other such change to a card adds
 * 1 ms, which is how a pull tells that there is nothing more to take.
 */
export const MOVED_VERSION = laterBy(0.005);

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

/** The transaction of a `writeForSure` is gone, or there is no room for it. */
export class NotStoredError extends Error {
  constructor() {
    super("The database could not store the change. Check that this device has storage left.");
    this.name = "NotStoredError";
  }
}

/**
 * Store what `work` writes whole or not at all. The only way to open a transaction, as the
 * rest of the app has to wait meanwhile: see `alone`, also for what `work` may use.
 * Rows are written without a look for their parents if `anyParent`.
 */
export function writeForSure<T>(
  db: WrappedUserDb,
  work: (tx: WrappedUserDb) => Promise<T>,
  { anyParent = false } = {},
): Promise<T> {
  return db.alone(async (own) => {
    // SQLite ignores this pragma inside a transaction, so it goes around it.
    if (anyParent) await own.runAsync("PRAGMA foreign_keys = OFF");
    try {
      return await transact(own, work);
    } finally {
      if (anyParent) await own.runAsync("PRAGMA foreign_keys = ON");
    }
  });
}

/**
 * Any statement can end the transaction, even a read that needs room, and native says nothing
 * of that or of a failed commit. What follows would be stored on its own. So a mark set first
 * is looked for after each read, each refused write and the commit, and without it all stops.
 */
async function transact<T>(db: WrappedUserDb, work: (tx: WrappedUserDb) => Promise<T>): Promise<T> {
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
  const stopIfLost = () => {
    if (lost) throw lost.reason;
  };
  const orLost = async (check: () => Promise<void>) => {
    try {
      await check();
    } catch (reason) {
      lost = { reason };
      throw reason;
    }
  };
  const read = async <R>(statement: () => Promise<R>): Promise<R> => {
    stopIfLost();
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
      stopIfLost();
      try {
        return await db.runAsync(sql, params);
      } catch (err) {
        await orLost(async () => {
          if (isStorageFullError(err) || isClosedUserDbConnectionError(err)) throw err;
          await checkMark();
          // Then the reason is known, and a large write could do more harm.
          if (!isDamageError(err)) await takeRoom();
        });
        throw err;
      }
    },
    alone: (more) => more(tx),
    sync: db.sync,
  };

  let result: T;
  await db.runAsync("BEGIN");
  try {
    await setSyncMeta(db, STORED_KEY, mark);
    result = await work(tx);
    stopIfLost();
    await db.runAsync("COMMIT");
  } finally {
    // Also after the commit: one that failed can leave the transaction open.
    await db.runAsync("ROLLBACK").catch(() => {});
  }
  await checkMark();
  if (tookRoom)
    await db.runAsync("DELETE FROM sync_meta WHERE key = ?", [ROOM_KEY]).catch(() => {});
  return result;
}
