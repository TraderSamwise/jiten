import { useLayoutEffect, useRef } from "react";

/**
 * Calls `toTop` once the results of another search are there. Not before, as those of the last one
 * stay until then, and not if the same search gives its results again, as somebody may be reading.
 */
export function useStartAtTop(search: string, results: unknown, toTop: () => void): void {
  const shown = useRef(search);
  useLayoutEffect(() => {
    if (shown.current === search) return;
    shown.current = search;
    toTop();
  }, [results]);
}
