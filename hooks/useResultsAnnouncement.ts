import { useEffect, useRef, useState } from "react";
import { useNavigation } from "expo-router";
import { announce } from "@/lib/announce";

/** Longer than any search waits for the next key, so that no old result is told. */
const PAUSE_MS = 500;

/** The result told last. Pages that show the same search share one, so that only one tells it. */
export type Told = { result: string | null };

/**
 * Announces how much was found for `query`. While another page lies over this one it waits until
 * this one is back. `count` is null as long as it is not known. `whyNone` is told with no results,
 * and `about`, such as what the results are for, before the others.
 */
export function useResultsAnnouncement(
  query: string,
  count: number | null,
  shared?: Told,
  whyNone = "",
  about = "",
) {
  const current = useNavigation();
  const [navigation] = useState(() => current);
  const [own] = useState<Told>(() => ({ result: null }));
  const told = useRef(shared ?? own);
  const waiting = useRef<(() => void) | null>(null);
  const none = useRef("");
  const before = useRef("");
  useEffect(() => {
    none.current = whyNone ? `No results. ${whyNone}` : "No results";
    before.current = about ? `${about} ` : "";
  }, [whyNone, about]);

  useEffect(() => {
    // The same search made once more is told once more.
    const last = told.current;
    last.result = null;
    if (!query.trim() || count === null) return;
    const result = `${count} ${query}`;
    const tell = () => {
      if (last.result === result) return;
      last.result = result;
      announce(
        count === 0
          ? none.current
          : before.current + (count === 1 ? "1 result" : `${count} results`),
      );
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
