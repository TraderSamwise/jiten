import React, { useCallback } from "react";
import { Platform } from "react-native";
import { useRouter, useNavigation, usePathname } from "expo-router";
import { HeaderBackButton } from "@react-navigation/elements";
import {
  CommonActions,
  StackActions,
  type NavigationState,
  type PartialState,
} from "@react-navigation/native";

/** Transparent header background on web so the navbar backdrop shows through */
export const webHeaderStyle =
  Platform.OS === "web" ? ({ backgroundColor: "transparent" } as const) : undefined;

/** className fragment: includes bg-background on native, omits it on web for transparent headers */
export const headerBgClass = Platform.OS === "web" ? "" : "bg-background";

/** Top padding for screens with headerShown: false that render their own header on web */
export const WEB_CUSTOM_HEADER_TOP = 7;

/** Navigator backdrop colors — matches global.css body.has-navbar::before */
export const WEB_BACKDROP_COLORS = {
  light: "rgb(242, 242, 242)",
  dark: "rgb(1, 1, 1)",
} as const;

/**
 * Goes back within the current stack, or to `fallback` from its first page, such as one that
 * was opened by a link. Not `router.back()` on web: that is the browser's, and leaves the tab.
 */
export function useSafeGoBack(fallback: string) {
  const router = useRouter();
  const navigation = useNavigation();

  return useCallback(() => {
    const { index, routes } = navigation.getState() ?? { index: 0, routes: [] };

    if (Platform.OS !== "web") {
      if (index > 0) router.back();
      else router.replace(fallback as any);
      return;
    }

    // Below a page such as the sign-in, opened by its address, are tabs that nobody has opened.
    // expo-router would not know which of them is open, and give the address of another.
    const below = routes[index - 1];
    if (below?.name === "(tabs)" && !below.state) router.dismissTo(fallback as any);
    // The pages that stay keep what is on them, and expo-router moves the browser to match.
    else if (index > 0) navigation.dispatch(StackActions.pop());
    else router.replace(fallback as any);
  }, [router, navigation, fallback]);
}

/** The arrow in the header of a tab's stack. */
export function SafeBackButton({ fallback, tintColor }: { fallback: string; tintColor?: string }) {
  const goBack = useSafeGoBack(fallback);
  return React.createElement(HeaderBackButton, { onPress: goBack, tintColor });
}

function useTabPrefix(): string {
  const pathname = usePathname();
  if (pathname.startsWith("/lists")) return "/lists";
  if (pathname.startsWith("/reader")) return "/reader";
  if (pathname.startsWith("/learn")) return "/learn";
  return "/dictionary";
}

/**
 * Tab-aware router for shared screens (kanji detail, word detail).
 * Use pushKanji/pushWord to stay within the current tab's stack.
 * Use router.push() directly for intentional cross-tab navigation.
 */
export function useTabRouter() {
  const router = useRouter();
  const prefix = useTabPrefix();
  return {
    ...router,
    pushKanji: (literal: string) =>
      router.push(`${prefix}/kanji/${encodeURIComponent(literal)}` as any),
    pushWord: (id: number) => router.push(`${prefix}/word/${id}` as any),
    pushCounter: (counterId: number) => router.push(`${prefix}/counter/${counterId}` as any),
    pushName: (id: number) => router.push(`${prefix}/name/${id}` as any),
    pushPrimitive: (id: number) => router.push(`${prefix}/primitive/${id}` as any),
    /** Navigate to a markup target: `p<id>` → primitive page, otherwise a kanji glyph. */
    pushTarget: (target: string) => {
      if (/^p\d+$/.test(target)) router.push(`${prefix}/primitive/${target.slice(1)}` as any);
      else router.push(`${prefix}/kanji/${encodeURIComponent(target)}` as any);
    },
  };
}
