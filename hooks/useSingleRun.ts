import { useRef } from "react";

/** `run`, but a call does nothing while an earlier one is still under way. */
export function useSingleRun(run: () => Promise<void>): () => Promise<void> {
  // A ref, as two taps can come before the screen is drawn again.
  const running = useRef(false);
  return async () => {
    if (running.current) return;
    running.current = true;
    try {
      await run();
    } finally {
      running.current = false;
    }
  };
}
