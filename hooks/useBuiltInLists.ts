import { useCallback, useState } from "react";
import { InteractionManager } from "react-native";
import { useFocusEffect } from "expo-router";
import type * as SQLite from "expo-sqlite";
import { isClosedUserDbConnectionError } from "@/db/db-errors";
import { useDatabase } from "@/db/provider";
import type { WrappedUserDb } from "@/db/user-db";
import { isUpToDate } from "@/db/user-migrations";
import { useUserDb } from "@/db/user-provider";
import { reasonOf } from "@/lib/reason-of";
import { seedDefaultListsIfNeeded } from "@/lib/seed-default-lists";
import { useBookmarkStore } from "@/stores/bookmarks";
import { useBuiltInListsStore } from "@/stores/built-in-lists";
import { useListsStore } from "@/stores/lists";

async function prepare(
  userDb: WrappedUserDb,
  dictDb: SQLite.SQLiteDatabase | null,
  onMaking: () => void,
) {
  const { clears } = useBuiltInListsStore.getState();
  try {
    const seeded = dictDb && (await seedDefaultListsIfNeeded(userDb, dictDb, onMaking));
    if (seeded) await useBookmarkStore.getState().load(userDb);
  } finally {
    await useListsStore.getState().load(userDb);
  }
  if (!dictDb) return;
  // The seeding makes nothing then, and says nothing of it.
  if (!useListsStore.getState().lists.some((l) => l.isDefault) && !(await isUpToDate(userDb)))
    throw new Error("The last update of the app is not finished. Restart the app first.");
  // If they were cleared meanwhile, the open page asks again.
  if (useBuiltInListsStore.getState().clears === clears)
    useBuiltInListsStore.setState({ madeIn: userDb });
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
export function useBuiltInLists(): BuiltInLists {
  const userDb = useUserDb();
  const { dictDb } = useDatabase();
  const isReady = useBuiltInListsStore((s) => s.madeIn !== null && s.madeIn === userDb);
  const [isMaking, setIsMaking] = useState(false);
  const clears = useBuiltInListsStore((s) => s.clears);
  const [failed, setFailed] = useState<{ why: string; clears: number } | null>(null);
  const [attempt, setAttempt] = useState(0);

  useFocusEffect(
    useCallback(() => {
      if (!userDb || isReady) return;
      let isCurrent = true;
      const run = async () => {
        try {
          await prepare(userDb, dictDb, () => isCurrent && setIsMaking(true));
          if (isCurrent) setFailed(null);
        } catch (err) {
          // On its way to another account or window, which starts anew.
          if (!isCurrent || isClosedUserDbConnectionError(err)) return;
          console.error("could not prepare the built-in lists:", err);
          const why = `The built-in lists could not be prepared: ${reasonOf(err)}`;
          setFailed({ why, clears: useBuiltInListsStore.getState().clears });
        }
      };
      const task = InteractionManager.runAfterInteractions(run);
      return () => {
        isCurrent = false;
        task.cancel();
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps -- the last two run it again
    }, [userDb, dictDb, isReady, clears, attempt]),
  );

  const retry = useCallback(() => {
    setFailed(null);
    setAttempt((n) => n + 1);
  }, []);
  // One from before they were cleared may have been made good by another page since.
  const failure = failed?.clears === clears ? failed.why : null;
  return { isReady, isMaking, failure, retry };
}
