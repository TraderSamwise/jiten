import { useCallback, useEffect, useReducer, useState } from "react";
import { useFocusEffect } from "expo-router";
import { useAtomValue } from "jotai";
import { isClosedUserDbConnectionError } from "@/db/db-errors";
import { countDueByList } from "@/db/due-counts";
import { useSync } from "@/db/sync-provider";
import { useUserDb } from "@/db/user-provider";
import { useRecount } from "@/hooks/useRecount";
import { dayResetHourAtom } from "@/stores/settings";

interface DueCounts {
  dueIn: ReadonlyMap<string, number>;
  /** Why they could not be counted. */
  failure: string | null;
  countAgain: () => void;
}

/** The due cards of each list, counted anew at each visit, after a sync and on a new study day. */
export function useDueCounts(): DueCounts {
  const userDb = useUserDb();
  // A sync that breaks off can have brought cards, and then only tells of the pull.
  const { lastSyncAt, lastPullAt } = useSync();
  const dayResetHour = useAtomValue(dayResetHourAtom);
  const recount = useRecount(dayResetHour);
  // None before the page is in view.
  const [asked, ask] = useReducer((n: number) => n + 1, 0);
  useFocusEffect(useCallback(() => ask(), []));
  const [dueIn, setDueIn] = useState<ReadonlyMap<string, number>>(new Map());
  const [failure, setFailure] = useState<string | null>(null);

  useEffect(() => {
    if (!userDb || asked === 0) return;
    let isCurrent = true;
    countDueByList(userDb, dayResetHour)
      .then((counts) => {
        if (!isCurrent) return;
        setDueIn(counts);
        setFailure(null);
      })
      .catch((err) => {
        if (!isCurrent || isClosedUserDbConnectionError(err)) return;
        console.error("could not count the due cards of the lists:", err);
        setDueIn(new Map());
        const reason = err instanceof Error ? err.message : String(err);
        setFailure(`The due cards could not be counted: ${reason}`);
      });
    return () => {
      isCurrent = false;
    };
  }, [userDb, asked, lastSyncAt, lastPullAt, dayResetHour, recount]);

  // The notice goes meanwhile, or nothing would show that another try failed too.
  const countAgain = useCallback(() => {
    setFailure(null);
    ask();
  }, []);

  return { dueIn, failure, countAgain };
}
