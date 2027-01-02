/**
 * What becomes of the data on a phone when somebody signs in or up on it, and when the app is opened
 * again: the real app shell, auth pages and sync, with a `Modal` that iOS refuses as long as the
 * sheet of the auth page is there.
 *
 * @vitest-environment jsdom
 */
import React, { useEffect, useState, useSyncExternalStore } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type Database from "better-sqlite3";
import { getDataOwner, setDataOwner } from "@/db/data-owner";
import { CLOUD_APPEND_TABLES, MUTABLE_TABLES } from "@/db/sync-helpers";
import { getSyncMeta, setSyncMeta } from "@/db/sync-local";
import { USER_DB_MIGRATIONS } from "@/db/user-migrations";
import { wrapUserDb } from "@/db/user-db";
import { useUserDb } from "@/db/user-provider";
import { cloudFor } from "./local-cloud";
import { likeOpSqlite } from "./native-user-db";
import { sessionTokenOf } from "./session-token";
import { createMigratedDb, createTestDb } from "./test-db";

/** For how long the sheet of an auth page is still on its way out. */
const LEAVING_MS = 400;
/** For a sync. */
const LONG = { timeout: 5_000 };

const h = vi.hoisted(() => ({
  page: "sign-up",
  user: null as string | null,
  /** Whether Clerk has answered yet. */
  isLoaded: true,
  tell: new Set<() => void>(),
  subscribe: (tell: () => void) => (h.tell.add(tell), () => void h.tell.delete(tell)),
  pages: {} as Record<string, React.ComponentType>,
  isSheetUp: true,
  driver: null as any,
  cloud: null as any,
  canSignOut: true,
  hasDictionary: true,
  gates: 0,
  /** How often the pages were begun. */
  libraries: 0,
  hydrate: async () => {},
  /** What was asked with an alert, and what answers each. */
  asked: [] as { title: string; answer: (yes: boolean) => void }[],
}));
const set = (change: Partial<typeof h>) => {
  Object.assign(h, change);
  h.tell.forEach((tell) => tell());
};

const passThrough = vi.hoisted(() => (props: any) => props.children ?? null);
const nothing = vi.hoisted(() => () => null);
vi.mock("@/lib/env", () => ({ env: { CLERK_PUBLISHABLE_KEY: "pk", API_BASE_URL: "https://api" } }));
vi.mock("@clerk/clerk-expo/token-cache", () => ({ tokenCache: {} }));
vi.mock("@clerk/clerk-expo", () => {
  /** Clerk's answer to a request, which it makes anew each time. */
  const step = (status: string) => ({ ...requests, status, verifications: {} });
  const requests: Record<string, unknown> = {
    create: async () => step("complete"),
    prepareEmailAddressVerification: async () => step("missing_requirements"),
    attemptEmailAddressVerification: async () => step("complete"),
  };
  const setActive = async () => set({ user: "ann" });
  const resource = step("new");
  return {
    ClerkProvider: passThrough,
    useAuth: () => {
      const userId = useSyncExternalStore(h.subscribe, () => h.user);
      const signOut = async () => {
        if (!h.canSignOut) throw new Error("no answer");
        set({ user: null });
      };
      const isLoaded = useSyncExternalStore(h.subscribe, () => h.isLoaded);
      const known = isLoaded ? userId : undefined;
      return {
        isLoaded,
        isSignedIn: !!known,
        userId: known,
        signOut,
        getToken: async () => h.user && sessionTokenOf(h.user),
      };
    },
    useUser: () => ({ user: null }),
    useClerk: () => ({ client: { id: "client" }, addListener: () => () => {} }),
    useSignIn: () => ({ isLoaded: true, setActive, signIn: resource }),
    useSignUp: () => ({ isLoaded: true, setActive, signUp: resource }),
  };
});
vi.mock("expo-router", () => {
  const usePage = () => useSyncExternalStore(h.subscribe, () => h.page);
  const Stack = () => {
    const Page = h.pages[usePage()];
    return <Page />;
  };
  const leave = () => {
    set({ page: "(tabs)" });
    setTimeout(() => (h.isSheetUp = false), LEAVING_MS);
  };
  return {
    Stack: Object.assign(Stack, { Screen: nothing }),
    useSegments: () => [usePage()],
    useRouter: () => ({ dismiss: leave, dismissTo: leave }),
    useNavigationContainerRef: () => ({ getRootState: () => undefined }),
  };
});
vi.mock("react-native", () => {
  const Box = ({ children, accessibilityElementsHidden }: any) => (
    <div aria-hidden={accessibilityElementsHidden || undefined}>{children}</div>
  );
  return {
    Platform: { OS: "ios" },
    AppState: { addEventListener: () => ({ remove() {} }) },
    View: Box,
    ScrollView: Box,
    KeyboardAvoidingView: Box,
    useWindowDimensions: () => ({ height: 800 }),
    Pressable: Box,
    ActivityIndicator: nothing,
    TextInput: ({ accessibilityLabel, onChangeText }: any) => (
      <input aria-label={accessibilityLabel} onChange={(e) => onChangeText(e.target.value)} />
    ),
    // As RCTModalHostViewComponentView.mm: it counts as shown once it was asked for, and what iOS
    // refuses is never asked for again.
    Modal: ({ visible, children }: any) => {
      const [isRefused, setIsRefused] = useState<boolean | null>(null);
      useEffect(() => {
        if (visible) setIsRefused((before) => before ?? h.isSheetUp);
      }, [visible]);
      return visible && isRefused === false ? <div>{children}</div> : null;
    },
  };
});
vi.mock("@/components/ui/text", () => ({
  Text: ({ children, role }: any) => (role === "heading" ? <h2>{children}</h2> : <p>{children}</p>),
}));
vi.mock("@/components/ui/button", () => ({
  Button: ({ label, onPress, disabled }: any) => (
    <button onClick={onPress} disabled={disabled}>
      {label}
    </button>
  ),
}));
vi.mock("@/lib/announce", () => ({ announce() {} }));
vi.mock("@/lib/confirm", () => ({
  alert() {},
  confirm: (title: string) => new Promise<boolean>((answer) => h.asked.push({ title, answer })),
}));
vi.mock("@react-native-async-storage/async-storage", () => ({
  default: { getItem: async () => null, setItem: async () => {}, removeItem: async () => {} },
}));
vi.mock("@op-engineering/op-sqlite", () => ({
  IOS_LIBRARY_PATH: "/Library",
  open: () => ({ ...h.driver, close() {} }),
}));
vi.mock("@/db/user-provider", async () => await import("@/db/user-provider.native"));
vi.mock("@/db/turso-client", () => ({
  isSyncEnabled: () => true,
  REQUEST_LIMIT_MS: 120_000,
  createTursoClient: () => h.cloud,
}));
vi.mock("@/db/provider", () => ({
  DatabaseProvider: passThrough,
  useDatabase: () => ({ triggerBackgroundDownloads() {}, backgroundStatus: [] }),
}));
vi.mock("@/components/DictDownloadGate", () => ({
  DictDownloadGate: ({ children }: any) => {
    // It must stay the same one, or a download in it would begin again.
    const [number] = useState(() => ++h.gates);
    const isOpen = useSyncExternalStore(h.subscribe, () => h.hasDictionary);
    return isOpen ? children : <p>Download the dictionary, gate {number}</p>;
  },
}));
vi.mock("@/components/BrowserHistory", () => ({ BrowserHistory: nothing }));
vi.mock("@/components/BackgroundDownloadBanner", () => ({ BackgroundDownloadBanner: nothing }));
vi.mock("@/components/AiConsent", () => ({ AiConsent: nothing }));
vi.mock("@/components/AssociationBackfill", () => ({ AssociationBackfill: nothing }));
vi.mock("@/components/GlobalErrorHandler", () => ({
  GlobalErrorHandler: passThrough,
  notifyDbError() {},
}));
vi.mock("@/components/KeyboardDismissView", () => ({ KeyboardDismissView: passThrough }));
vi.mock("expo-file-system");
vi.mock("expo-file-system/legacy");
vi.mock("@/components/DbRecoveryScreen", () => ({
  setRecoverySignedIn() {},
  setRecoveryDb() {},
}));
vi.mock("@/components/ErrorBoundary", () => ({ ErrorBoundary: passThrough }));
vi.mock("@/components/PageLinks", () => ({ PageLinks: nothing }));
vi.mock("@/components/auth/ProviderButtons", () => ({ ProviderButtons: nothing }));
vi.mock("@/lib/navigation", () => ({ useSafeGoBack: () => () => {} }));
vi.mock("@/lib/theme-effect", () => ({ useThemeEffect() {} }));
vi.mock("@/lib/sentry", () => ({ initSentry() {}, captureException() {} }));
vi.mock("@/hooks/useAccountFlags", () => ({ useAccountFlags: () => true }));
vi.mock("@/lib/hydrate-user-stores", () => ({ hydrateUserStores: () => h.hydrate() }));
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0 }),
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

/** Stands for the screens: what they have, or that they wait for it. */
function Library() {
  const db = useUserDb();
  useEffect(() => void h.libraries++, []);
  const [titles, setTitles] = useState<string[]>();
  useEffect(() => {
    if (!db) return;
    const read = () =>
      db
        .getAllAsync<{ title: string }>("SELECT title FROM books WHERE deleted_at IS NULL")
        .then((rows) => setTitles(rows.map(({ title }) => title)))
        .catch(() => {});
    void read();
    const timer = setInterval(read, 50);
    return () => clearInterval(timer);
  }, [db]);
  return <p>{titles ? `Library: ${titles.sort().join(", ") || "empty"}` : "Loading"}</p>;
}

let raw: Database.Database;
let device: ReturnType<typeof wrapUserDb>;
let cloudDb: ReturnType<typeof createTestDb>;
const addBook = (db: typeof device, title: string) =>
  db.runAsync(
    "INSERT INTO books (id, title, raw_content, created_at, updated_at) VALUES (?, ?, 'x', ?, ?)",
    [title, title, "2026-01-01T00:00:00.000Z", "2026-01-01T00:00:00.000Z"],
  );
const books = async (db: typeof device) =>
  (await db.getAllAsync<{ title: string }>("SELECT title FROM books WHERE deleted_at IS NULL"))
    .map(({ title }) => title)
    .sort();
const press = (name: string) =>
  act(async () => void fireEvent.click(screen.getByRole("button", { name })));
const passed = (ms: number) => act(() => new Promise((resolve) => setTimeout(resolve, ms)));
/** And a little more. */
const NO_SECOND_TAP_MS = 800;
const question = () => screen.queryByRole("heading")?.textContent;
/** What a screen says to who looks at it, or null if something is over it. */
const library = () =>
  screen.queryByText(/^(Library|Loading)/)?.closest("[aria-hidden]")
    ? null
    : screen.queryByText(/^(Library|Loading)/)?.textContent;

beforeEach(async () => {
  vi.stubGlobal("__DEV__", true);
  vi.stubGlobal("fetch", async () => Response.json({ jwt: "token", url: "libsql://ann" }));
  for (const level of ["log", "warn", "error"] as const)
    vi.spyOn(console, level).mockImplementation(() => {});
  raw = createMigratedDb();
  raw.pragma(`user_version = ${USER_DB_MIGRATIONS.length}`);
  h.driver = likeOpSqlite(raw);
  device = wrapUserDb(h.driver);
  cloudDb = createTestDb();
  await addBook(cloudDb, "from the cloud");
  Object.assign(h, {
    user: null,
    isLoaded: true,
    isSheetUp: true,
    asked: [],
    cloud: cloudFor(cloudDb),
    canSignOut: true,
    hasDictionary: true,
    gates: 0,
    hydrate: async () => {},
  });
});
afterEach(async () => {
  cleanup();
  await new Promise((resolve) => setTimeout(resolve, 50));
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  raw.close();
  cloudDb.close();
});

async function openApp(page: string) {
  h.page = page;
  h.pages = {
    "sign-in": (await import("@/app/sign-in")).default,
    "sign-up": (await import("@/app/sign-up")).default,
    "(tabs)": Library,
  };
  const { default: RootLayout } = await import("@/app/_layout");
  render(<RootLayout />);
}

describe.each(["sign-up", "sign-in"])("after the %s", (page) => {
  /** Through the page, up to the moment Clerk says who it is. */
  async function enter() {
    await openApp(page);
    await passed(100);
    await press(page === "sign-up" ? "Sign Up" : "Sign In");
    if (page === "sign-up") {
      await passed(20);
      await press("Verify Email");
    }
    await waitFor(() => expect(h.page).toBe("(tabs)"));
  }

  it("asks what becomes of the data on the phone, and shows no empty library meanwhile", async () => {
    await addBook(device, "from the phone");
    await enter();
    await waitFor(() => expect(question()).toBe("Existing Local Data"));
    await passed(2 * LEAVING_MS);
    expect(question()).toBe("Existing Local Data");
    expect(library()).toBeNull();
    expect(await getDataOwner(device)).toBeNull();

    await press("Merge");
    await waitFor(() => expect(library()).toBe("Library: from the cloud, from the phone"), LONG);
    expect(question()).toBeUndefined();
    await waitFor(async () => expect(await books(cloudDb)).toHaveLength(2), LONG);
  });

  it("has the data deleted only if that is said twice, and says that it is at work", async () => {
    await addBook(device, "from the phone");
    await enter();
    await waitFor(() => expect(question()).toBe("Existing Local Data"));
    await press("Use Cloud Data");
    expect(question()).toBe("Delete the data on this device?");
    await passed(NO_SECOND_TAP_MS);
    await press("Back");
    expect(question()).toBe("Existing Local Data");
    await press("Use Cloud Data");
    const { execute } = h.cloud;
    h.cloud.execute = async (statement: any) => (await passed(200), execute(statement));
    await passed(NO_SECOND_TAP_MS);
    await press("Delete and Use Cloud Data");
    expect(question()).toBe("One moment");
    expect(library()).toBeNull();
    h.cloud.execute = execute;
    await waitFor(() => expect(library()).toBe("Library: from the cloud"), LONG);
    expect(question()).toBeUndefined();
  });

  it.each([
    ["the first question", []],
    ["the second", ["Use Cloud Data"]],
  ])("can be left at %s, with nothing deleted or sent", async (_, before) => {
    await addBook(device, "from the phone");
    await enter();
    await waitFor(() => expect(question()).toBe("Existing Local Data"));
    for (const button of before) {
      await press(button);
      await passed(NO_SECOND_TAP_MS);
    }
    await press("Sign Out, Change Nothing");
    await waitFor(() => expect(h.user).toBeNull());
    await waitFor(() => expect(library()).toBe("Library: from the phone"), LONG);
    expect(question()).toBeUndefined();
    expect(await getDataOwner(device)).toBeNull();
    expect(await books(cloudDb)).toEqual(["from the cloud"]);
  });

  it("takes no second tap in the same place, whatever lies there then", async () => {
    await addBook(device, "from the phone");
    await enter();
    await waitFor(() => expect(question()).toBe("Existing Local Data"));
    await press("Use Cloud Data");
    for (const name of ["Back", "Sign Out, Change Nothing", "Delete and Use Cloud Data"])
      await press(name);
    await passed(100);
    expect(h.user).toBe("ann");
    expect(question()).toBe("Delete the data on this device?");
    // Each time the page comes up.
    await passed(NO_SECOND_TAP_MS);
    await press("Back");
    await press("Use Cloud Data");
    await press("Delete and Use Cloud Data");
    expect(question()).toBe("Delete the data on this device?");
    expect(await books(device)).toEqual(["from the phone"]);
  });

  it("does not ask again once the answer was carried out, whatever fails then", async () => {
    await addBook(device, "from the phone");
    await enter();
    await waitFor(() => expect(question()).toBe("Existing Local Data"));
    await press("Use Cloud Data");
    await passed(NO_SECOND_TAP_MS);
    h.hydrate = async () => {
      throw new Error("The lists could not be read.");
    };
    await press("Delete and Use Cloud Data");
    await waitFor(() => expect(library()).toBe("Library: from the cloud"), LONG);
    expect(question()).toBeUndefined();
    expect(await getDataOwner(device)).toBe("ann");
  });

  it("asks again, and says why, if the sign-out fails", async () => {
    await addBook(device, "from the phone");
    await enter();
    await waitFor(() => expect(question()).toBe("Existing Local Data"));
    h.canSignOut = false;
    await press("Sign Out, Change Nothing");
    await waitFor(() => screen.getByText(/Could not sign out.*Please choose again/s), LONG);
    expect(await books(device)).toEqual(["from the phone"]);
    h.canSignOut = true;
    await press("Sign Out, Change Nothing");
    await waitFor(() => expect(library()).toBe("Library: from the phone"), LONG);
  });

  it("asks again, and says why, if the cloud does not answer", async () => {
    await addBook(device, "from the phone");
    await enter();
    await waitFor(() => expect(question()).toBe("Existing Local Data"));
    const { execute } = h.cloud;
    h.cloud.execute = async () => {
      throw new Error("The cloud is closed.");
    };
    await press("Use Cloud Data");
    await passed(NO_SECOND_TAP_MS);
    await press("Delete and Use Cloud Data");
    await waitFor(() => screen.getByText(/The cloud is closed.*Please choose again/s), LONG);
    // With nothing over it.
    expect(question()).toBe("Existing Local Data");
    expect(await books(device)).toEqual(["from the phone"]);
    h.cloud.execute = execute;
    await press("Merge");
    await waitFor(() => expect(library()).toBe("Library: from the cloud, from the phone"), LONG);
  });

  it("asks nothing on a phone without data of its own", async () => {
    const seen = new Set<string | undefined>();
    const watch = setInterval(() => seen.add(question() ?? undefined), 5);
    await enter();
    await waitFor(() => expect(library()).toBe("Library: from the cloud"), LONG);
    clearInterval(watch);
    // Only the titles of the pages themselves.
    expect([...seen].filter((title) => title && !/^(Jiten|Create Account)$/.test(title))).toEqual(
      [],
    );
    expect(h.asked).toEqual([]);
  });

  describe("on a phone with another account's data", () => {
    beforeEach(async () => {
      await setDataOwner(device, "ben");
      await addBook(device, "ben's");
    });

    it("asks, and says so under the question", async () => {
      await enter();
      await waitFor(() => expect(h.asked).toHaveLength(1));
      expect([h.asked[0].title, question()]).toEqual(["Different account", "Different account"]);
      expect(library()).toBeNull();
      await act(async () => h.asked[0].answer(true));
      await waitFor(() => expect(library()).toBe("Library: from the cloud"), LONG);
      expect(question()).toBeUndefined();
      expect(await books(cloudDb)).toEqual(["from the cloud"]);
    });

    it("asks once more if the sign-out fails", async () => {
      await enter();
      await waitFor(() => expect(h.asked).toHaveLength(1));
      h.canSignOut = false;
      await act(async () => h.asked[0].answer(false));
      await waitFor(() => expect(h.asked).toHaveLength(2));
      await passed(100);
      expect([h.asked.length, question()]).toEqual([2, "Different account"]);
      h.canSignOut = true;
      await act(async () => h.asked[1].answer(false));
      await waitFor(() => expect(library()).toBe("Library: ben's"));
    });

    it("asks again on demand, and only the last question counts", async () => {
      await enter();
      await waitFor(() => expect(h.asked).toHaveLength(1));
      await press("Show the question");
      expect(h.asked).toHaveLength(2);
      // As Android answers an alert that another one closes.
      await act(async () => h.asked[0].answer(false));
      await passed(50);
      expect([h.user, question()]).toEqual(["ann", "Different account"]);
      await act(async () => h.asked[1].answer(false));
      await waitFor(() => expect(h.user).toBeNull());
      await waitFor(() => expect(library()).toBe("Library: ben's"));
      expect(await getDataOwner(device)).toBe("ben");
    });
  });
});

describe("when the app is opened on a phone whose data is the account's", () => {
  /** Of what is synced, each row whole. */
  const all = async (db: typeof device) =>
    Object.fromEntries(
      await Promise.all(
        [...MUTABLE_TABLES, ...CLOUD_APPEND_TABLES].map(async ({ name }) => {
          const rows = await db.getAllAsync<object>(`SELECT * FROM ${name}`);
          return [name, rows.map((row) => JSON.stringify(row)).sort()];
        }),
      ),
    );
  const SYNCED_AT = "last_sync_completed_at";
  const LONG_AGO = "2026-01-02T00:00:00.000Z";
  const hasSynced = () =>
    waitFor(async () => expect(await getSyncMeta(device, SYNCED_AT)).not.toBe(LONG_AGO), LONG);
  const OWN = "Library: from the cloud, from the phone";
  /** Whatever was on the screen since the app was opened. */
  let seen: Set<string>;
  const watcher = new MutationObserver(() => seen.add(question() ?? library() ?? "nothing"));
  async function openAgain(clerk: { isLoaded: boolean }) {
    cleanup();
    h.gates = 0;
    await passed(50);
    await setSyncMeta(device, SYNCED_AT, LONG_AGO);
    set({ user: "ann", isSheetUp: false, asked: [], ...clerk });
    seen = new Set();
    watcher.observe(document.body, { childList: true, subtree: true, characterData: true });
    await openApp("(tabs)");
  }

  beforeEach(async () => {
    const at = "2026-01-01T00:00:00.000Z";
    await addBook(device, "from the phone");
    await device.runAsync(
      "INSERT INTO lists (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)",
      [...["list", "of the phone"], ...[at, at]],
    );
    await device.runAsync(
      `INSERT INTO srs_cards (id, list_id, entry_id, due, stability, difficulty, elapsed_days,
         scheduled_days, reps, lapses, state, created_at, updated_at)
       VALUES ('card', 'list', 1, ?, 3, 5, 1, 3, 4, 1, 2, ?, ?)`,
      [at, at, at],
    );
    set({ user: "ann", isSheetUp: false });
    await openApp("(tabs)");
    await waitFor(() => expect(question()).toBe("Existing Local Data"));
    await press("Merge");
    await waitFor(() => expect(library()).toBe(OWN), LONG);
    await waitFor(async () => expect(await books(cloudDb)).toHaveLength(2), LONG);
    await waitFor(async () => expect(await getSyncMeta(device, SYNCED_AT)).toBeTruthy(), LONG);
  });
  afterEach(() => watcher.disconnect());

  it("asks nothing, and leaves every row as it was here and in the cloud, twice over", async () => {
    const [here, there] = [await all(device), await all(cloudDb)];
    expect([here.srs_cards, there.srs_cards].map((rows) => rows.length)).toEqual([1, 1]);
    for (let start = 0; start < 2; start++) {
      await openAgain({ isLoaded: true });
      await waitFor(() => expect(library()).toBe(OWN));
      await hasSynced();
      expect([...seen].sort()).toEqual([OWN, "Loading"]);
      expect(h.asked).toEqual([]);
      expect(await all(device)).toEqual(here);
      expect(await all(cloudDb)).toEqual(there);
    }
  });

  it("offers the dictionary before Clerk has answered, and opens no data until then", async () => {
    h.hasDictionary = false;
    await openAgain({ isLoaded: false });
    await passed(300);
    expect(screen.getByText("Download the dictionary, gate 1")).toBeTruthy();
    await act(async () => set({ isLoaded: true }));
    await passed(300);
    // The same one, where the download may be under way.
    expect(screen.getByText("Download the dictionary, gate 1")).toBeTruthy();
    expect([...seen]).toEqual(["nothing"]);
    expect(await getSyncMeta(device, SYNCED_AT)).toBe(LONG_AGO);
  });

  it("waits for Clerk as long as before if the dictionary takes a while", async () => {
    h.hasDictionary = false;
    await openAgain({ isLoaded: false });
    h.libraries = 0;
    await passed(1_500);
    await act(async () => set({ hasDictionary: true }));
    // 5.7 seconds after the start.
    await passed(4_200);
    expect(screen.getByText("Opening Jiten...")).toBeTruthy();
    await act(async () => set({ isLoaded: true }));
    await waitFor(() => expect(library()).toBe(OWN));
    // Not first without the account, and then once more with it.
    expect(h.libraries).toBe(1);
  }, 20_000);

  it("says that it opens while it has the dictionary and not yet the account", async () => {
    await openAgain({ isLoaded: false });
    await passed(300);
    expect(screen.getByText("Opening Jiten...")).toBeTruthy();
    await act(async () => set({ isLoaded: true }));
    await waitFor(() => expect(library()).toBe(OWN));
    expect(screen.queryByText("Opening Jiten...")).toBeNull();
    // Neither an empty library nor the question of a first sign-in.
    expect([...seen].sort()).toEqual([OWN, "Loading", "nothing"]);
    expect(h.asked).toEqual([]);
  });

  it("shows the data after 5 seconds if Clerk has not answered, and once it does", async () => {
    const [here, there] = [await all(device), await all(cloudDb)];
    await openAgain({ isLoaded: false });
    await passed(1_000);
    expect(library()).toBeUndefined();
    await waitFor(() => expect(library()).toBe(OWN), { timeout: 6_000 });
    await passed(500);
    expect(await getSyncMeta(device, SYNCED_AT)).toBe(LONG_AGO);

    await act(async () => set({ isLoaded: true }));
    await hasSynced();
    await waitFor(() => expect(library()).toBe(OWN));
    expect([...seen].sort()).toEqual([OWN, "Loading", "nothing"]);
    expect(h.asked).toEqual([]);
    expect(await getDataOwner(device)).toBe("ann");
    expect(await all(device)).toEqual(here);
    expect(await all(cloudDb)).toEqual(there);
  }, 20_000);
});
