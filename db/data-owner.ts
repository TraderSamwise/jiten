/**
 * Whose data this device's database holds, kept in that database: it outlives a
 * sign-out, and cannot come apart from the rows it is about. Anything that sends
 * or replaces rows can ask here first. Null before the first sign-in.
 */
import AsyncStorage from "@react-native-async-storage/async-storage";
import { getSyncMeta, setSyncMeta } from "./sync-local";
import { DATA_OWNER_KEY } from "./sync-helpers";
import type { WrappedUserDb } from "./user-db";

/** Where builds before JTN-54 kept it. */
const OLD_KEY = "last_signed_in_user";

export async function getDataOwner(db: WrappedUserDb): Promise<string | null> {
  const owner = await getSyncMeta(db, DATA_OWNER_KEY);
  if (owner) return owner;
  const old = await AsyncStorage.getItem(OLD_KEY);
  // If the database cannot store it, it stays where it is. Its owner still gets in.
  if (old)
    await setDataOwner(db, old).catch((err) =>
      console.warn("[DataOwner] Could not move the old record:", err),
    );
  return old;
}

export async function setDataOwner(db: WrappedUserDb, userId: string): Promise<void> {
  await setSyncMeta(db, DATA_OWNER_KEY, userId);
  await AsyncStorage.removeItem(OLD_KEY);
}

export async function clearDataOwner(db: WrappedUserDb): Promise<void> {
  await AsyncStorage.removeItem(OLD_KEY);
  await db.runAsync("DELETE FROM sync_meta WHERE key = ?", [DATA_OWNER_KEY]);
}
