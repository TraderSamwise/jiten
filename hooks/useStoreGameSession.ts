import { useCallback, useEffect, useRef, type RefObject } from "react";
import { getUserDrizzle } from "@/db/drizzle";
import { useSync } from "@/db/sync-provider";
import { useUserDb } from "@/db/user-provider";
import { storeGameSession, type GameSession } from "@/lib/game-session";
import type { PracticeMode } from "@/lib/practice-logger";

interface Game {
  listId: string | undefined;
  practiceMode: PracticeMode;
  isDone: boolean;
  /** Without the time that the game stood still. */
  playedMs: () => number;
  /** It goes on when its page is opened again. */
  isKept?: boolean;
}

/**
 * Stores the session of a game once: as it is done, or as its page is left before that. Returns what
 * does so for one that is given up.
 */
export function useStoreGameSession(sessionRef: RefObject<GameSession | null>, game: Game) {
  const userDb = useUserDb();
  const { markDirty } = useSync();
  const store = useRef(() => {});
  useEffect(() => {
    store.current = () => {
      const session = sessionRef.current;
      const { listId, practiceMode, playedMs } = game;
      // Another window can have the database for a while, and then it has to wait.
      if (!session || !userDb || !listId) return;
      sessionRef.current = null;
      storeGameSession(getUserDrizzle(userDb), session, {
        ...{ listId, practiceMode },
        playedMs: playedMs(),
      })
        .then((isStored) => isStored && markDirty())
        .catch((err) => console.warn("could not store the session:", err));
    };
  });

  useEffect(() => {
    if (game.isDone) store.current();
  }, [game.isDone, userDb]);
  const { isKept = false } = game;
  useEffect(
    () => () => {
      if (!isKept) store.current();
    },
    [isKept],
  );
  return useCallback(() => store.current(), []);
}
