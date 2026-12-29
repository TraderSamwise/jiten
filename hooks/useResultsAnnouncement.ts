import { useEffect } from "react";
import { announce } from "@/lib/announce";

/** Longer than any search waits for the next key, so that no old result is told. */
const PAUSE_MS = 500;

/** Announces how much was found for `query`. `count` is null until that is known. */
export function useResultsAnnouncement(query: string, count: number | null) {
  useEffect(() => {
    if (!query.trim() || count === null) return;
    const message = count === 0 ? "No results" : count === 1 ? "1 result" : `${count} results`;
    const timer = setTimeout(() => announce(message), PAUSE_MS);
    return () => clearTimeout(timer);
  }, [query, count]);
}
