import { useCallback, useEffect, useReducer, useState } from "react";
import { useFocusEffect } from "expo-router";
import { useAtomValue } from "jotai";
import { isClosedUserDbConnectionError } from "@/db/db-errors";
import { countDueByList } from "@/db/due-counts";
import { useSync } from "@/db/sync-provider";
import { useUserDb } from "@/db/user-provider";
import { useRecount } from "@/hooks/useRecount";
import { dayResetHourAtom } from "@/stores/settings";

/** The due cards of each list, counted anew at each visit, after a sync and on a new study day. */
export function useDueCounts(): { dueIn: ReadonlyMap<string, number>; hasFailed: boolean } {
  const userDb = useUserDb();
  const { lastSyncAt } = useSync();
  const dayResetHour = useAtomValue(dayResetHourAtom);
  const recount = useRecount(dayResetHour);
  // None before the page is in view.
  const [visits, noteVisit] = useReducer((n: number) => n + 1, 0);
  useFocusEffect(useCallback(() => noteVisit(), []));
  const [dueIn, setDueIn] = useState<ReadonlyMap<string, number>>(new Map());
  const [hasFailed, setHasFailed] = useState(false);

  useEffect(() => {
    if (!userDb || visits === 0) return;
    let isCurrent = true;
    countDueByList(userDb, dayResetHour)
      .then((counts) => {
        if (!isCurrent) return;
        setDueIn(counts);
        setHasFailed(false);
      })
      .catch((err) => {
        if (!isCurrent || isClosedUserDbConnectionError(err)) return;
        console.error("could not count the due cards of the lists:", err);
        setDueIn(new Map());
        setHasFailed(true);
      });
    return () => {
      isCurrent = false;
    };
  }, [userDb, visits, lastSyncAt, dayResetHour, recount]);

  return { dueIn, hasFailed };
}
