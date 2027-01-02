/**
 * The real app shell and auth pages, over a dictionary that takes a while to open.
 *
 * @vitest-environment jsdom
 */
import React, { useSyncExternalStore } from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.stubGlobal("__DEV__", true);
vi.stubGlobal("React", React);

const h = vi.hoisted(() => ({
  /** Without one the app runs in local mode, as a preview does. */
  clerkKey: undefined as string | undefined,
  page: "sign-in",
  user: null as string | null,
  /** What Clerk has of a sign-in under way. */
  signIn: { status: null } as Record<string, unknown>,
  isOpen: false,
  tell: new Set<() => void>(),
  subscribe: (tell: () => void) => (h.tell.add(tell), () => void h.tell.delete(tell)),
  /** The pages that the app went to, and whether its own were there. */
  went: [] as string[],
  hasPages: false,
  setActive: async () => {},
  pages: {} as Record<string, React.ComponentType>,
}));
const set = (change: Partial<typeof h>) =>
  act(() => {
    Object.assign(h, change);
    h.tell.forEach((tell) => tell());
  });

const passThrough = vi.hoisted(() => (props: any) => props.children ?? null);
const nothing = vi.hoisted(() => () => null);
vi.mock("@/lib/env", () => ({
  env: {
    get CLERK_PUBLISHABLE_KEY() {
      return h.clerkKey;
    },
  },
}));
vi.mock("@clerk/clerk-expo/token-cache", () => ({ tokenCache: {} }));
vi.mock("@clerk/clerk-expo", async () => {
  // Its hooks throw without its provider, as those of the app do.
  const clerk = await vi.importActual<any>("@clerk/clerk-react");
  return {
    ...clerk,
    ClerkProvider: passThrough,
    useAuth: () => {
      const userId = useSyncExternalStore(h.subscribe, () => h.user);
      return { isLoaded: true, isSignedIn: !!userId, userId };
    },
    useUser: () => ({ user: null }),
    useClerk: () => ({ client: { id: "client" }, addListener: () => () => {} }),
    useSignIn: () =>
      h.clerkKey
        ? { isLoaded: true, signIn: h.signIn, setActive: () => h.setActive() }
        : clerk.useSignIn(),
    useSignUp: () => (h.clerkKey ? { isLoaded: true, signUp: {} } : clerk.useSignUp()),
  };
});
vi.mock("expo-router", async () => {
  const { useEffect } = await import("react");
  const Stack = () => {
    useEffect(() => {
      h.hasPages = true;
      return () => void (h.hasPages = false);
    }, []);
    const Page = h.pages[useSyncExternalStore(h.subscribe, () => h.page)] ?? nothing;
    return <Page />;
  };
  return {
    Stack: Object.assign(Stack, { Screen: () => null }),
    useSegments: () => [useSyncExternalStore(h.subscribe, () => h.page)],
    useNavigationContainerRef: () => ({ getRootState: () => undefined }),
    useRouter: () => {
      const goTo = (page: string) => {
        h.went.push(`${page} ${h.hasPages ? "in the app" : "too early"}`);
        h.page = "(tabs)";
        h.tell.forEach((tell) => tell());
      };
      return { dismissTo: goTo, replace: goTo };
    },
  };
});
vi.mock("@/lib/navigation", () => ({ useSafeGoBack: () => () => {} }));
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0 }),
}));
vi.mock("@/components/ui/text", () => ({ Text: ({ children }: any) => <p>{children}</p> }));
vi.mock("@/components/auth/ProviderButtons", () => ({ ProviderButtons: () => null }));
vi.mock("@/components/ui/button", () => ({ Button: nothing }));
vi.mock("@/components/DictDownloadGate", () => ({
  DictDownloadGate: ({ children }: any) =>
    useSyncExternalStore(h.subscribe, () => h.isOpen) ? children : null,
}));
vi.mock("@/db/provider", () => ({ DatabaseProvider: passThrough }));
vi.mock("@/db/user-provider", () => ({ UserDatabaseProvider: passThrough }));
vi.mock("@/db/sync-provider", () => ({ SyncProvider: passThrough, useSync: () => ({}) }));
vi.mock("@/components/BrowserHistory", () => ({ BrowserHistory: nothing }));
vi.mock("@/components/BackgroundDownloadBanner", () => ({ BackgroundDownloadBanner: nothing }));
vi.mock("@/components/AccountQuestion", () => ({ AccountQuestion: passThrough }));
vi.mock("@/components/AiConsent", () => ({ AiConsent: nothing }));
vi.mock("@/components/AssociationBackfill", () => ({ AssociationBackfill: nothing }));
vi.mock("@/components/GlobalErrorHandler", () => ({ GlobalErrorHandler: passThrough }));
vi.mock("@/components/KeyboardDismissView", () => ({ KeyboardDismissView: passThrough }));
vi.mock("@/components/DbRecoveryScreen", () => ({ setRecoverySignedIn() {} }));
vi.mock("@/components/ErrorBoundary", () => ({ ErrorBoundary: passThrough }));
vi.mock("@/lib/theme-effect", () => ({ useThemeEffect() {} }));
vi.mock("@/lib/confirm", () => ({ confirm: async () => true }));
vi.mock("@/lib/sentry", () => ({ initSentry() {}, captureException() {} }));
vi.mock("react-native", () => ({
  Platform: { OS: "web" },
  AppState: { addEventListener: () => ({ remove() {} }) },
  View: passThrough,
  KeyboardAvoidingView: passThrough,
  ScrollView: passThrough,
  useWindowDimensions: () => ({ height: 800 }),
  TextInput: nothing,
}));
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

beforeEach(() => {
  // Whether there is a key is asked once, as the modules load.
  vi.resetModules();
  Object.assign(h, { clerkKey: "pk", page: "sign-in", user: null, isOpen: false, went: [] });
  h.signIn = { status: null };
});
afterEach(cleanup);

async function start() {
  h.pages = {
    "sign-in": (await import("@/app/sign-in")).default,
    "sign-up": (await import("@/app/sign-up")).default,
    "sso-callback": (await import("@/app/sso-callback")).default,
  };
  const { default: RootLayout } = await import("@/app/_layout");
  render(<RootLayout />);
}

it.each([
  ["sign-in", "with", "pk"],
  ["sign-up", "with", "pk"],
  ["sign-in", "without", undefined],
  ["sign-up", "without", undefined],
])("leaves %s once the pages are there, %s Clerk", async (page, _, clerkKey) => {
  Object.assign(h, { page, clerkKey, user: "ann" });
  await start();
  expect(h.went).toEqual([]);
  set({ isOpen: true });
  expect(h.went).toEqual(["/dictionary in the app"]);
});

it("shows the sign-in to those who are not, and leaves it once they are", async () => {
  h.isOpen = true;
  await start();
  expect(screen.getByText("Jiten")).toBeTruthy();
  expect(h.went).toEqual([]);
  set({ user: "ann" });
  expect(h.went).toEqual(["/dictionary in the app"]);
});

it("leaves no other page", async () => {
  Object.assign(h, { page: "(tabs)", user: "ann", isOpen: true });
  await start();
  expect(h.went).toEqual([]);
});

const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 20)));

it("goes on from the page that Apple and Google come back to as from the sign-in", async () => {
  h.page = "sso-callback";
  h.isOpen = true;
  h.signIn = { status: "complete", createdSessionId: "session" };
  // Clerk is done with the sign-in then, and every page is mounted anew.
  h.setActive = async () => set({ user: "ann", signIn: { status: null } });
  await start();
  await settle();
  expect(h.went).toEqual(["/dictionary in the app"]);
});

it.each([
  ["to the sign-in", null, "/sign-in in the app"],
  ["to the dictionary if signed in", "ann", "/dictionary in the app"],
])("leaves that page, opened by its address, %s", async (_, user, to) => {
  Object.assign(h, { page: "sso-callback", user, isOpen: true });
  await start();
  await settle();
  expect(h.went).toEqual([to]);
});
