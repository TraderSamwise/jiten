/**
 * Whose data this device's database holds, kept in that database: it outlives a
 * sign-out, and cannot come apart from the rows it is about. Anything that sends
 * or replaces rows can ask here first. Null before the first sign-in.
 */
import AsyncStorage from "@react-native-async-storage/async-storage";
import { setSyncMeta, writeForSure } from "./sync-local";
import { DATA_OWNER_KEY } from "./sync-helpers";
import type { WrappedUserDb } from "./user-db";

/** Where builds before JTN-54 kept it. */
const OLD_KEY = "last_signed_in_user";

/** What those builds noted if the session ended before the user had chosen. It is no account. */
const SIGNED_OUT = "local";

/** One row whether or not there is an owner, as native gives none for a read that failed. */
async function readOwner(db: WrappedUserDb): Promise<string | null> {
  const row = await db.getFirstAsync<{ owner: string | null }>(
    "SELECT (SELECT value FROM sync_meta WHERE key = ?) AS owner",
    [DATA_OWNER_KEY],
  );
  if (!row) throw new Error("The database could not say whose data it holds.");
  return row.owner;
}

export async function getDataOwner(db: WrappedUserDb): Promise<string | null> {
  const owner = await readOwner(db);
  if (owner && owner !== SIGNED_OUT) return owner;
  const old = await AsyncStorage.getItem(OLD_KEY);
  if (old === SIGNED_OUT) return null;
  // If the database cannot store it, it stays where it is. Its owner still gets in.
  if (old)
    await setDataOwner(db, old).catch((err) =>
      console.warn("[DataOwner] Could not move the old record:", err),
    );
  return old;
}

/** Refuse to go on unless this device's data is recorded as belonging to `userId`. */
export async function requireOwner(db: WrappedUserDb, userId: string): Promise<void> {
  if ((await getDataOwner(db)) !== userId)
    throw new Error("The data on this device belongs to another account.");
}

export async function setDataOwner(db: WrappedUserDb, userId: string): Promise<void> {
  await setSyncMeta(db, DATA_OWNER_KEY, userId);
  await AsyncStorage.removeItem(OLD_KEY);
}

/** Do away with what the next owner must not have and record that owner: all of it or nothing. */
export async function changeDataOwner(
  db: WrappedUserDb,
  owner: string | null,
  clear: (tx: WrappedUserDb) => Promise<void>,
): Promise<void> {
  await writeForSure(db, async (tx) => {
    await clear(tx);
    if (owner) await setSyncMeta(tx, DATA_OWNER_KEY, owner);
    else await tx.runAsync("DELETE FROM sync_meta WHERE key = ?", [DATA_OWNER_KEY]);
  });
  await AsyncStorage.removeItem(OLD_KEY);
}
