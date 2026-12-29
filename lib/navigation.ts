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

/** The address of a page in the stack of `tab`, such as "/lists". */
function pageAddress(route: { name: string; params?: object }, tab: string): string {
  if (route.name === "index") return tab;
  const params: Record<string, unknown> = { ...route.params };
  const path = route.name.replace(/\[(\w+)\]/g, (_, key) => {
    const value = params[key];
    delete params[key];
    return encodeURIComponent(String(value ?? ""));
  });
  const query = Object.entries(params)
    .filter(([key, value]) => value != null && !["screen", "initial", "params"].includes(key))
    .map(([key, value]) => `${key}=${encodeURIComponent(String(value))}`)
    .join("&");
  return `${tab}/${path}${query && `?${query}`}`;
}

/** Whether they lead to the same page: expo-router does not encode all the addresses it gives. */
function isSameAddress(a: string, b: string): boolean {
  const spelled = (address: string) => {
    const [, path, query] = /^([^?]*)\??(.*)$/.exec(address)!;
    const params = [...new URLSearchParams(query)].map((param) => param.join("=")).sort();
    return [safeDecodeURIComponent(path), ...params].join("\n");
  };
  return spelled(a) === spelled(b);
}

function safeDecodeURIComponent(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/**
 * Brings a page back that is still in the open tab's stack, as it was left. The stack keeps its
 * length, with first pages in the place of what was above, because expo-router would move the
 * browser for a shorter one, which has moved already. Undefined if the page is not there.
 */
export function returnTo(address: string, root: NavigationState) {
  let tabs: NavigationState | PartialState<NavigationState> | undefined = root;
  while (tabs && tabs.type !== "tab") tabs = tabs.routes[tabs.index ?? 0].state;
  const tab = tabs?.routes[tabs.index ?? 0];
  const stack = tab?.state;
  if (!stack || stack.stale !== false || stack.type !== "stack") return undefined;
  const { index, routes } = stack as NavigationState;
  for (let i = index; i >= 0; i--) {
    if (!isSameAddress(pageAddress(routes[i], `/${tab.name}`), address)) continue;
    const first = Array.from({ length: index - i }, () => ({ name: "index" }));
    const action = CommonActions.reset({
      ...stack,
      routes: [...first, ...routes.slice(0, i + 1)],
    } as NavigationState);
    return { ...action, target: stack.key };
  }
  return undefined;
}

/**
 * Goes back within the current stack, or to `fallback` from its first page, such as one that
 * was opened by a link. Not `router.back()` on web: that is the browser's, and leaves the tab.
 */
export function useSafeGoBack(fallback: string) {
  const router = useRouter();
  const navigation = useNavigation();

  return useCallback(() => {
    const index = navigation.getState()?.index ?? 0;

    if (Platform.OS !== "web") {
      if (index > 0) router.back();
      else router.replace(fallback as any);
      return;
    }

    // The pages that stay keep what is on them, and expo-router moves the browser to match.
    if (index > 0) navigation.dispatch(StackActions.pop());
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
    pushPrimitive: (id: number) => router.push(`${prefix}/primitive/${id}` as any),
    /** Navigate to a markup target: `p<id>` → primitive page, otherwise a kanji glyph. */
    pushTarget: (target: string) => {
      if (/^p\d+$/.test(target)) router.push(`${prefix}/primitive/${target.slice(1)}` as any);
      else router.push(`${prefix}/kanji/${encodeURIComponent(target)}` as any);
    },
  };
}
