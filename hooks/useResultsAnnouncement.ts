import { useEffect, useRef } from "react";
import { useNavigation } from "expo-router";
import { announce } from "@/lib/announce";

/** Longer than any search waits for the next key, so that no old result is told. */
const PAUSE_MS = 500;

/**
 * Announces how much was found for `query`, unless another page has come over this one.
 * `count` is null as long as that is not known.
 */
export function useResultsAnnouncement(query: string, count: number | null) {
  const navigation = useRef(useNavigation());
  useEffect(() => {
    if (!query.trim() || count === null) return;
    const message = count === 0 ? "No results" : count === 1 ? "1 result" : `${count} results`;
    const timer = setTimeout(() => navigation.current.isFocused() && announce(message), PAUSE_MS);
    return () => clearTimeout(timer);
  }, [query, count]);
}
