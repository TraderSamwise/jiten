import { useCallback, useEffect, useState } from "react";
import { InteractionManager } from "react-native";
import type * as SQLite from "expo-sqlite";
import { isClosedUserDbConnectionError } from "@/db/db-errors";
import { useDatabase } from "@/db/provider";
import type { WrappedUserDb } from "@/db/user-db";
import { useUserDb } from "@/db/user-provider";
import { reasonOf } from "@/lib/reason-of";
import { isRtkReviewList } from "@/lib/rtk-review";
import { seedDefaultListsIfNeeded } from "@/lib/seed-default-lists";
import { useBookmarkStore } from "@/stores/bookmarks";
import { useListsStore } from "@/stores/lists";

/** Those whose built-in lists were found or made since the app was started. */
const complete = new WeakSet<WrappedUserDb>();

/** Whether the seeding makes it, which the course does with the list of its reviews. */
export const isBuiltInList = (id: string | undefined) =>
  !!id?.startsWith("default-") && !isRtkReviewList(id);

/** Whether a page of this built-in list can open without a look at the database. */
export const isListAtHand = (userDb: WrappedUserDb | null, id: string) =>
  !!userDb && complete.has(userDb) && useListsStore.getState().lists.some((l) => l.id === id);

async function prepare(userDb: WrappedUserDb, dictDb: SQLite.SQLiteDatabase | null) {
  try {
    const seeded = dictDb && (await seedDefaultListsIfNeeded(userDb, dictDb));
    if (seeded) await useBookmarkStore.getState().load(userDb);
  } finally {
    await useListsStore.getState().load(userDb);
  }
  if (dictDb) complete.add(userDb);
}

export interface BuiltInLists {
  /** The built-in lists are made, and the store has every list. */
  isReady: boolean;
  failure: string | null;
  isRetry: boolean;
  retry: () => void;
}

/** Makes the built-in lists if they are not there yet. Pages that ask at once wait for the same. */
export function useBuiltInLists(): BuiltInLists {
  const userDb = useUserDb();
  const { dictDb } = useDatabase();
  const [isReady, setIsReady] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!userDb) return;
    let isCurrent = true;
    const run = async () => {
      try {
        await prepare(userDb, dictDb);
        if (isCurrent && dictDb) setIsReady(true);
      } catch (err) {
        // On its way to another account or window, which starts anew.
        if (!isCurrent || isClosedUserDbConnectionError(err)) return;
        console.error("could not prepare the built-in lists:", err);
        setFailure(`The built-in lists could not be prepared: ${reasonOf(err)}`);
      }
    };
    const task = InteractionManager.runAfterInteractions(run);
    return () => {
      isCurrent = false;
      task.cancel();
    };
  }, [userDb, dictDb, attempt]);

  const retry = useCallback(() => {
    setFailure(null);
    setAttempt((n) => n + 1);
  }, []);
  return { isReady, failure, isRetry: attempt > 0, retry };
}
