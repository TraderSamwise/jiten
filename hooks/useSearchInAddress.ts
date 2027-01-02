import { useCallback, useEffect, useRef } from "react";
import { Platform } from "react-native";
import { useFocusEffect, useNavigation } from "expo-router";
import { useRoute } from "@react-navigation/native";
import { useTextParams } from "@/hooks/useTextParams";

/** What each page last had in its address, by the page's name. */
const known = new Map<string, string>();
/** Parameters that were looked at. Pages made anew, as for another account, still have theirs. */
const seen = new WeakSet<object>();

/**
 * Keeps what a page searches for in its address, as `q`. Only while the page is open: one below
 * another, or in another tab, would no longer match its entry in the browser's history.
 * Of a link it gives the words to `open`, also to a page that is there already.
 */
export function useSearchInAddress(search: string, open: (words: string) => void) {
  const navigation = useNavigation();
  const { name, params } = useRoute();
  const { q = "" } = useTextParams<{ q?: string }>();
  const text = search.trim();
  const openNow = useRef(open);
  useEffect(() => void (openNow.current = open));
  const isWriting = useRef(false);

  // By the object, as a link can have the words of the last one. Before the effect below, which
  // would write the search of before over them.
  useEffect(() => {
    if (!params || seen.has(params)) return;
    seen.add(params);
    // As it was written: expo-router gives "50%" for "50%25".
    const written = [(params as { q?: string | string[] }).q].flat()[0];
    // A browser also comes back to an address that the page had.
    const isOwn = (isWriting.current || Platform.OS === "web") && written === known.get(name);
    isWriting.current = false;
    if (!written || isOwn) return;
    known.set(name, written);
    openNow.current(q);
  }, [params]);

  useFocusEffect(
    useCallback(() => {
      if (text === q) return;
      // Browsers limit how often a page may change its address.
      const timer = setTimeout(() => {
        known.set(name, text);
        isWriting.current = true;
        navigation.setParams({ q: text } as never);
      }, 200);
      return () => clearTimeout(timer);
    }, [navigation, name, text, q]),
  );
}
