import { useCallback } from "react";
import { useFocusEffect, useNavigation } from "expo-router";
import { useTextParams } from "@/hooks/useTextParams";

/**
 * Keeps what a page searches for in its address, as `q`. Only while the page is open: one below
 * another, or in another tab, would no longer match its entry in the browser's history.
 */
export function useSearchInAddress(search: string) {
  const navigation = useNavigation();
  const { q = "" } = useTextParams<{ q?: string }>();
  const text = search.trim();

  useFocusEffect(
    useCallback(() => {
      if (text === q) return;
      // Browsers limit how often a page may change its address.
      const timer = setTimeout(() => navigation.setParams({ q: text } as never), 200);
      return () => clearTimeout(timer);
    }, [navigation, text, q]),
  );
}
