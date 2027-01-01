import { ANDROID_DATABASE_PATH, IOS_LIBRARY_PATH } from "@op-engineering/op-sqlite";
import { File } from "expo-file-system";
import { Platform } from "react-native";

export const USER_DB = "user.db";
/** What a reset took out of use. See "A reset on a phone" in docs/ARCHITECTURE.md. */
const ASIDE = "user-aside.db";
/** The same, until the database in its place has opened once. */
const NEWLY_ASIDE = "user-newly-aside.db";
const UNOPENED = "user-unopened.db";

/** The database last: with it gone, SQLite would throw away a journal that is still there. */
const SUFFIXES = ["-wal", "-shm", "-journal", ""];

// Not through expo-sqlite, which looks for its databases in another folder than this driver.
const fileOf = (name: string) => {
  const folder = Platform.OS === "ios" ? IOS_LIBRARY_PATH : ANDROID_DATABASE_PATH;
  return new File(`file://${folder.replace(/\/$/, "")}/${name}`);
};

/** All of its files or none. What had the name before is gone then. */
function rename(from: string, to: string) {
  for (const suffix of SUFFIXES) {
    const old = fileOf(to + suffix);
    if (old.exists) old.delete();
  }
  const moved: string[] = [];
  try {
    for (const suffix of SUFFIXES) {
      const file = fileOf(from + suffix);
      if (!file.exists) continue;
      file.rename(to + suffix);
      moved.push(suffix);
    }
  } catch (err) {
    for (const suffix of moved) fileOf(to + suffix).rename(from + suffix);
    throw err;
  }
}

/** Takes the database out of use, which has to be closed. The next start makes an empty one. */
export function putUserDbAside() {
  // One that never opened must not take the place of what was put aside for it.
  rename(USER_DB, fileOf(NEWLY_ASIDE).exists ? UNOPENED : NEWLY_ASIDE);
}

/** Once the database in use has opened. Until then an older copy is not given up for a newer. */
export function keepNewestAside() {
  if (fileOf(NEWLY_ASIDE).exists) rename(NEWLY_ASIDE, ASIDE);
}
