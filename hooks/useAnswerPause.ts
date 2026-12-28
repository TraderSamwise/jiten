import { useEffect, useRef } from "react";
import { ANSWER_PAUSE_MS } from "@/lib/typing-core";

/** Takes a whole reading that could still go on, once nothing more was typed for a moment.
 * `take` is told how long that was, as the wait is not the player's. */
export function useAnswerPause(waitingFor: string | null, take: (waited: number) => void) {
  const latest = useRef(take);
  useEffect(() => {
    latest.current = take;
  });
  useEffect(() => {
    if (waitingFor === null) return;
    const timer = setTimeout(() => latest.current(ANSWER_PAUSE_MS), ANSWER_PAUSE_MS);
    return () => clearTimeout(timer);
  }, [waitingFor]);
}
