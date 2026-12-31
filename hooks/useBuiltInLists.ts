import { useCallback, useState } from "react";
import { InteractionManager } from "react-native";
import { useFocusEffect } from "expo-router";
import type * as SQLite from "expo-sqlite";
import { isClosedUserDbConnectionError, isStorageFullError } from "@/db/db-errors";
import type { Frames } from "@/db/course";
import { useDatabase } from "@/db/provider";
import { reportStorageFull } from "@/db/storage-full";
import type { WrappedUserDb } from "@/db/user-db";
import { isUpToDate } from "@/db/user-migrations";
import { useUserDb } from "@/db/user-provider";
import { reasonOf } from "@/lib/reason-of";
import { seedDefaultListsIfNeeded } from "@/lib/seed-default-lists";
import { addStudiedWords } from "@/lib/studied-words";
import { useBookmarkStore } from "@/stores/bookmarks";
import { useBuiltInListsStore } from "@/stores/built-in-lists";
import { useListsStore } from "@/stores/lists";

async function prepare(
  userDb: WrappedUserDb,
  dictDb: SQLite.SQLiteDatabase | null,
  frames: Frames | null,
  onMaking: () => void,
) {
  const { clears } = useBuiltInListsStore.getState();
  try {
    const seeded = dictDb && (await seedDefaultListsIfNeeded(userDb, dictDb, frames, onMaking));
    if (seeded) await useBookmarkStore.getState().load(userDb);
    // The lists are all there without these words, so a failure does not keep them shut.
    if (dictDb)
      await addStudiedWords(userDb, dictDb).catch((err) => {
        if (isClosedUserDbConnectionError(err)) throw err;
        console.error("could not add the studied words to the lists:", err);
        if (isStorageFullError(err)) reportStorageFull(err);
      });
  } finally {
    await useListsStore.getState().load(userDb);
  }
  if (!dictDb) return;
  // The seeding makes nothing then, and says nothing of it.
  if (!useListsStore.getState().lists.some((l) => l.isDefault) && !(await isUpToDate(userDb)))
    throw new Error("The last update of the app is not finished. Restart the app first.");
  // If they were cleared meanwhile, the open page asks again.
  if (useBuiltInListsStore.getState().clears === clears)
    useBuiltInListsStore.setState({ madeIn: userDb, withCourse: !!frames });
}

export interface BuiltInLists {
  /** The built-in lists are made, and the store has every list. */
  isReady: boolean;
  /** Some were found missing. Until that is known it is false. */
  isMaking: boolean;
  failure: string | null;
  retry: () => void;
}

/**
 * Makes the built-in lists if they are not there, while the page is the open one.
 * Pages that ask at once take turns, and the later ones find them made.
 */
export function useBuiltInLists(isNeeded = true): BuiltInLists {
  const userDb = useUserDb();
  const { dictDb, course } = useDatabase();
  const frames = course?.frames ?? null;
  const isReady = useBuiltInListsStore(
    (s) => s.madeIn !== null && s.madeIn === userDb && (s.withCourse || !frames),
  );
  const [isMaking, setIsMaking] = useState(false);
  const clears = useBuiltInListsStore((s) => s.clears);
  const [failure, setFailure] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useFocusEffect(
    useCallback(() => {
      if (!userDb || isReady || !isNeeded) return;
      let isCurrent = true;
      const run = async () => {
        setFailure(null);
        try {
          await prepare(userDb, dictDb, frames, () => isCurrent && setIsMaking(true));
        } catch (err) {
          // On its way to another account or window, which starts anew.
          if (!isCurrent || isClosedUserDbConnectionError(err)) return;
          console.error("could not prepare the built-in lists:", err);
          // A page with its words opens all the same, and a transaction does not tell by itself.
          if (isStorageFullError(err)) reportStorageFull(err);
          setFailure(`The built-in lists could not be prepared: ${reasonOf(err)}`);
        }
      };
      const task = InteractionManager.runAfterInteractions(run);
      return () => {
        isCurrent = false;
        task.cancel();
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps -- the last two run it again
    }, [userDb, dictDb, frames, isReady, isNeeded, clears, attempt]),
  );

  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  return { isReady, isMaking, failure, retry };
}
