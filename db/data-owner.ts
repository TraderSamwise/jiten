/**
 * Whose data this device's database holds, kept in that database: it outlives a
 * sign-out, and cannot come apart from the rows it is about. Anything that sends
 * or replaces rows can ask here first. Null before the first sign-in.
 */
import AsyncStorage from "@react-native-async-storage/async-storage";
import { clerkInstance } from "@/lib/clerk-instance";
import { UNTOUCHED_DATE } from "@/lib/seed-default-lists";
import { noteOwnSessions } from "./cleared-history";
import { EPOCH, setSyncMeta, writeForSure } from "./sync-local";
import { DATA_OWNER_KEY, forgetCloud, LOCAL_APPEND_TABLES, REMOVED_BOOK_KEY } from "./sync-helpers";
import type { WrappedUserDb } from "./user-db";

/** Where builds before JTN-54 kept it. */
const OLD_KEY = "last_signed_in_user";

/**
 * Ends the record of an owner. An account is one of a single instance of the sign-in service, and
 * its cloud is of no other. A record that ends otherwise, or names none as older builds did, is
 * of no account here.
 */
const ofThisInstance = () => `@${clerkInstance()}`;

/** One row whether or not there is an owner, as native gives none for a read that failed. */
async function readOwner(db: WrappedUserDb): Promise<string | null> {
  const row = await db.getFirstAsync<{ owner: string | null }>(
    "SELECT (SELECT value FROM sync_meta WHERE key = ?) AS owner",
    [DATA_OWNER_KEY],
  );
  if (!row) throw new Error("The database could not say whose data it holds.");
  return row.owner;
}

/** The user id of an account of this instance. Without one the data is local. */
export async function getDataOwner(db: WrappedUserDb): Promise<string | null> {
  const record = await readOwner(db);
  const ending = ofThisInstance();
  return record?.endsWith(ending) ? record.slice(0, -ending.length) : null;
}

/** Whether an account was ever signed in to with this data, of whichever instance. */
export const hasHadOwner = async (db: WrappedUserDb): Promise<boolean> =>
  ((await readOwner(db)) ?? (await AsyncStorage.getItem(OLD_KEY))) !== null;

/** What `hasLocalData` passes over, and somebody left all the same: also what is marked deleted. */
const LEFT_BY_SOMEBODY = [
  ...[
    "review_marks",
    "primitive_note_assoc",
    "confusion_pairs",
    "furigana_pins",
    "course_progress",
  ],
  ...LOCAL_APPEND_TABLES.map((table) => table.name),
  "user_kanji_notes",
  `lists WHERE is_default = 0 OR study_position > 0`,
  `srs_cards WHERE updated_at > '${EPOCH}'`,
  `books WHERE is_default = 0 OR updated_at NOT IN (created_at, '${UNTOUCHED_DATE}')`,
];

/** For data without an owner: whether it can be another account's all the same. */
export async function mayBeAnothers(db: WrappedUserDb): Promise<boolean> {
  if (!(await hasHadOwner(db))) return false;
  const row = await db.getFirstAsync<{ found: number }>(
    `SELECT ${LEFT_BY_SOMEBODY.map((rows) => `EXISTS (SELECT 1 FROM ${rows})`).join(" OR ")} AS found`,
  );
  if (!row) throw new Error("The database could not be read.");
  return !!row.found;
}

/** Refuse to go on unless this device's data is recorded as belonging to `userId`. */
export async function requireOwner(db: WrappedUserDb, userId: string): Promise<void> {
  if ((await getDataOwner(db)) !== userId)
    throw new Error("The data on this device belongs to another account.");
}

const noteOwner = (db: WrappedUserDb, userId: string) =>
  setSyncMeta(db, DATA_OWNER_KEY, userId + ofThisInstance());

export async function setDataOwner(db: WrappedUserDb, userId: string): Promise<void> {
  await beginWithCloud(db);
  await noteOwner(db, userId);
  await AsyncStorage.removeItem(OLD_KEY);
}

/**
 * Data without an owner is new to the account's cloud, whatever was sent to that of an account of
 * another instance. Nor is it part of a history that the account has cleared.
 */
async function beginWithCloud(db: WrappedUserDb): Promise<void> {
  if (await getDataOwner(db)) return;
  // Which books were removed is no note of a cloud, and every cloud has to hear it.
  await forgetCloud(db, `key LIKE '${REMOVED_BOOK_KEY}%'`);
  await noteOwnSessions(db);
  // Written from `lists` again, as what the new cloud has is not known yet.
  await db.runAsync("DELETE FROM built_in_lists");
}

/**
 * Do away with what the next owner must not have and record that owner: all of it or nothing.
 * `clear` has to name every table, as nothing goes along with a row that it deletes.
 */
export async function changeDataOwner(
  db: WrappedUserDb,
  owner: string | null,
  clear: (tx: WrappedUserDb) => Promise<void>,
): Promise<void> {
  await writeForSure(
    db,
    async (tx) => {
      await clear(tx);
      if (owner) {
        await beginWithCloud(tx);
        await noteOwner(tx, owner);
      } else await tx.runAsync("DELETE FROM sync_meta WHERE key = ?", [DATA_OWNER_KEY]);
    },
    // Else SQLite looks at each row on its own: seconds for some hundred thousand reviews.
    { anyParent: true },
  );
  await AsyncStorage.removeItem(OLD_KEY);
}
