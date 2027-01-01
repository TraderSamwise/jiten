import { ANDROID_DATABASE_PATH, IOS_LIBRARY_PATH } from "@op-engineering/op-sqlite";
import { File } from "expo-file-system";
import { Platform } from "react-native";

export const USER_DB = "user.db";
/** What a reset took out of use. See "A reset on a phone" in docs/ARCHITECTURE.md. */
const ASIDE = "user-aside.db";
/** The same, until the database in its place has opened once. */
const NEWLY_ASIDE = "user-newly-aside.db";
const UNOPENED = "user-unopened.db";

const JOURNALS = ["-wal", "-shm", "-journal"];

// Not through expo-sqlite, which looks for its databases in another folder than this driver.
const fileOf = (name: string) => {
  const folder = Platform.OS === "ios" ? IOS_LIBRARY_PATH : ANDROID_DATABASE_PATH;
  return new File(`file://${folder.replace(/\/$/, "")}/${name}`);
};
const exists = (name: string) => fileOf(name).exists;
const remove = (name: string) => exists(name) && fileOf(name).delete();

/** Android 7 copies the file and deletes it then, and a copy that failed must not pass for the file. */
function move(from: string, to: string) {
  try {
    fileOf(from).rename(to);
  } catch (err) {
    if (exists(from)) remove(to);
    throw err;
  }
}

/** The database last, so that journals without one are always of a move that was cut off. */
function removeAll(name: string) {
  for (const suffix of [...JOURNALS, ""]) remove(name + suffix);
}

/**
 * All of its files or none. The database goes last, as SQLite throws away a journal without one.
 * An app that is killed on the way leaves journals at `to`, which the next try goes on with.
 */
function rename(from: string, to: string) {
  if (exists(to)) removeAll(to);
  const moved: string[] = [];
  try {
    for (const suffix of [...JOURNALS, ""]) {
      if (!exists(from + suffix)) continue;
      remove(to + suffix);
      move(from + suffix, to + suffix);
      moved.push(suffix);
    }
  } catch (err) {
    for (const suffix of moved) move(to + suffix, from + suffix);
    throw err;
  }
}

/** What of a reset that was cut off the database needs. SQLite makes the `-shm` anew. */
export const findHalfReset = (): { name: string; suffix: string }[] =>
  [NEWLY_ASIDE, UNOPENED]
    .filter((aside) => !exists(aside) && exists(USER_DB))
    .flatMap((aside) => ["-wal", "-journal"].map((suffix) => ({ name: aside + suffix, suffix })))
    .filter(({ name, suffix }) => exists(name) && !exists(USER_DB + suffix));

/** Before the database is opened. If this fails it must not be, as it would lose them for good. */
export function undoHalfReset(journals: ReturnType<typeof findHalfReset>) {
  // None that is there, as `move()` takes away what it finds there if it fails.
  for (const { name, suffix } of journals)
    if (!exists(USER_DB + suffix)) move(name, USER_DB + suffix);
}

/** Takes the database out of use, which has to be closed. The next start makes an empty one. */
export function putUserDbAside() {
  // One that never opened must not take the place of what was put aside for it.
  rename(USER_DB, exists(NEWLY_ASIDE) ? UNOPENED : NEWLY_ASIDE);
}

/** Once the database in use has opened. Until then an older copy is not given up for a newer. */
export function keepNewestAside() {
  if (exists(NEWLY_ASIDE)) rename(NEWLY_ASIDE, ASIDE);
}

/** For whoever deletes all that is theirs on this device. */
export function deletePutAside() {
  for (const name of [ASIDE, NEWLY_ASIDE, UNOPENED]) removeAll(name);
}
