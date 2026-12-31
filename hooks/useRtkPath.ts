import { useCallback, useState } from "react";
import { useFocusEffect } from "expo-router";

import { useDatabase } from "@/db/provider";
import { useUserDb } from "@/db/user-provider";
import { unitShapes } from "@/db/rtk-frames";
import { crownsFromProgress, loadCourseProgress } from "@/db/rtk-progress";
import { addCrownedCards } from "@/db/missing-cards";
import { pathSummary, type PathSummary } from "@/lib/rtk-course";

export interface RtkPath {
  /** null until the first load finishes. */
  summary: PathSummary | null;
  /** The course is not there yet. `CourseNotReady` says why. */
  unavailable: boolean;
}

/**
 * The whole course's progress, reloaded on every focus — a crown earned inside
 * a node has to show the moment you come back. Shared by the Learn hub and the
 * path screen, which both state the same totals.
 */
export function useRtkPath(): RtkPath {
  const frames = useDatabase().course?.frames;
  const userDb = useUserDb();
  const [summary, setSummary] = useState<PathSummary | null>(null);

  const refresh = useCallback(
    async (stillMounted: () => boolean = () => true) => {
      if (!frames || !userDb) return;
      const progress = await loadCourseProgress(userDb);
      await addCrownedCards(userDb, frames, progress.values()).catch((err) =>
        console.warn("[learn] could not add the missing cards", err),
      );
      if (stillMounted()) setSummary(pathSummary(unitShapes(frames), crownsFromProgress(progress)));
    },
    [frames, userDb],
  );

  useFocusEffect(
    useCallback(() => {
      let current = true;
      refresh(() => current).catch((err) => console.warn("[learn] could not load the path", err));
      return () => {
        current = false;
      };
    }, [refresh]),
  );

  return { summary, unavailable: !frames };
}
