import { useEffect, useRef, type RefObject } from "react";
import { getUserDrizzle } from "@/db/drizzle";
import { useSync } from "@/db/sync-provider";
import { useUserDb } from "@/db/user-provider";
import { storeGameSession, type GameSession } from "@/lib/game-session";
import type { PracticeMode } from "@/lib/practice-logger";

interface Game {
  listId: string | undefined;
  practiceMode: PracticeMode;
  isDone: boolean;
  /** Where it is not the time since the start. */
  playedMs?: () => number;
}

/** Stores the session of a game once: as it is done, or as its page is left before that. */
export function useStoreGameSession(sessionRef: RefObject<GameSession | null>, game: Game) {
  const userDb = useUserDb();
  const { markDirty } = useSync();
  const store = useRef(() => {});
  useEffect(() => {
    store.current = () => {
      const session = sessionRef.current;
      sessionRef.current = null;
      const { listId, practiceMode, playedMs } = game;
      if (!session || !userDb || !listId) return;
      storeGameSession(getUserDrizzle(userDb), session, {
        ...{ listId, practiceMode },
        playedMs: playedMs?.(),
      })
        .then((isStored) => isStored && markDirty())
        .catch((err) => console.warn("could not store the session:", err));
    };
  });

  useEffect(() => {
    if (game.isDone) store.current();
  }, [game.isDone]);
  useEffect(() => () => store.current(), []);
}
