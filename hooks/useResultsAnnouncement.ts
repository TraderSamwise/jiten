import { useEffect, useRef, useState } from "react";
import { useNavigation } from "expo-router";
import { announce } from "@/lib/announce";

/** Longer than any search waits for the next key, so that no old result is told. */
const PAUSE_MS = 500;

/** The result told last, by any page: two search pages in one stack show the same search. */
let told: string | null = null;

/**
 * Announces how much was found for `query`. While another page lies over this one it waits until
 * this one is back, if no other has told it by then. `count` is null as long as it is not known.
 */
export function useResultsAnnouncement(query: string, count: number | null) {
  const current = useNavigation();
  const [navigation] = useState(() => current);
  const waiting = useRef<(() => void) | null>(null);

  useEffect(() => {
    // The same search made once more is told once more.
    told = null;
    if (!query.trim() || count === null) return;
    const result = `${count} ${query}`;
    const tell = () => {
      if (told === result) return;
      told = result;
      announce(count === 0 ? "No results" : count === 1 ? "1 result" : `${count} results`);
    };
    const timer = setTimeout(() => {
      if (navigation.isFocused()) tell();
      else waiting.current = tell;
    }, PAUSE_MS);
    return () => {
      clearTimeout(timer);
      waiting.current = null;
    };
  }, [query, count, navigation]);

  useEffect(
    () =>
      navigation.addListener("focus", () => {
        waiting.current?.();
        waiting.current = null;
      }),
    [navigation],
  );
}
