import { useEffect, useRef, useState } from "react";
import { useNavigation } from "expo-router";
import { announce } from "@/lib/announce";

/** Longer than any search waits for the next key, so that no old result is told. */
const PAUSE_MS = 500;

/**
 * Announces how much was found for `query`. While another page lies over this one it waits until
 * this one is back. `count` is null as long as it is not known.
 */
export function useResultsAnnouncement(query: string, count: number | null) {
  const current = useNavigation();
  const [navigation] = useState(() => current);
  const untold = useRef<string | null>(null);

  useEffect(() => {
    if (!query.trim() || count === null) return;
    const message = count === 0 ? "No results" : count === 1 ? "1 result" : `${count} results`;
    const timer = setTimeout(() => {
      if (navigation.isFocused()) announce(message);
      else untold.current = message;
    }, PAUSE_MS);
    return () => {
      clearTimeout(timer);
      untold.current = null;
    };
  }, [query, count, navigation]);

  useEffect(
    () =>
      navigation.addListener("focus", () => {
        if (untold.current) announce(untold.current);
        untold.current = null;
      }),
    [navigation],
  );
}
