/**
 * The real app shell, over a dictionary that takes a while to open.
 *
 * @vitest-environment jsdom
 */
import React, { useSyncExternalStore } from "react";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import RootLayout from "@/app/_layout";

vi.stubGlobal("__DEV__", true);

const h = vi.hoisted(() => ({
  page: "sign-in",
  user: null as string | null,
  isOpen: false,
  tell: new Set<() => void>(),
  /** The pages that the app went to, and whether its own were there. */
  went: [] as string[],
  hasPages: false,
}));
const set = (change: Partial<typeof h>) =>
  act(() => {
    Object.assign(h, change);
    h.tell.forEach((tell) => tell());
  });

const passThrough = vi.hoisted(() => (props: any) => props.children ?? null);
const nothing = vi.hoisted(() => () => null);
vi.mock("@/lib/auth", () => ({
  AuthProvider: passThrough,
  useAuth: () => {
    const subscribe = (tell: () => void) => (h.tell.add(tell), () => h.tell.delete(tell));
    const userId = useSyncExternalStore(subscribe, () => h.user);
    return { isLoaded: true, isSignedIn: !!userId, userId };
  },
}));
vi.mock("expo-router", async () => {
  const { useEffect } = await import("react");
  const Stack = () => {
    useEffect(() => {
      h.hasPages = true;
      return () => void (h.hasPages = false);
    }, []);
    return null;
  };
  return {
    Stack: Object.assign(Stack, { Screen: () => null }),
    useSegments: () => [h.page],
    useRouter: () => ({
      replace: (page: string) => h.went.push(`${page} ${h.hasPages ? "in the app" : "too early"}`),
    }),
  };
});
vi.mock("@/components/DictDownloadGate", () => ({
  DictDownloadGate: ({ children }: any) => {
    const subscribe = (tell: () => void) => (h.tell.add(tell), () => h.tell.delete(tell));
    return useSyncExternalStore(subscribe, () => h.isOpen) ? children : null;
  },
}));
vi.mock("@/db/provider", () => ({ DatabaseProvider: passThrough }));
vi.mock("@/db/user-provider", () => ({ UserDatabaseProvider: passThrough }));
vi.mock("@/db/sync-provider", () => ({ SyncProvider: passThrough, useSync: () => ({}) }));
vi.mock("@/components/BrowserHistory", () => ({ BrowserHistory: nothing }));
vi.mock("@/components/BackgroundDownloadBanner", () => ({ BackgroundDownloadBanner: nothing }));
vi.mock("@/components/SyncChoiceModal", () => ({ SyncChoiceModal: nothing }));
vi.mock("@/components/AssociationBackfill", () => ({ AssociationBackfill: nothing }));
vi.mock("@/components/GlobalErrorHandler", () => ({ GlobalErrorHandler: passThrough }));
vi.mock("@/components/KeyboardDismissView", () => ({ KeyboardDismissView: passThrough }));
vi.mock("@/components/DbRecoveryScreen", () => ({ setRecoverySignedIn() {} }));
vi.mock("@/components/ErrorBoundary", () => ({ ErrorBoundary: passThrough }));
vi.mock("@/lib/theme-effect", () => ({ useThemeEffect() {} }));
vi.mock("@/lib/confirm", () => ({ confirm: async () => true }));
vi.mock("@/lib/sentry", () => ({ initSentry() {}, setSentryUser() {}, captureException() {} }));
vi.mock("react-native", () => ({ Platform: { OS: "web" }, View: passThrough }));
vi.mock("expo-font", () => ({ useFonts: () => [true, null] }));
vi.mock("expo-splash-screen", () => ({ preventAutoHideAsync() {}, hideAsync() {} }));
vi.mock("nativewind", () => ({ useColorScheme: () => ({ colorScheme: "light" }) }));
vi.mock("@react-navigation/native", () => ({
  ThemeProvider: passThrough,
  DarkTheme: {},
  DefaultTheme: {},
}));
vi.mock("react-native-gesture-handler", () => ({ GestureHandlerRootView: passThrough }));
vi.mock("react-native-reanimated", () => ({ ReducedMotionConfig: nothing, ReduceMotion: {} }));

afterEach(() => {
  cleanup();
  Object.assign(h, { page: "sign-in", user: null, isOpen: false, went: [] });
});

it.each(["sign-in", "sign-up"])("leaves %s once the pages are there", (page) => {
  Object.assign(h, { page, user: "ann" });
  render(<RootLayout />);
  expect(h.went).toEqual([]);
  set({ isOpen: true });
  expect(h.went).toEqual(["/dictionary in the app"]);
});

it("leaves it on signing in, and no other page", () => {
  h.isOpen = true;
  render(<RootLayout />);
  expect(h.went).toEqual([]);
  set({ user: "ann" });
  expect(h.went).toEqual(["/dictionary in the app"]);
  cleanup();
  Object.assign(h, { page: "(tabs)", went: [] });
  render(<RootLayout />);
  expect(h.went).toEqual([]);
});
