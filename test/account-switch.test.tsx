/**
 * Accounts taking turns on one device: the real app shell, database providers,
 * sync provider and engine, with a local database standing in for each server.
 * Whatever happens, no account may end up with a row made under another.
 *
 * @vitest-environment jsdom
 */
import React, { useEffect, useSyncExternalStore } from "react";
import { getDefaultStore } from "jotai";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getDataOwner, setDataOwner } from "@/db/data-owner";
import { getUserDrizzle } from "@/db/drizzle";
import {
  CLOUD_APPEND_TABLES,
  LOCAL_APPEND_TABLES,
  MUTABLE_TABLES,
  softDelete,
} from "@/db/sync-helpers";
import { writeForSure } from "@/db/sync-local";
import { USER_DB_MIGRATIONS } from "@/db/user-migrations";
import { wrapUserDb, type WrappedUserDb } from "@/db/user-db";
import { importBackup } from "@/lib/data-backup";
import type { OwnerCheck } from "@/lib/delete-account";
import { runSyncChoice } from "@/lib/sync-choice";
import { importListToDb } from "@/lib/list-transfer";
import { takeBackConfusion } from "@/lib/practice-logger";
import { setBookSaved } from "@/lib/saved-books";
import { UNTOUCHED_DATE } from "@/lib/seed-default-lists";
import { cloudFor } from "@/test/local-cloud";
import { claimsOf } from "@/lib/token-claims";
import { sessionTokenOf } from "@/test/session-token";
import { answerOverHttp, createSyncServer } from "@/test/sync-server";
import { likeOpSqlite } from "@/test/native-user-db";
import { createMigratedDb, createTestDb } from "@/test/test-db";

type TestDb = ReturnType<typeof createTestDb>;

const h = vi.hoisted(() => ({
  row: (): React.ReactNode => null,
  /** The user database provider of the platform under test. */
  userProvider: null as any,
  syncProvider: null as any,
  user: null as string | null,
  /** Whether the sign-in service's server has said that this is who is signed in. */
  isConfirmed: true,
  onUser: new Set<() => void>(),
  device: null as any,
  /** The native driver over the same database. */
  driver: null as any,
  clouds: {} as Record<string, any>,
  delay: async (): Promise<void> => {},
  questions: [] as string[],
  answer: true as boolean | null,
  reply: null as ((yes: boolean) => void) | null,
  alerts: [] as string[],
  storage: new Map<string, string>(),
  app: null as any,
  failSignOut: false,
  signOutHangs: false,
  /** Set, the screen is the dialog that deletes data and accounts. */
  hydrated: [] as unknown[],
  /** What would bring up the recovery screen. */
  dbErrors: [] as string[],
  /** What a screen saves as it closes. */
  onLeave: null as ((db: any) => void) | null,
  /** What the first sign-in's question was given, and whether it is there. */
  choice: { visible: false } as any,
  FirstSyncQuestion: null as any,
  /** The real lock between windows, and what another window is heard by. */
  lock: null as any,
  channel: null as any,
  /** How often the screens were built, and the large downloads begun. */
  mounts: 0,
  downloads: 0,
  /** Reads that native ends without a row or a word. */
  failReads: null as RegExp | null,
  /** A build that syncs with nothing. */
  syncOff: false,
  /** The database cannot store a transaction, which native says nothing of. */
  failCommit: false,
  /** How often this window has given its databases up. */
  handOvers: 0,
  /** Nothing outside the device answers. */
  offline: false,
  /** The cloud no longer takes this device's token. */
  refused: false,
  /** Stands for the cloud's web address, for a test with the app's own client. */
  toCloud: null as ((request: Request, init?: RequestInit) => Promise<Response>) | null,
  /** The sign-in service's word for who this is. */
  getToken: async (_options?: { skipCache?: boolean }): Promise<string | null> => null,
  /** What the server answers a request for a token with. */
  tokenStatus: 200,
  /** The token it answers with, and how often it was asked. */
  token: "token",
  tokensAsked: 0,
  /** A statement the browser's database takes long over. */
  slow: null as string | null,
  deleteAccount: null as (() => Promise<void>) | null,
  /** What Clerk says before that. */
  checkAccount: async (_hasProved?: boolean): Promise<void> => {},
  askOwner: async (): Promise<OwnerCheck> => Promise.reject(new Error("not expected")),
  DeleteAccountModal: null as any,
  /** Set, the screen is the dialog of the hard sync. */
  hardSync: false,
  HardSyncModal: null as any,
  /** How often that dialog has closed. */
  closed: 0,
  /** The dictionary on the device, once a test gives it one. */
  dictDb: null as any,
  /** Set, the screen is a page that needs the built-in lists. */
  needsLists: false,
  onNeed: new Set<() => void>(),
  useBuiltInLists: null as any,
}));

vi.stubGlobal("__DEV__", true);
vi.stubGlobal(
  "BroadcastChannel",
  class {
    constructor() {
      h.channel = this;
    }
    postMessage() {}
  },
);
const reach = () => {
  if (h.offline) throw new TypeError("Network request failed");
};
vi.stubGlobal("fetch", async (to: string | Request, init?: RequestInit) => {
  if (typeof to !== "string") return h.toCloud!(to, init);
  // As the server does: for whoever the session token is of.
  const user = claimsOf(new Headers(init?.headers).get("authorization")!)?.sub;
  await new Promise((resolve) => setTimeout(resolve, 20));
  reach();
  h.tokensAsked += 1;
  const answer =
    h.tokenStatus === 200
      ? { jwt: h.token, url: `libsql://${user}` }
      : h.tokenStatus === 503
        ? { error: "Syncing is not available at the moment.", code: "sync_unavailable" }
        : { error: `Try again in ${Date.now()} ms.` };
  return new Response(JSON.stringify(answer), { status: h.tokenStatus });
});
vi.stubGlobal("__expoSqliteCloseVFS", async () => {
  h.handOvers += 1;
  await h.device.runAsync("ROLLBACK").catch(() => {});
});
/** Another window in view asks for the databases, and this one says where they are. */
const useElsewhere = () =>
  h.channel.onmessage({
    data: { type: "please-release", claim: { visible: true, at: Date.now() + 1, id: 1 } },
  });
const setUser = (user: string | null, isConfirmed = true) => {
  Object.assign(h, { user, isConfirmed });
  h.onUser.forEach((tell) => tell());
};

vi.mock("@/lib/auth", () => {
  const signOut = async () => {
    if (h.failSignOut) throw new Error("no answer from the server");
    if (h.signOutHangs) await new Promise(() => {});
    setUser(null);
  };
  const subscribe = (tell: () => void) => (h.onUser.add(tell), () => h.onUser.delete(tell));
  return {
    AuthProvider: ({ children }: any) => children,
    useUser: () => ({ user: null }),
    useIsAccountConfirmed: () => useSyncExternalStore(subscribe, () => h.isConfirmed),
    useAuth: () => {
      const userId = useSyncExternalStore(subscribe, () => h.user);
      return {
        isLoaded: true,
        isSignedIn: !!userId,
        userId,
        signOut,
        getToken: (options?: { skipCache?: boolean }) => h.getToken(options),
      };
    },
  };
});
vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: async (key: string) => h.storage.get(key) ?? null,
    setItem: async (key: string, value: string) => void h.storage.set(key, value),
    removeItem: async (key: string) => void h.storage.delete(key),
  },
}));
vi.mock("@/lib/confirm", () => ({
  alert: (_title: string, message: string) => h.alerts.push(message),
  confirm: async (_title: string, message: string) => {
    h.questions.push(message);
    return h.answer ?? new Promise<boolean>((resolve) => (h.reply = resolve));
  },
}));

// The drivers. Native closes its connection when the account changes, and what
// still uses it fails. On web every account shares one that stays open.
const statement = async (sql: string, params: any[] = []) => {
  if (/^\s*(SELECT|PRAGMA \w+$|PRAGMA table_info)/i.test(sql))
    return { rows: await h.device.getAllAsync(sql, params), rowsAffected: 0 };
  return { rows: [], rowsAffected: (await h.device.runAsync(sql, params)).changes };
};
vi.mock("@op-engineering/op-sqlite", () => ({
  IOS_LIBRARY_PATH: "/Library",
  open: () => {
    let closed = false;
    return {
      ...h.driver,
      close: () => {
        closed = true;
        h.driver.executeSync("ROLLBACK");
      },
      execute: async (sql: string, params?: any[]) => {
        await new Promise((resolve) => setTimeout(resolve, 1));
        if (closed) throw new Error("Null connection");
        if (h.failCommit && sql === "COMMIT") sql = "ROLLBACK";
        if (h.failReads?.test(sql)) return { rows: [], rowsAffected: 0 };
        return h.driver.executeSync(sql, params);
      },
    };
  },
}));
vi.mock("expo-sqlite", () => {
  const open = () => {
    const { handOvers } = h;
    const run = async (sql: string, params?: any[]) => {
      await new Promise((resolve) => setTimeout(resolve, sql === h.slow ? 2_000 : 1));
      if (h.handOvers !== handOvers) throw new Error("Database not found");
      if (h.failCommit && sql === "COMMIT") {
        await statement("ROLLBACK");
        throw new Error("disk full");
      }
      return statement(sql, params);
    };
    return {
      execAsync: run,
      runAsync: async (sql: string, params?: any[]) => ({
        changes: (await run(sql, params)).rowsAffected,
        lastInsertRowId: 0,
      }),
      getAllAsync: async (sql: string, params?: any[]) => (await run(sql, params)).rows,
      getFirstAsync: async (sql: string, params?: any[]) =>
        (await run(sql, params)).rows[0] ?? null,
    };
  };
  return { openDatabaseAsync: async () => open() };
});
vi.mock("@/db/user-provider", () => ({
  UserDatabaseProvider: (props: any) => <h.userProvider.UserDatabaseProvider {...props} />,
  useUserDb: () => h.userProvider.useUserDb(),
}));
vi.mock("@/db/turso-client", () => ({
  isSyncEnabled: () => !h.syncOff,
  REQUEST_LIMIT_MS: 120_000,
  createTursoClient: (access: { url: string }, renew: unknown) => {
    const cloud = h.clouds[access.url.replace("libsql://", "")];
    return cloud.connect?.(access, renew) ?? cloud.client;
  },
}));

const passThrough = vi.hoisted(() => (props: any) => props.children ?? null);
vi.mock("@/db/provider", () => ({
  DatabaseProvider: passThrough,
  useDatabase: () => ({
    triggerBackgroundDownloads: () => void (h.downloads += 1),
    backgroundStatus: [],
    dictDb: h.dictDb,
    course: null,
  }),
}));
vi.mock("@/components/AiConsent", () => ({ AiConsent: () => null, AiSettingsCard: () => null }));
const ListsPage = () => {
  h.useBuiltInLists();
  return null;
};
const openLists = (isOpen: boolean) => {
  h.needsLists = isOpen;
  h.onNeed.forEach((tell) => tell());
};
vi.mock("@/components/AssociationBackfill", () => ({
  // Stands for a screen: it sees what any screen sees.
  AssociationBackfill: () => {
    const db = h.userProvider.useUserDb();
    h.app = { sync: h.syncProvider.useSync(), db };
    useEffect(() => () => void (db && h.onLeave?.(db)), [db]);
    useEffect(() => {
      h.mounts += 1;
      return () => void (h.app = { ...h.app, db: null });
    }, []);
    const subscribe = (tell: () => void) => (h.onNeed.add(tell), () => h.onNeed.delete(tell));
    if (useSyncExternalStore(subscribe, () => h.needsLists)) return <ListsPage />;
    if (h.hardSync) return <h.HardSyncModal visible onClose={() => (h.closed += 1)} />;
    if (!h.deleteAccount) return null;
    return (
      <h.DeleteAccountModal
        visible
        onClose={() => {}}
        accountDeletion={{
          check: (hasProved?: boolean) => h.checkAccount(hasProved),
          askOwner: () => h.askOwner(),
          run: () => h.deleteAccount!(),
        }}
      />
    );
  },
}));
vi.mock("@/components/DictDownloadGate", () => ({
  DictDownloadGate: ({ children }: any) => {
    const { subscribeToHandOver, isDatabaseElsewhere } = h.lock;
    return useSyncExternalStore(subscribeToHandOver, isDatabaseElsewhere) ? null : children;
  },
}));
vi.mock("@/components/FirstSyncQuestion", () => ({
  FirstSyncQuestion: (props: any) => {
    h.choice = { ...props, visible: true };
    useEffect(() => () => void (h.choice = { ...h.choice, visible: false }), []);
    return <h.FirstSyncQuestion {...props} />;
  },
}));
vi.mock("@/components/GlobalErrorHandler", () => ({
  GlobalErrorHandler: passThrough,
  notifyDbError: (err: Error) => h.dbErrors.push(err.message),
}));
vi.mock("@/components/KeyboardDismissView", () => ({ KeyboardDismissView: passThrough }));
vi.mock("expo-file-system");
vi.mock("expo-file-system/legacy");
vi.mock("@/components/DbRecoveryScreen", () => ({
  DbRecoveryScreen: () => null,
  setRecoverySignedIn() {},
  setRecoveryDb() {},
}));
vi.mock("@/components/ErrorBoundary", () => ({ ErrorBoundary: passThrough }));
vi.mock("@/lib/sentry", () => ({
  initSentry() {},
  captureException() {},
}));
vi.mock("@/lib/theme-effect", () => ({ useThemeEffect() {} }));
vi.mock("@/lib/hydrate-user-stores", () => ({
  hydrateUserStores: async (db: unknown) => void h.hydrated.push(db),
}));
vi.mock("react-native", () => ({
  InteractionManager: {
    runAfterInteractions: (run: () => void) => {
      const timer = setTimeout(run, 1);
      return { cancel: () => clearTimeout(timer) };
    },
  },
  Platform: { OS: "ios" },
  AppState: { addEventListener: () => ({ remove() {} }) },
  View: ({ children }: any) => children ?? null,
  ScrollView: ({ children }: any) => children,
  KeyboardAvoidingView: ({ children }: any) => children,
  TextInput: ({ value, onChangeText, accessibilityLabel }: any) => (
    <input
      aria-label={accessibilityLabel}
      value={value}
      onChange={(e) => onChangeText(e.target.value)}
    />
  ),
  Modal: ({ children }: any) => children,
  ActivityIndicator: () => null,
  AccessibilityInfo: { announceForAccessibility() {} },
  Pressable: ({ children }: any) => children,
  Switch: ({ value, onValueChange }: any) => (
    <input type="checkbox" checked={value} onChange={() => onValueChange(!value)} />
  ),
  useWindowDimensions: () => ({ width: 400, height: 800 }),
}));
vi.mock("@/components/ui/text", () => ({ Text: ({ children }: any) => children ?? null }));
vi.mock("@/components/ui/separator", () => ({ Separator: () => null }));
vi.mock("@/components/ui/button", () => ({
  Button: ({ label, onPress, disabled }: any) => (
    <button onClick={onPress} disabled={disabled}>
      {label}
    </button>
  ),
}));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock("expo-font", () => ({ useFonts: () => [true, null] }));
vi.mock("expo-splash-screen", () => ({
  preventAutoHideAsync: async () => {},
  hideAsync: async () => {},
}));
vi.mock("expo-router", () => ({
  useFocusEffect: (effect: () => (() => void) | undefined) => useEffect(effect, [effect]),
  // The tabs, with the one thing in them that these tests read.
  Stack: Object.assign(() => h.row(), { Screen: () => null }),
  useRouter: () => ({ replace() {} }),
  useSegments: () => ["(tabs)", "lists"],
  useNavigationContainerRef: () => ({}),
}));
vi.mock("@/components/BrowserHistory", () => ({ BrowserHistory: () => null }));
vi.mock("nativewind", () => ({ useColorScheme: () => ({ colorScheme: "light" }) }));
vi.mock("@react-navigation/native", () => ({
  ThemeProvider: passThrough,
  DarkTheme: {},
  DefaultTheme: {},
}));
vi.mock("react-native-gesture-handler", () => ({ GestureHandlerRootView: passThrough }));
vi.mock("react-native-reanimated", () => ({ ReducedMotionConfig: () => null, ReduceMotion: {} }));

const USERS = ["ann", "ben"];
/** As Clerk does: that of whoever is signed in by then. */
const currentToken = async () => (h.user ? sessionTokenOf(h.user) : null);
let clock = 0;
let random = Math.random;
const opened: TestDb[] = [];
const open = () => {
  const db = createTestDb();
  opened.push(db);
  return db;
};

/** Let time pass, with everything that waits for it. */
async function pass(ms: number) {
  let over = false;
  setTimeout(() => (over = true), ms);
  while (!over) {
    for (let i = 0; i < 3; i++) await new Promise((resolve) => setImmediate(resolve));
    vi.advanceTimersToNextTimer();
  }
  for (let i = 0; i < 3; i++) await new Promise((resolve) => setImmediate(resolve));
}

/** Let time pass, and tell how often the banner came up to say that a sync failed. */
async function announced(seconds: number) {
  let times = 0;
  for (let shown = false; seconds > 0; seconds--) {
    await pass(1_000);
    const shows = !!screen.queryByText(/Sync failed/);
    if (shows && !shown) times += 1;
    shown = shows;
  }
  return times;
}

const TABLES = {
  lists: "INSERT INTO lists (id, name, created_at, updated_at) VALUES (?, 'x', ?, ?)",
  srs_cards: `INSERT INTO srs_cards (id, list_id, entry_id, due, stability, difficulty, elapsed_days,
    scheduled_days, reps, lapses, state, created_at, updated_at)
    SELECT id, id, 1, '', 0, 0, 0, 0, 0, 0, 0, created_at, updated_at FROM lists WHERE id = ?`,
  books:
    "INSERT INTO books (id, title, raw_content, created_at, updated_at) VALUES (?, 'x', 'text', ?, ?)",
  course_progress: `INSERT INTO course_progress (id, course, unit, node, crown, first_seen_at, updated_at)
    VALUES (?, 'rtk', 1, 1, 1, ?, ?)`,
};
/** One new row of each kind, named after the account that made it. */
async function add(db: WrappedUserDb, owner: string) {
  const name = `${owner}-${clock++}`;
  const now = new Date().toISOString();
  for (const sql of Object.values(TABLES))
    await db.runAsync(sql, [name, now, now].slice(0, sql.split("?").length - 1));
  await db.runAsync("INSERT INTO review_marks (id, entry_id, marked_at) VALUES (?, 1, ?)", [
    name,
    now,
  ]);
  return name;
}
/** Words marked for review, which stay on the device. */
const marks = async () =>
  (await h.device.getAllAsync("SELECT id FROM review_marks")).map((row: any) => row.id);
async function rows(db: WrappedUserDb) {
  const found: string[] = [];
  for (const table of Object.keys(TABLES)) {
    const own = table === "lists" || table === "books" ? "WHERE is_default = 0" : "";
    const ids = await db.getAllAsync<{ id: string }>(`SELECT id FROM ${table} ${own}`);
    found.push(...ids.map((row) => `${table} ${row.id}`));
  }
  return found.sort();
}
const inAll = (names: string[]) =>
  Object.keys(TABLES)
    .flatMap((table) => names.map((name) => `${table} ${name}`))
    .sort();
const foreign = async (db: WrappedUserDb, owner: string) =>
  (await rows(db)).filter((row) => !row.includes(` ${owner}-`));

/** Let the database fail to store one kind of write, as when the disk is full. */
const refuse = (write: string) =>
  h.device.runAsync(
    `CREATE TRIGGER refuse BEFORE ${write} BEGIN SELECT RAISE(ABORT, 'disk full'); END`,
  );
const accept = () => h.device.runAsync("DROP TRIGGER refuse");

/** An edit on screen, waiting for the app's clock as it does. */
async function edit(owner: string, tell = () => h.app.sync.markDirty()) {
  let saving = true;
  const done = add(h.app.db, owner).finally(() => (saving = false));
  done.catch(() => {});
  // It may have to wait for a page of a sync.
  do await pass(10);
  while (saving);
  tell();
  return done;
}
async function start(platform: "web" | "native") {
  h.userProvider = await (platform === "web"
    ? vi.importActual("@/db/user-provider.web")
    : import("@/db/user-provider.native"));
  h.syncProvider = await import("@/db/sync-provider");
  h.lock = await import("@/db/web-lock");
  h.FirstSyncQuestion = (
    await vi.importActual<any>("@/components/FirstSyncQuestion")
  ).FirstSyncQuestion;
  h.DeleteAccountModal = (await import("@/components/DeleteAccountModal")).DeleteAccountModal;
  h.HardSyncModal = (await import("@/components/HardSyncModal")).HardSyncModal;
  const { default: RootLayout } = await import("@/app/_layout");
  const { BackgroundDownloadBanner } = await import("@/components/BackgroundDownloadBanner");
  h.row = () => <BackgroundDownloadBanner inRow />;
  render(<RootLayout />);
  const isUp = () => h.app?.db || h.questions.length || h.choice.visible;
  for (let i = 0; i < 100 && !isUp(); i++) await pass(10);
  expect(isUp()).toBeTruthy();
}
const DELETED = expect.stringMatching(/^Your account is deleted/);
/** Delete the account in the app's dialog. */
async function deleteAccount() {
  fireEvent.click(screen.getByRole("button", { name: "Delete Account" }));
  await pass(20_000);
}

describe.each(["web", "native"] as const)("switching accounts on %s", (platform) => {
  beforeEach(async () => {
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"],
    });
    for (const level of ["log", "warn", "error"] as const)
      vi.spyOn(console, level).mockImplementation(() => {});
    vi.resetModules();
    window.history.replaceState({ id: "1" }, "");
    h.storage.clear();
    Object.assign(h, { user: null, isConfirmed: true, answer: true, reply: null });
    Object.assign(h, {
      failSignOut: false,
      signOutHangs: false,
      deleteAccount: null,
      checkAccount: async () => {},
      hardSync: false,
      closed: 0,
      dictDb: null,
      needsLists: false,
      hydrated: [],
      slow: null,
      offline: false,
      refused: false,
      getToken: currentToken,
      tokenStatus: 200,
      token: "token",
      tokensAsked: 0,
    });
    Object.assign(h, {
      app: null,
      choice: { visible: false },
      questions: [],
      alerts: [],
      onUser: new Set(),
      clouds: {},
    });
    Object.assign(h, {
      onLeave: null,
      handOvers: 0,
      failCommit: false,
      failReads: null,
      syncOff: false,
      dbErrors: [],
    });
    random = Math.random;
    await takeNewDevice();
    for (const user of USERS) {
      openCloud(user, createMigratedDb());
      await add(h.clouds[user].db, user);
    }
  });
  async function takeNewDevice() {
    if (platform === "native") {
      const raw = createMigratedDb();
      h.driver = likeOpSqlite(raw);
      h.device = { ...wrapUserDb(h.driver), close: () => raw.close() };
      opened.push(h.device);
    } else h.device = open();
    await h.device.runAsync(`PRAGMA user_version = ${USER_DB_MIGRATIONS.length}`);
  }
  function openCloud(user: string, raw: ReturnType<typeof createMigratedDb>) {
    const db = createTestDb(raw);
    opened.push(db);
    const cloud: any = cloudFor(db);
    const slow = (call: string) => async (arg: any) => {
      await new Promise((resolve) => setTimeout(resolve, 20 + random() * 200));
      reach();
      if (h.refused) throw new Error("SERVER_ERROR: Server returned HTTP status 401");
      return cloud[call](arg);
    };
    const client = Object.fromEntries(Object.keys(cloud).map((call) => [call, slow(call)]));
    h.clouds[user] = { db, raw, client };
  }
  afterEach(async () => {
    cleanup();
    await pass(5_000);
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    opened.splice(0).forEach((db) => db.close());
  });

  it("clears the first account's rows, having said that some were not uploaded", async () => {
    await start(platform);
    setUser("ann");
    await pass(20_000);
    const kept = await rows(h.device);
    expect(kept).toHaveLength(4);
    await edit("ann");
    setUser(null);
    await pass(3_000);
    h.answer = null;
    setUser("ben");
    await pass(3_000);
    expect(h.questions).toEqual([expect.stringContaining("may not have been uploaded")]);
    expect(await foreign(h.clouds.ben.db, "ben")).toEqual([]);

    h.reply!(true);
    await pass(60_000);
    expect(await rows(h.device)).toEqual(await rows(h.clouds.ben.db));
    expect(await foreign(h.device, "ben")).toEqual([]);
    expect(await marks()).toEqual([]);
    expect(await rows(h.clouds.ann.db)).toEqual(kept);
  });

  it("does not warn when everything was uploaded", async () => {
    await start(platform);
    setUser("ann");
    await pass(20_000);
    await edit("ann");
    await pass(60_000);
    setUser("ben");
    await pass(20_000);
    expect(h.questions).toHaveLength(1);
    expect(h.questions[0]).not.toContain("uploaded");
  });

  describe("with a clock that was fast at the last push and is set right", () => {
    const AHEAD = 20 * 60_000;
    const setClock = (ms: number) => vi.setSystemTime(Date.now() + ms);
    beforeEach(async () => {
      h.hardSync = true;
      await start(platform);
      setUser("ann");
      await pass(20_000);
      setClock(AHEAD);
      h.app.sync.markDirty();
      await pass(60_000);
      setClock(-AHEAD);
    });

    it.each([
      ["with a connection", false],
      ["that never had a connection", true],
    ])("sends what was edited offline by an app %s", async (_, isNew) => {
      // The server is asked about it before the sync itself begins.
      await h.device.runAsync(TABLES.books, ["ann-preview", "2026-01-01", "2026-01-01"]);
      await h.device.runAsync("UPDATE books SET saved = 0 WHERE id = 'ann-preview'");
      if (isNew) {
        setUser(null);
        await pass(100);
        h.storage.clear();
      }
      h.offline = true;
      if (isNew) setUser("ann");
      await pass(1_000);
      const name = await edit("ann");
      await pass(60_000);
      setClock(AHEAD);
      h.offline = false;
      await pass(60_000);
      expect(await rows(h.clouds.ann.db)).toEqual(expect.arrayContaining(inAll([name])));
    });

    it("warns before a switch that no sync came before, and only then", async () => {
      await edit("ann");
      setUser("ben");
      await pass(20_000);
      expect(h.questions).toEqual([expect.stringContaining("may not have been uploaded")]);
      expect(await foreign(h.device, "ben")).toEqual([]);
      setUser("ann");
      await pass(20_000);
      expect(h.questions[1]).not.toContain("uploaded");
      expect(await rows(h.device)).toEqual(await rows(h.clouds.ann.db));
    });

    it("does not warn before a switch once a sync got through", async () => {
      const name = await edit("ann");
      await pass(60_000);
      setUser("ben");
      await pass(20_000);
      expect(h.questions).toHaveLength(1);
      expect(h.questions[0]).not.toContain("uploaded");
      expect(await rows(h.clouds.ann.db)).toEqual(expect.arrayContaining(inAll([name])));
    });

    it.each([0, AHEAD])("sends it before a hard sync (%i ms later)", async (later) => {
      h.offline = later > 0;
      const name = await edit("ann");
      if (later) await pass(60_000);
      setClock(later);
      h.offline = false;
      for (let i = 1; i <= 2; i++) {
        fireEvent.click(screen.getByRole("button", { name: "Hard Sync" }));
        await pass(20_000);
        expect(h.closed).toBe(i);
      }
      expect([h.alerts, h.questions]).toEqual([[], []]);
      expect(await rows(h.clouds.ann.db)).toEqual(expect.arrayContaining(inAll([name])));
      expect(await rows(h.device)).toEqual(await rows(h.clouds.ann.db));
    });
  });

  describe("with an edit that no sync was tried for before a slow clock was right again", () => {
    const BEHIND = 20 * 60_000;
    let name: string;
    beforeEach(async () => {
      h.hardSync = true;
      await start(platform);
      setUser("ann");
      await pass(20_000);
      vi.setSystemTime(Date.now() - BEHIND);
      name = await edit("ann");
      vi.setSystemTime(Date.now() + BEHIND);
    });

    it.each([20, 60_000])("sends it before a hard sync (%i ms later)", async (later) => {
      await pass(later);
      fireEvent.click(screen.getByRole("button", { name: "Hard Sync" }));
      await pass(20_000);
      expect([h.alerts, h.questions]).toEqual([[], []]);
      expect(await rows(h.clouds.ann.db)).toEqual(expect.arrayContaining(inAll([name])));
      expect(await rows(h.device)).toEqual(await rows(h.clouds.ann.db));
    });

    it.each([20, 60_000])("warns before a switch, or has sent it (%i ms later)", async (later) => {
      await pass(later);
      setUser("ben");
      await pass(20_000);
      expect(h.questions).toHaveLength(1);
      expect(/may not have been uploaded/.test(h.questions[0])).toBe(later === 20);
      const sent = (await rows(h.clouds.ann.db)).filter((row) => row.endsWith(` ${name}`));
      expect(sent).toEqual(later === 20 ? [] : inAll([name]));
    });
  });

  describe("with an answer by a slow clock in the middle of a session", () => {
    let name: string;
    beforeEach(async () => {
      await start(platform);
      setUser("ann");
      await pass(20_000);
      vi.setSystemTime(Date.now() - 20 * 60_000);
      // As the study screen does it, which leaves the sync for the end of the session.
      name = await edit("ann", () => h.app.sync.noteClock());
      vi.setSystemTime(Date.now() + 20 * 60_000);
    });

    it("warns before a switch if the session never ended", async () => {
      await pass(20);
      setUser("ben");
      await pass(20_000);
      expect(h.questions).toEqual([expect.stringMatching(/may not have been uploaded/)]);
    });

    it("sends it once the session has ended", async () => {
      await edit("ann");
      await pass(60_000);
      expect(await rows(h.clouds.ann.db)).toEqual(expect.arrayContaining(inAll([name])));
    });

    it("does not sync for it", async () => {
      await pass(60_000);
      expect(await rows(h.clouds.ann.db)).not.toEqual(expect.arrayContaining(inAll([name])));
    });
  });

  it("sends an edit from before a slow clock was right again, though another came first", async () => {
    await start(platform);
    setUser("ann");
    await pass(20_000);
    await edit("ann");
    vi.setSystemTime(Date.now() - 20 * 60_000);
    const name = await edit("ann");
    vi.setSystemTime(Date.now() + 20 * 60_000);
    await pass(60_000);
    expect(await rows(h.clouds.ann.db)).toEqual(expect.arrayContaining(inAll([name])));
  });

  it("keeps the changes if the user cancels, and uploads them on return", async () => {
    await start(platform);
    setUser("ann");
    await pass(20_000);
    const name = await edit("ann");
    h.answer = false;
    setUser("ben");
    await pass(20_000);
    expect(h.user).toBeNull();
    setUser("ann");
    await pass(6 * 60_000);
    expect(await rows(h.clouds.ann.db)).toEqual(expect.arrayContaining(inAll([name])));
    expect(await foreign(h.clouds.ben.db, "ben")).toEqual([]);
  });

  it("says so and asks again if the data cannot be cleared", async () => {
    await start(platform);
    setUser("ann");
    await pass(20_000);
    await refuse("DELETE ON srs_cards");
    h.answer = null;
    setUser("ben");
    await pass(3_000);
    h.reply!(true);
    await pass(3_000);
    expect(h.questions).toEqual([
      expect.not.stringContaining("could not be cleared"),
      expect.stringMatching(/could not be cleared: .*(disk full|Write refused)/),
    ]);
    await accept();
    h.reply!(true);
    await pass(60_000);
    expect(await rows(h.device)).toEqual(await rows(h.clouds.ben.db));
    expect(await foreign(h.clouds.ben.db, "ben")).toEqual([]);
  });

  it("says why a first sign-in's choice failed, and lets the user choose again", async () => {
    await start(platform);
    const name = await add(h.device, "ann");
    setUser("ann");
    await pass(3_000);
    expect(h.choice.visible).toBe(true);
    await refuse("INSERT ON sync_meta");
    h.choice.onChoice("merge");
    await pass(3_000);
    expect(h.choice.visible).toBe(true);
    expect(h.choice.error).toMatch(/disk full|Write refused/);
    expect(h.app.db).toBeNull();
    await accept();
    h.choice.onChoice("merge");
    await pass(60_000);
    expect(h.choice.visible).toBe(false);
    expect(await rows(h.clouds.ann.db)).toEqual(expect.arrayContaining(inAll([name])));
  });

  it.each(["merge", "use-cloud"])(
    "keeps the data and asks again if the session ends before %s is chosen",
    async (choice) => {
      await start(platform);
      const name = await add(h.device, "ann");
      setUser("ann");
      await pass(3_000);
      const { onChoice } = h.choice;
      setUser(null);
      await pass(3_000);
      expect(h.choice.visible).toBe(false);
      onChoice(choice);
      await pass(3_000);
      expect(await getDataOwner(h.device)).toBeNull();
      setUser("ann");
      await pass(3_000);
      expect(h.choice.visible).toBe(true);
      expect(h.questions.join()).not.toContain("different account");
      expect(await rows(h.device)).toEqual(inAll([name]));
    },
  );

  /** As builds noted an owner that named no instance: `local` if a session ended at a question. */
  const NOTES = ["local", "ann"].flatMap((value) => [
    {
      value,
      where: "in the database",
      note: async () =>
        void (await h.device.runAsync(
          "INSERT OR REPLACE INTO sync_meta (key, value) VALUES ('data_owner', ?)",
          [value],
        )),
    },
    {
      value,
      where: "by an old build",
      note: async () => void h.storage.set("last_signed_in_user", value),
    },
  ]);

  it.each(NOTES)("takes data noted as $value's $where for local data", async ({ note }) => {
    await note();
    await start(platform);
    const name = await add(h.device, "ben");
    expect(await getDataOwner(h.device)).toBeNull();
    setUser("ben");
    await pass(3_000);
    expect(h.questions).toEqual([]);
    h.choice.onChoice("merge");
    await pass(60_000);
    expect(await getDataOwner(h.device)).toBe("ben");
    expect(h.storage.has("last_signed_in_user")).toBe(false);
    expect(await rows(h.clouds.ben.db)).toEqual(expect.arrayContaining(inAll([name])));
  });

  it("does not take data made signed out for another account's if it opens signed in", async () => {
    h.storage.set("last_signed_in_user", "local");
    const name = await add(h.device, "ann");
    setUser("ann");
    await start(platform);
    expect(h.questions).toEqual([]);
    expect(h.choice.visible).toBe(true);
    expect(await rows(h.device)).toEqual(inAll([name]));
  });

  describe.each(NOTES)("noted as $value's $where", ({ note }) => {
    it.each([
      [
        "marks",
        "INSERT INTO review_marks (id, entry_id, marked_at) VALUES ('ann', 1, datetime('now'))",
      ],
      [
        "notes on primitives",
        "INSERT INTO primitive_note_assoc (literal, word, target) VALUES ('ann', 'x', 'y')",
      ],
      [
        "progress in built-in lists",
        `INSERT INTO srs_cards (id, list_id, entry_id, due, stability, difficulty, elapsed_days,
         scheduled_days, reps, lapses, state, created_at, updated_at)
       VALUES ('ann', 'default-x', 1, '', 0, 0, 0, 0, 1, 0, 2, '2026-01-01', '2026-01-01')`,
      ],
    ])(
      "asks before it gives %s to the next account, if nobody knows whose they are",
      async (_, add) => {
        await note();
        await h.device.runAsync(
          "INSERT INTO lists (id, name, is_default, created_at, updated_at) VALUES ('default-x', 'x', 1, '', '')",
        );
        await h.device.runAsync(add);
        await start(platform);
        setUser("ben");
        await pass(3_000);
        expect(h.choice.visible).toBe(true);
        h.choice.onChoice("use-cloud");
        await pass(20_000);
        expect(await getDataOwner(h.device)).toBe("ben");
        expect(await marks()).toEqual([]);
        expect(await h.device.getAllAsync("SELECT * FROM primitive_note_assoc")).toEqual([]);
        for (const db of [h.device, h.clouds.ben.db])
          expect(await db.getAllAsync("SELECT id FROM srs_cards WHERE id = 'ann'")).toEqual([]);
      },
    );
  });

  const MARK =
    "INSERT INTO review_marks (id, entry_id, marked_at) VALUES ('m', 1, datetime('now'))";
  it.each([
    ["on an empty device, whatever was noted", "local", []],
    ["with marks of their own", null, [MARK]],
    [
      "with cards that nobody has studied",
      "local",
      [
        "INSERT INTO lists (id, name, is_default, created_at, updated_at) VALUES ('default-x', 'x', 1, '', '')",
        `INSERT INTO srs_cards (id, list_id, entry_id, due, stability, difficulty, elapsed_days,
           scheduled_days, reps, lapses, state, created_at, updated_at)
         VALUES ('new', 'default-x', 1, '', 0, 0, 0, 0, 0, 0, 0, '', '1970-01-01T00:00:00.000Z')`,
      ],
    ],
  ])("asks nothing of the first account %s", async (_what, noted, filled) => {
    if (noted) await NOTES[0].note();
    for (const sql of filled) await h.device.runAsync(sql);
    await start(platform);
    setUser("ann");
    await pass(20_000);
    expect(h.choice.visible).toBe(false);
    expect(await getDataOwner(h.device)).toBe("ann");
    expect(await rows(h.device)).toEqual(expect.arrayContaining(await rows(h.clouds.ann.db)));
  });

  it("replaces the local data with the cloud's whole or not at all", async () => {
    await start(platform);
    const name = await add(h.device, "ann");
    setUser("ann");
    await pass(3_000);
    await refuse("DELETE ON books");
    h.choice.onChoice("use-cloud");
    await pass(3_000);
    expect(h.choice.visible).toBe(true);
    expect(await rows(h.device)).toEqual(inAll([name]));
    await accept();
    h.choice.onChoice("use-cloud");
    await pass(60_000);
    expect(h.choice.visible).toBe(false);
    expect(await rows(h.device)).toEqual(await rows(h.clouds.ann.db));
    expect(await marks()).toEqual([]);
    expect(await rows(h.device)).not.toEqual(expect.arrayContaining(inAll([name])));
  });

  it.each([
    ["a hard sync", () => fireEvent.click(screen.getByRole("button", { name: "Hard Sync" }))],
    ["the cloud's data", () => void h.app.sync.syncWithChoice("use-cloud")],
  ])("gets everything back from %s asked for during a sync", async (_, ask) => {
    h.hardSync = true;
    await start(platform);
    setUser("ann");
    await pass(20_000);
    const lost: string[] = [];
    for (let wait = 0; wait <= 1_600; wait += 200) {
      await edit("ann");
      void h.app.sync.triggerSync();
      await pass(wait);
      ask();
      await pass(8_000);
      const [here, there] = [await rows(h.device), await rows(h.clouds.ann.db)];
      if (String(here) !== String(there)) lost.push(`after ${wait} ms`);
    }
    expect(lost).toEqual([]);
    expect(h.alerts).toEqual([]);
  });

  it("clears nothing if a hard sync is cancelled while it waits", async () => {
    h.hardSync = true;
    await start(platform);
    setUser("ann");
    await pass(20_000);
    void h.app.sync.triggerSync();
    await pass(200);
    fireEvent.click(screen.getByRole("button", { name: "Hard Sync" }));
    await pass(1);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    // The sync has most likely read what to send by now, so only this device has it.
    const name = await edit("ann");
    await h.device.runAsync("CREATE TABLE wiped (id)");
    await h.device.runAsync(
      "CREATE TRIGGER wipe AFTER DELETE ON lists BEGIN INSERT INTO wiped VALUES (OLD.id); END",
    );
    await pass(20_000);
    expect(await h.device.getAllAsync("SELECT id FROM wiped")).toEqual([]);
    expect(await rows(h.device)).toEqual(expect.arrayContaining(inAll([name])));
  });

  it("does not warn of changes that the cloud's data has replaced", async () => {
    await start(platform);
    setUser("ann");
    await pass(20_000);
    const replaced = h.app.sync.syncWithChoice("use-cloud");
    await pass(20_000);
    await replaced;
    setUser("ben");
    await pass(20_000);
    expect(h.questions).toEqual([expect.not.stringContaining("uploaded")]);
  });

  it("keeps the error of a statement that outlives its account from the next one", async () => {
    await start(platform);
    setUser("ann");
    await pass(20_000);
    h.slow = "DELETE FROM nowhere";
    const failed = expect(h.app.db.runAsync(h.slow)).rejects.toThrow();
    setUser("ben");
    await pass(20_000);
    await failed;
    expect(h.dbErrors).toEqual([]);
  });

  it.runIf(platform === "native")("lets nobody in if it cannot read whose data it is", async () => {
    await start(platform);
    setUser("ann");
    await pass(20_000);
    const before = await rows(h.device);
    h.failReads = /AS owner/;
    setUser("ben");
    await pass(60_000);
    expect(h.app.db).toBeNull();
    expect(h.app.sync.lastError).toContain("whose data");
    expect(await rows(h.device)).toEqual(before);
    expect(await foreign(h.clouds.ben.db, "ben")).toEqual([]);
  });

  it.each([
    ["Use Cloud Data", "Merge"],
    ["Merge", "Use Cloud Data"],
    ["Merge", "Sign Out, Change Nothing"],
    ["Delete and Use Cloud Data", "Sign Out, Change Nothing"],
  ])("acts once on a first sign-in's choice tapped twice (%s, %s)", async (first, second) => {
    await start(platform);
    const name = await add(h.device, "ann");
    setUser("ann");
    await pass(3_000);
    const isToBeDeleted = first.startsWith("Delete");
    if (isToBeDeleted) fireEvent.click(screen.getByRole("button", { name: "Use Cloud Data" }));
    await pass(1_000);
    const buttons = [first, second].map((name) => screen.getByRole("button", { name }));
    // In one go, so that the second tap comes before the dialog has gone.
    act(() => buttons.forEach((button) => button.click()));
    await pass(1);
    expect(h.choice.visible).toBe(false);
    await pass(60_000);
    expect(await rows(h.device)).toEqual(await rows(h.clouds.ann.db));
    const isKept = (await rows(h.device)).includes(`lists ${name}`);
    expect(isKept).toBe(!isToBeDeleted);
    expect(h.alerts).toEqual([]);
  });

  it("asks again if the wipe cannot be committed", async () => {
    await start(platform);
    setUser("ann");
    await pass(20_000);
    await edit("ann");
    const before = await rows(h.device);
    h.answer = null;
    setUser("ben");
    await pass(3_000);
    h.failCommit = true;
    h.reply!(true);
    await pass(60_000);
    expect(h.questions).toEqual([
      expect.not.stringContaining("could not be cleared"),
      expect.stringContaining("could not be cleared"),
    ]);
    expect(h.app.db).toBeNull();
    expect(await rows(h.device)).toEqual(before);
    expect(await getDataOwner(h.device)).toBe("ann");
    expect(await foreign(h.clouds.ben.db, "ben")).toEqual([]);
    h.failCommit = false;
    h.reply!(true);
    await pass(60_000);
    expect(await rows(h.device)).toEqual(await rows(h.clouds.ben.db));
  });

  it("does not delete the account if the wipe cannot be committed", async () => {
    h.deleteAccount = async () => setUser(null);
    await start(platform);
    setUser("ann");
    await pass(20_000);
    h.failCommit = true;
    await deleteAccount();
    expect(h.user).toBe("ann");
    expect(h.alerts).toHaveLength(1);
    expect(await getDataOwner(h.device)).toBe("ann");
  });

  it("does not delete the account if the device cannot be cleared", async () => {
    h.deleteAccount = async () => setUser(null);
    await start(platform);
    setUser("ann");
    await pass(20_000);
    await refuse("DELETE ON books");
    await deleteAccount();
    expect(h.user).toBe("ann");
    expect(h.alerts).toEqual([expect.stringMatching(/disk full|Write refused/)]);
    expect(await getDataOwner(h.device)).toBe("ann");
    await accept();
    fireEvent.click(screen.getByRole("button", { name: "Delete Account" }));
    await pass(20_000);
    expect(h.user).toBeNull();
    expect(await rows(h.device)).toEqual([]);
  });

  it("does not sync data the database says is another account's", async () => {
    await start(platform);
    setUser("ann");
    await pass(20_000);
    await setDataOwner(h.device, "ben");
    const before = await rows(h.clouds.ann.db);
    await edit("ann");
    await pass(60_000);
    expect(h.app.sync.lastError).toContain("another account");
    expect(await rows(h.clouds.ann.db)).toEqual(before);
  });

  it("asks at once, and shows the next account nothing before it answers", async () => {
    await start(platform);
    setUser("ann");
    await pass(20_000);
    await edit("ann");
    h.clouds.ann.client.batch = h.clouds.ann.client.execute = () => new Promise(() => {});
    void h.app.sync.triggerSync();
    await pass(1_000);
    h.answer = null;
    setUser("ben");
    for (let i = 0; i < 40; i++) {
      await pass(25);
      expect(h.app.db).toBeNull();
    }
    expect(h.questions).toHaveLength(1);
    h.reply!(true);
    await pass(60_000);
    expect(h.app.db).toBeTruthy();
    expect(await rows(h.device)).toEqual(await rows(h.clouds.ben.db));
  });

  it("stops an import of the last account that is still to begin", async () => {
    await start(platform);
    setUser("ann");
    await pass(20_000);
    const { db, sync } = h.app;
    const restore = (async () => {
      await sync.triggerSync();
      await sync.withoutSync(async () => {
        for (let i = 0; i < 200; i++) await add(db, "ann");
      });
    })().catch((err) => err);
    await pass(5);
    setUser("ben");
    await pass(6 * 60_000);
    expect(String(await restore)).toContain("Null connection");
    expect(await foreign(h.clouds.ben.db, "ben")).toEqual([]);
    expect(await rows(h.device)).toEqual(await rows(h.clouds.ben.db));
  });

  it("clears a row that the last account was still writing", async () => {
    await start(platform);
    setUser("ann");
    await pass(20_000);
    h.slow = TABLES.lists;
    const late = add(h.app.db, "ann").catch(() => {});
    await pass(5);
    setUser("ben");
    await pass(60_000);
    await late;
    expect(await rows(h.device)).toEqual(await rows(h.clouds.ben.db));
  });

  it.runIf(platform === "web")("keeps what a screen saves as its account leaves", async () => {
    await start(platform);
    setUser("ann");
    await pass(20_000);
    const { db } = h.app;
    const before = await rows(h.device);
    h.onLeave = (leaving) => {
      h.onLeave = null;
      void leaving.runAsync(TABLES.lists, ["ann-last", "", ""]);
    };
    setUser(null);
    await pass(1_000);
    expect(await rows(h.device)).toEqual([...before, "lists ann-last"].sort());
    await expect(db.runAsync("DELETE FROM lists")).rejects.toThrow("Null connection");
  });

  it("keeps everything if the user cancels after a wipe that failed", async () => {
    await start(platform);
    setUser("ann");
    await pass(20_000);
    const name = await edit("ann");
    const before = await rows(h.device);
    setUser(null);
    await pass(1_000);
    h.answer = null;
    setUser("ben");
    await pass(3_000);
    await refuse("DELETE ON srs_cards");
    h.reply!(true);
    await pass(3_000);
    await accept();
    h.reply!(false);
    await pass(3_000);
    expect(await rows(h.device)).toEqual(before);
    setUser("ann");
    await pass(6 * 60_000);
    expect(await rows(h.clouds.ann.db)).toEqual(expect.arrayContaining(inAll([name])));
  });

  it("keeps an edit made while a sync writes what it pulled", async () => {
    await start(platform);
    setUser("ann");
    await pass(20_000);
    const { db } = h.app;
    const pull = (async () => {
      await writeForSure(db, async (tx) => {
        for (let i = 0; i < 1_000; i++) await tx.runAsync("UPDATE lists SET name = name");
      });
      await writeForSure(db, (tx) => tx.runAsync("DELETE FROM lists"));
    })();
    const cut = expect(pull).rejects.toThrow("Null connection");
    await pass(50);
    const name = `ann-${clock++}`;
    const now = new Date().toISOString();
    let saved = false;
    const saving = db.runAsync(TABLES.lists, [name, now, now]).then(() => (saved = true));
    await pass(50);
    expect(saved).toBe(false);
    h.answer = null;
    setUser("ben");
    await pass(20_000);
    await cut;
    await saving;
    expect(h.questions).toEqual([expect.stringContaining("may not have been uploaded")]);
    h.reply!(false);
    await pass(1_000);
    setUser("ann");
    await pass(6 * 60_000);
    expect(await rows(h.clouds.ann.db)).toContain(`lists ${name}`);
    expect(h.alerts).toEqual([]);
  });

  it("keeps an edit though the sync it waits for fails as the account leaves", async () => {
    await start(platform);
    setUser("ann");
    await pass(20_000);
    const { db } = h.app;
    const pull = writeForSure(db, async (tx) => {
      for (let i = 0; i < 300; i++) await tx.runAsync("UPDATE lists SET name = name");
      await tx.runAsync("INSERT INTO nowhere VALUES (1)");
    });
    const failed = expect(pull).rejects.toThrow();
    await pass(50);
    const saving = db.runAsync("INSERT INTO app_flags (key, value) VALUES ('edit', '')");
    setUser(null);
    await pass(5_000);
    await failed;
    await saving;
    expect(await h.device.getAllAsync("SELECT key FROM app_flags WHERE key = 'edit'")).toEqual([
      { key: "edit" },
    ]);
  });

  it("asks for no token once its account has left, though a sync still waits to begin", async () => {
    await start(platform);
    setUser("ann");
    await pass(20_000);
    setUser(null);
    await pass(100);
    h.storage.clear();
    h.offline = true;
    setUser("ann");
    await pass(3_000);
    h.offline = false;
    const working = writeForSure(h.app.db, async (tx) => {
      for (let i = 0; i < 300; i++) await tx.runAsync("UPDATE lists SET name = name");
    });
    void h.app.sync.triggerSync(true);
    await pass(10);
    h.answer = null;
    setUser("ben");
    await pass(20_000);
    await working;
    expect([...h.storage.keys()].filter((key) => key.includes("ann"))).toEqual([]);
  });

  it("says why the next account waits for a large import of the last one", async () => {
    await start(platform);
    setUser("ann");
    await pass(20_000);
    const { db, sync } = h.app;
    const entries = Array.from({ length: 2_000 }, (_, i) => ({ entryId: i + 1, addedAt: "" }));
    const list = { name: "Big", flashcardMode: "srs", frontFaces: [], backFaces: [] };
    const file = { format: "jiten-list-v2", exportedAt: "", list, entries } as never;
    const importing = sync.withoutSync(() => importListToDb(db, file, false));
    const notice = () => screen.queryByText(/work of the last account/);
    await pass(100);
    setUser(null);
    await pass(300);
    expect(notice()).toBeNull();
    await pass(500);
    expect(notice()).not.toBeNull();
    expect(h.app.db).toBeNull();
    await pass(5_000);
    expect(notice()).toBeNull();
    expect(h.app.db).toBeTruthy();
    // It is stored, though its account can no longer read it.
    const [{ n }] = await h.device.getAllAsync(
      "SELECT COUNT(*) AS n FROM list_entries WHERE list_id = ?",
      [await importing],
    );
    expect(n).toBe(2_000);
    const refused = expect(db.getAllAsync("SELECT 1")).rejects.toThrow("Null connection");
    await pass(10);
    await refused;
  });

  it("ends a restore, and saves what waited for it, before the account's handle ends", async () => {
    await start(platform);
    setUser("ann");
    await pass(20_000);
    const { db, sync } = h.app;
    const save = "INSERT INTO app_flags (key, value) VALUES (?, 'ann')";
    const literals = Array.from({ length: 1_000 }, (_, i) => ({ literal: `k${i}`, mnemonic: "m" }));
    const file = JSON.stringify({ version: 1, tables: { user_kanji_notes: literals } });
    const restoring = sync.withoutSync(() => importBackup(db, file));
    await pass(50);
    const waiting = db.runAsync(save, ["waiting"]);
    h.onLeave = (last) => void last.runAsync(save, ["leaving"]).catch(() => {});
    h.answer = null;
    setUser("ben");
    await pass(20_000);
    expect(await restoring).toMatchObject({ totalRows: 1_000, refusedRows: 0 });
    await waiting;
    expect(
      await h.device.getAllAsync("SELECT key FROM app_flags WHERE value = 'ann' ORDER BY key"),
    ).toEqual([{ key: "leaving" }, { key: "waiting" }]);
    expect(h.alerts).toEqual([]);
  });

  it("lets a first account in once the device has room to record it", async () => {
    await refuse("INSERT ON sync_meta");
    h.user = "ann";
    await start(platform).catch(() => {});
    expect(await announced(100)).toBe(1);
    expect(h.app.db).toBeNull();
    expect(h.app.sync.lastError).toMatch(/disk full|Write refused/);
    await accept();
    // Offline, so that no sync clears the error.
    h.offline = true;
    await pass(60_000);
    expect(await getDataOwner(h.device)).toBe("ann");
    expect(h.app.db).toBeTruthy();
    expect(h.app.sync.lastError).toBeNull();
    h.offline = false;
    setUser(null);
    await pass(3_000);
    setUser("ann");
    await pass(60_000);
    expect(await rows(h.device)).toEqual(await rows(h.clouds.ann.db));
  });

  it("begins no transaction once its account is leaving", async () => {
    await start(platform);
    setUser("ann");
    await pass(20_000);
    const { db } = h.app;
    const work = (async () => {
      await db.runAsync("UPDATE lists SET name = name");
      await db.runAsync("BEGIN");
    })();
    const cut = expect(work).rejects.toThrow("Null connection");
    setUser(null);
    await pass(5_000);
    await cut;
    expect(h.alerts).toEqual([]);
  });

  it("undoes a transaction the last account had open", async () => {
    await start(platform);
    setUser("ann");
    await pass(20_000);
    const before = await rows(h.device);
    const open = h.app.db.runAsync("BEGIN").then(() => add(h.app.db, "ann"));
    await pass(20);
    await open;
    Object.assign(h, { answer: null });
    setUser("ben");
    await pass(6_000);
    expect(await rows(h.device)).toEqual(before);
    h.reply!(true);
    await pass(60_000);
    expect(h.app.sync.lastError).toBeNull();
    expect(await rows(h.device)).toEqual(await rows(h.clouds.ben.db));
  });

  describe.runIf(platform === "web")("with a second window", () => {
    it("asks nothing when the same account's databases come back", async () => {
      await start(platform);
      setUser("ann");
      await pass(20_000);
      const name = await edit("ann");
      useElsewhere();
      await pass(10_000);
      expect(h.app.db).toBeNull();
      h.lock.takeDatabase();
      await pass(60_000);
      expect(h.app.db).toBeTruthy();
      expect(h.questions).toEqual([]);
      expect(await rows(h.device)).toEqual(expect.arrayContaining(inAll([name])));
      expect(await rows(h.clouds.ann.db)).toEqual(await rows(h.device));
    });

    it("says nothing if the other one takes them while a cleared device downloads", async () => {
      await start(platform);
      setUser("ann");
      await pass(20_000);
      const before = h.hydrated.length;
      void runSyncChoice(() => h.app.sync.syncWithChoice("use-cloud"));
      while (h.hydrated.length === before) await pass(1);
      useElsewhere();
      await pass(20_000);
      expect(h.alerts).toEqual([]);
      h.lock.takeDatabase();
      await pass(60_000);
      expect(await rows(h.device)).toEqual(await rows(h.clouds.ann.db));
    });

    it("asks on coming back if the account changed meanwhile", async () => {
      await start(platform);
      setUser("ann");
      await pass(20_000);
      const { db } = h.app;
      await edit("ann");
      const before = await rows(h.device);
      useElsewhere();
      await pass(10_000);
      setUser("ben");
      await pass(10_000);
      expect(h.questions).toEqual([]);

      h.answer = null;
      h.lock.takeDatabase();
      await pass(3_000);
      expect(h.questions).toEqual([expect.stringContaining("may not have been uploaded")]);
      expect(h.app.db).toBeNull();
      expect(await rows(h.device)).toEqual(before);
      h.reply!(true);
      await pass(60_000);
      await expect(add(db, "ann")).rejects.toThrow("another window");
      expect(await foreign(h.device, "ben")).toEqual([]);
      expect(await rows(h.device)).toEqual(await rows(h.clouds.ben.db));
    });

    it("finishes the last account's work before the next one opens them", async () => {
      await start(platform);
      setUser("ann");
      await pass(20_000);
      const { db } = h.app;
      const work = (async () => {
        await db.runAsync("BEGIN");
        await new Promise((resolve) => setTimeout(resolve, 2_000));
        await add(db, "ann");
        await db.runAsync("COMMIT");
      })();
      await pass(20);
      useElsewhere();
      await pass(20);
      h.answer = null;
      setUser("ben");
      h.lock.takeDatabase();
      await pass(10_000);
      await work;
      h.reply!(true);
      await pass(60_000);
      expect(await foreign(h.device, "ben")).toEqual([]);
      expect(await foreign(h.clouds.ben.db, "ben")).toEqual([]);
      expect(h.alerts).toEqual([]);
    });

    it("hands over at once though the last account left a transaction open", async () => {
      await start(platform);
      setUser("ann");
      await pass(20_000);
      const begun = h.app.db.runAsync("BEGIN");
      await pass(20);
      await begun;
      setUser(null);
      await pass(5_000);
      useElsewhere();
      await pass(500);
      expect(h.handOvers).toBe(1);
      expect(h.lock.wasEditRefused()).toBe(false);
    });
  });

  it("leaves nothing of a deleted account to the next one", async () => {
    h.deleteAccount = async () => setUser(null);
    await start(platform);
    setUser("ann");
    await pass(20_000);
    await edit("ann");
    await deleteAccount();
    expect(h.user).toBeNull();
    expect(await rows(h.device)).toEqual([]);
    expect(await marks()).toEqual([]);
    setUser("ben");
    await pass(60_000);
    expect(h.questions).toEqual([]);
    expect(await foreign(h.clouds.ben.db, "ben")).toEqual([]);
    expect(await rows(h.device)).toEqual(await rows(h.clouds.ben.db));
  });

  describe("deleting the account", () => {
    const seen = () => h.alerts.join();
    /** What the cloud holds of the account, in whichever table. */
    const inCloud = async () => {
      const { db } = h.clouds.ann;
      const found: string[] = [];
      for (const { name } of await db.getAllAsync(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name <> 'sync_meta'",
      ))
        if ((await db.getAllAsync(`SELECT 1 FROM ${name} LIMIT 1`)).length > 0) found.push(name);
      return found.sort();
    };
    async function signIn() {
      h.deleteAccount ??= async () => setUser(null);
      await start(platform);
      setUser("ann");
      await pass(20_000);
      await edit("ann");
      await pass(60_000);
    }

    it("leaves none of its rows in the cloud", async () => {
      await signIn();
      expect(await inCloud()).toEqual(expect.arrayContaining(Object.keys(TABLES)));
      await deleteAccount();
      expect(h.user).toBeNull();
      expect(h.alerts).toEqual([DELETED]);
      expect(await inCloud()).toEqual([]);
      expect([...h.storage.keys()]).toEqual([]);
    });

    it.each([
      ["the device is offline", { offline: true }, "no connection"],
      ["the cloud refuses", { refused: true }, "401"],
    ])("keeps the account and the device's data if %s", async (_, trouble, reason) => {
      await signIn();
      const before = [await rows(h.device), await marks(), await rows(h.clouds.ann.db)];
      Object.assign(h, trouble);
      await deleteAccount();
      expect(h.user).toBe("ann");
      expect(h.alerts).toHaveLength(1);
      expect(seen()).toContain("Your account was not deleted");
      expect(seen()).toContain(reason);
      expect([await rows(h.device), await marks(), await rows(h.clouds.ann.db)]).toEqual(before);
      expect(await getDataOwner(h.device)).toBe("ann");
      expect([...h.storage.keys()]).toEqual(["turso_token_ann"]);

      Object.assign(h, { offline: false, refused: false });
      fireEvent.click(screen.getByRole("button", { name: "Delete Account" }));
      await pass(20_000);
      expect(h.user).toBeNull();
      expect(await inCloud()).toEqual([]);
    });

    const renewal = "fetch failed: Error: Syncing is not available at the moment.";
    const blocked = () =>
      Object.assign(new Error("Operation was blocked"), { name: "LibsqlError", code: "BLOCKED" });
    it.each([
      ["the server gives no access", null, null],
      // As the client wraps what came instead of a new token.
      ["it gives none in place of one that has run out", "execute", () => new Error(renewal)],
      ["the host refuses reads", "execute", blocked],
      ["the host refuses writes", "migrate", blocked],
    ] as const)("needs no cloud if %s", async (_, method, refusal) => {
      h.deleteAccount = async () => {
        throw new Error("try later");
      };
      await signIn();
      const { client, db } = h.clouds.ann;
      if (!method) setUser(null);
      await pass(20_000);
      const refuse = () => {
        if (method) return vi.spyOn(client, method).mockRejectedValue(refusal());
        h.storage.delete("turso_token_ann");
        h.tokenStatus = 503;
        return { mockRestore: () => void (h.tokenStatus = 200) };
      };
      const access = refuse();
      if (!method) setUser("ann");
      await pass(20_000);
      const before = [await rows(h.device), await rows(db)];
      h.alerts.length = 0;
      await deleteAccount();
      expect(h.alerts).toEqual([
        expect.stringMatching(/not deleted: try later\s+Your data may no longer be in the cloud/),
      ]);
      expect([await rows(h.device), await rows(db)]).toEqual(before);

      // Clerk refused, so the account goes on as before once there is access.
      access.mockRestore();
      await h.device.runAsync(
        "INSERT INTO practice_sessions (id, session_id, practice_mode, started_at, duration_ms, total_items, correct_count) VALUES ('s', 's', 'x', ?, 0, 1, 1)",
        [new Date().toISOString()],
      );
      act(() => h.app.sync.markDirty());
      await pass(3 * 60_000);
      expect(h.app.sync.lastError).toBeNull();
      expect(await rows(db)).toEqual(before[0]);
      expect(await inCloud()).toContain("practice_sessions");

      h.alerts.length = 0;
      h.deleteAccount = async () => setUser(null);
      if (!method) setUser(null);
      await pass(20_000);
      refuse();
      if (!method) setUser("ann");
      await pass(20_000);
      await deleteAccount();
      expect(h.user).toBeNull();
      expect(h.alerts).toEqual([
        expect.stringMatching(/^Your account is deleted.* server now deletes .* cloud by itself/),
      ]);
      expect(await rows(h.device)).not.toEqual(before[0]);
      expect([...h.storage.keys()]).toEqual([]);
    });

    it("sends all again at once if the account stays, also after hours without the cloud", async () => {
      await signIn();
      const { client, db } = h.clouds.ann;
      const before = await rows(h.device);
      const blocked = Object.assign(new Error("blocked"), { code: "BLOCKED" });
      const refused = vi.spyOn(client, "execute").mockRejectedValue(blocked);
      // The next try is hours away by then.
      await pass(5 * 60 * 60_000);
      refused.mockRestore();
      let left: string[] | undefined;
      h.deleteAccount = async () => {
        left = await inCloud();
        throw new Error("try later");
      };
      await deleteAccount();
      expect(left).toEqual([]);
      await pass(60_000);
      expect(await rows(db)).toEqual(before);
    });

    it.each([
      ["with the data here", false],
      ["also if the data here cannot be cleared", true],
    ])("forgets that the account had allowed AI, %s", async (_, failCommit) => {
      h.deleteAccount = async () => {
        h.failCommit = failCommit;
        setUser(null);
      };
      await signIn();
      const { aiAllowedUserIdsAtom } = await import("@/stores/settings");
      const settings = getDefaultStore();
      await settings.set(aiAllowedUserIdsAtom, ["ann", "zoe"]);
      await pass(10);
      await deleteAccount();
      expect(h.user).toBeNull();
      expect(h.alerts).toEqual(
        failCommit
          ? [expect.stringContaining("the data on this device could not be cleared")]
          : [DELETED],
      );
      expect(settings.get(aiAllowedUserIdsAtom)).toEqual(["zoe"]);
    });

    it.runIf(platform === "native")("deletes what a reset had put aside", async () => {
      const { files } = await import("../__mocks__/expo-file-system");
      files.set("file:///Library/user-aside.db", "lists of ann");
      await signIn();
      await pass(10);
      expect(files.size).toBe(1);
      await deleteAccount();
      expect([h.alerts, files.size]).toEqual([[DELETED], 0]);
    });

    it("keeps the account if some of its rows are still in the cloud", async () => {
      await signIn();
      const { db } = h.clouds.ann;
      await db.runAsync(
        "CREATE TRIGGER keep BEFORE DELETE ON books BEGIN SELECT RAISE(IGNORE); END",
      );
      const before = await rows(h.device);
      await deleteAccount();
      expect(h.user).toBe("ann");
      expect(seen()).toMatch(/Your account was not deleted.*still in the cloud/);
      expect(await rows(h.device)).toEqual(before);
      // As when only the answer was lost, what went comes back with the next sync.
      await db.runAsync("DROP TRIGGER keep");
      await pass(6 * 60_000);
      expect(await rows(db)).toEqual(before);
    });

    it("says so if the account is deleted and this device cannot be cleared", async () => {
      h.deleteAccount = async () => {
        h.failCommit = true;
        setUser(null);
      };
      await signIn();
      await deleteAccount();
      expect(h.user).toBeNull();
      expect(await inCloud()).toEqual([]);
      expect(h.alerts).toEqual([
        expect.stringMatching(/account and its cloud data were deleted, but .* this device/),
      ]);
      // The next account is asked before any of it goes, and gets none of it.
      expect(await getDataOwner(h.device)).toBe("ann");
      expect([...h.storage.keys()]).toEqual([]);
    });

    it("says what is left if only the account itself cannot be deleted", async () => {
      let left: string[] | undefined;
      h.deleteAccount = async () => {
        left = await inCloud();
        throw new Error("try later");
      };
      await signIn();
      // Ended just before the last sync, so that the cloud is known to have it.
      await h.device.runAsync(
        "INSERT INTO practice_sessions (id, session_id, practice_mode, started_at, duration_ms, total_items, correct_count) VALUES ('s', 's', 'x', ?, 0, 1, 1)",
        [new Date().toISOString()],
      );
      h.app.sync.markDirty();
      await pass(60_000);
      const before = [await rows(h.device), await marks()];
      await deleteAccount();
      expect(h.alerts).toHaveLength(1);
      expect(seen()).toContain("Your account was not deleted: try later");
      expect(seen()).toContain("may no longer be in the cloud");
      expect(left).toEqual([]);
      expect([await rows(h.device), await marks()]).toEqual(before);
      expect(await getDataOwner(h.device)).toBe("ann");

      // The account goes on as before if it is not tried again, and need not wait for that.
      await pass(60_000);
      expect(h.app.sync.lastError).toBeNull();
      expect(await rows(h.clouds.ann.db)).toEqual(before[0]);
      expect(await inCloud()).toContain("practice_sessions");
      const texts = "SELECT id, raw_content FROM books WHERE is_default = 0 ORDER BY id";
      expect(await h.clouds.ann.db.getAllAsync(texts)).toEqual(await h.device.getAllAsync(texts));

      h.deleteAccount = async () => setUser(null);
      act(() => h.app.sync.markDirty());
      await pass(40_000);
      fireEvent.click(screen.getByRole("button", { name: "Delete Account" }));
      await pass(20_000);
      expect(h.user).toBeNull();
      expect(await inCloud()).toEqual([]);
      expect(await rows(h.device)).toEqual([]);
    });

    const unclear = async (message: string) => {
      // The app's own, as each test loads the modules anew.
      const { UnclearAccountError } = await import("@/lib/delete-account");
      throw new UnclearAccountError(message);
    };
    /** The account is gone or not, and the app has heard of neither. */
    async function loseTheAnswer({ isGone }: { isGone: boolean }) {
      h.deleteAccount = async () => {
        if (isGone) {
          // Clerk's own copy of the session token stays good for a minute.
          h.getToken = async (options?: { skipCache?: boolean }) => {
            if (options?.skipCache) throw new Error("no such session");
            return sessionTokenOf("ann");
          };
        }
        return unclear("may or may not have been deleted");
      };
      await signIn();
      const before = [await rows(h.device), await marks()];
      await deleteAccount();
      expect(h.alerts).toEqual(["may or may not have been deleted"]);
      expect([await rows(h.device), await marks()]).toEqual(before);
      expect([...h.storage.keys()]).toEqual([]);
      expect(await inCloud()).toEqual([]);
      return before[0];
    }

    it("sends nothing for an account that may be gone, and is", async () => {
      const before = await loseTheAnswer({ isGone: true });
      h.app.sync.markDirty();
      await pass(30 * 60_000);
      expect(await inCloud()).toEqual([]);
      expect([...h.storage.keys()]).toEqual([]);
      // Clerk finds out in the end, or at the next start.
      setUser(null);
      await pass(5_000);
      expect(await rows(h.device)).toEqual(before);
      expect(await getDataOwner(h.device)).toBe("ann");
    });

    it("goes on with an account that may be gone, and is not", async () => {
      const before = await loseTheAnswer({ isGone: false });
      await pass(4 * 60_000);
      expect(await inCloud()).toEqual([]);
      await pass(3 * 60_000);
      expect(await rows(h.clouds.ann.db)).toEqual(before);
      expect(h.app.sync.lastError).toBeNull();

      h.deleteAccount = async () => setUser(null);
      act(() => h.app.sync.markDirty());
      await pass(40_000);
      fireEvent.click(screen.getByRole("button", { name: "Delete Account" }));
      await pass(20_000);
      expect(h.user).toBeNull();
      expect(await inCloud()).toEqual([]);
      expect(await rows(h.device)).toEqual([]);
    });

    it("does not say that the account is still there if it went at the last try", async () => {
      await loseTheAnswer({ isGone: true });
      h.alerts = [];
      h.checkAccount = () => unclear("it is gone if you deleted it before");
      fireEvent.click(screen.getByRole("button", { name: "Delete Account" }));
      await pass(20_000);
      expect(h.alerts).toEqual(["it is gone if you deleted it before"]);
    });

    it("deletes it after the new sign-in or the password that Clerk wants, and loses nothing until then", async () => {
      let signedInAt = Date.now();
      const minutes = () => Math.floor((Date.now() - signedInAt) / 60_000);
      const { accountDeletion } = await import("@/lib/delete-account");
      const verify = (status: string, factors: { strategy: string }[] = []) =>
        Promise.resolve({ status, supportedFirstFactors: factors });
      const factors: { strategy: string }[] = [];
      const clerk = {
        get user() {
          if (!h.user) return null;
          return {
            id: "ann",
            deleteSelfEnabled: true,
            delete: async () => {
              if (minutes() >= 10) throw Object.assign(new Error("refused"), { status: 403 });
              setUser(null);
            },
          };
        },
        setActive: async () => {},
        session: {
          getToken: async () => sessionTokenOf("ann", { fva: [minutes(), -1] }),
          startVerification: () => verify("needs_first_factor", factors),
          prepareFirstFactorVerification: () => verify("needs_first_factor"),
          attemptFirstFactorVerification: () => {
            signedInAt = Date.now();
            return verify("complete");
          },
        },
      };
      h.checkAccount = (hasProved) => accountDeletion(clerk, "ann").check(hasProved);
      h.askOwner = () => accountDeletion(clerk, "ann").askOwner();
      h.deleteAccount = () => accountDeletion(clerk, "ann").run();
      await signIn();
      await pass(12 * 60_000);
      const removal = vi.spyOn(h.clouds.ann.client, "migrate");
      const before = await rows(h.device);
      await deleteAccount();
      expect(h.alerts).toEqual([
        expect.stringMatching(/^Your account was not deleted.*sign out, sign in again/),
      ]);
      expect(removal).not.toHaveBeenCalled();
      expect(await rows(h.clouds.ann.db)).toEqual(before);

      // As the message says, with something changed in between.
      const { questions } = h;
      questions.length = 0;
      await act(async () => h.app.sync.markDirty());
      setUser(null);
      await pass(5_000);
      const added = await edit("ann");
      signedInAt = Date.now();
      setUser("ann");
      await pass(2_000);
      expect(h.choice.visible).toBe(false);
      expect(questions).toEqual([]);
      expect(await rows(h.device)).toEqual([...before, ...inAll([added])].sort());
      h.alerts = [];

      // Too old again, and now there is a password, which spares the new sign-in.
      await pass(12 * 60_000);
      removal.mockClear();
      factors.push({ strategy: "password" });
      await deleteAccount();
      expect(h.alerts).toEqual([]);
      expect(removal).not.toHaveBeenCalled();
      expect(h.user).not.toBeNull();
      fireEvent.change(screen.getByLabelText("Password"), { target: { value: "secret" } });
      await deleteAccount();
      expect(h.alerts).toEqual([DELETED]);
      expect(h.user).toBeNull();
      expect(await inCloud()).toEqual([]);
      expect(await rows(h.device)).toEqual([]);
    });

    it("touches nothing if the account cannot be deleted now", async () => {
      await signIn();
      const cloud = vi.spyOn(h.clouds.ann.client, "migrate");
      const before = [await rows(h.device), await marks(), await rows(h.clouds.ann.db)];
      const notes = await h.device.getAllAsync("SELECT * FROM sync_meta ORDER BY key");
      h.checkAccount = async () => {
        throw new Error("no sign-in service");
      };
      await deleteAccount();
      expect(h.alerts).toEqual(["Your account was not deleted. no sign-in service"]);
      expect(cloud).not.toHaveBeenCalled();
      expect([await rows(h.device), await marks(), await rows(h.clouds.ann.db)]).toEqual(before);
      expect(await h.device.getAllAsync("SELECT * FROM sync_meta ORDER BY key")).toEqual(notes);
      expect([...h.storage.keys()]).toEqual(["turso_token_ann"]);
    });

    it("does not delete the account without its data in the cloud if sync is off", async () => {
      await signIn();
      h.syncOff = true;
      setUser(null);
      await pass(3_000);
      setUser("ann");
      await pass(3_000);
      await deleteAccount();
      expect(h.user).toBe("ann");
      expect(seen()).toMatch(/Your account was not deleted.*sync/);
      expect(await inCloud()).not.toEqual([]);
    });

    it("does not send the data again while the emptying may still arrive", async () => {
      await signIn();
      const { db, client } = h.clouds.ann;
      const { migrate } = client;
      let arrive!: () => Promise<unknown>;
      client.migrate = async (statements: unknown) => {
        arrive = () => migrate(statements);
        throw new TypeError("Network request failed");
      };
      const before = await rows(h.device);
      await deleteAccount();
      expect(seen()).toContain("Your account was not deleted");
      client.migrate = migrate;
      h.app.sync.markDirty();
      await pass(40_000);
      const arrival = arrive();
      await pass(1_000);
      await arrival;
      expect(await rows(db)).toEqual([]);
      await pass(6 * 60_000);
      expect(await rows(db)).toEqual(before);
      expect(h.app.sync.lastError).toBeNull();
    });

    it("does not get to the cloud during the pause, for later", async () => {
      await signIn();
      h.deleteAccount = () => unclear("may or may not have been deleted");
      h.app.sync.markDirty();
      await pass(35_000);
      fireEvent.click(screen.getByRole("button", { name: "Delete Account" }));
      await pass(5_000);
      expect(h.alerts).toHaveLength(1);
      // Everything starts anew, so soon after a sync that none is due.
      setUser(null);
      await pass(2_000);
      setUser("ann");
      await pass(15_000);
      expect([...h.storage.keys()]).toEqual([]);
      // Only then does the account go.
      h.getToken = async () => {
        throw new Error("no such session");
      };
      await pass(20 * 60_000);
      expect(await inCloud()).toEqual([]);
    });

    it("does not keep a connection to the cloud that was asked for before", async () => {
      await signIn();
      setUser(null);
      await pass(3_000);
      const requests: ((token: string) => void)[] = [];
      h.getToken = () => new Promise((resolve) => requests.push(resolve));
      h.storage.clear();
      setUser("ann");
      while (!requests[0]) await pass(1);
      await pass(1_000);
      h.getToken = currentToken;
      h.deleteAccount = () => unclear("may or may not have been deleted");
      fireEvent.click(screen.getByRole("button", { name: "Delete Account" }));
      await pass(5_000);
      expect(h.alerts).toHaveLength(1);
      requests.forEach((answer) => answer(sessionTokenOf("ann")));
      await pass(1_000);
      h.getToken = async () => {
        throw new Error("no such session");
      };
      await pass(20 * 60_000);
      expect(await inCloud()).toEqual([]);
    });

    it("does not sync with it either if the emptying may still arrive", async () => {
      await signIn();
      setUser(null);
      await pass(3_000);
      const requests: ((token: string) => void)[] = [];
      h.getToken = () => new Promise((resolve) => requests.push(resolve));
      h.storage.clear();
      setUser("ann");
      while (!requests[0]) await pass(1);
      await pass(1_000);
      h.getToken = currentToken;
      const { db, client } = h.clouds.ann;
      const before = await rows(h.device);
      const { migrate } = client;
      let arrive!: () => Promise<unknown>;
      client.migrate = async (statements: unknown) => {
        arrive = () => migrate(statements);
        throw new TypeError("Network request failed");
      };
      fireEvent.click(screen.getByRole("button", { name: "Delete Account" }));
      await pass(4_000);
      expect(seen()).toContain("Your account was not deleted");
      client.migrate = migrate;
      requests.forEach((answer) => answer(sessionTokenOf("ann")));
      await pass(20_000);
      const arrival = arrive();
      await pass(1_000);
      await arrival;
      expect(await rows(db)).toEqual([]);
      await pass(6 * 60_000);
      expect(await rows(db)).toEqual(before);
    });

    it("cannot be left before it is over", async () => {
      let refuseIt!: (err: Error) => void;
      h.deleteAccount = () => new Promise<void>((_, reject) => (refuseIt = reject));
      await signIn();
      await deleteAccount();
      const cancel = () => screen.getByRole<HTMLButtonElement>("button", { name: "Cancel" });
      expect(cancel().disabled).toBe(true);
      refuseIt(new Error("no"));
      await pass(1_000);
      expect(cancel().disabled).toBe(false);
    });

    it("lets no hard sync clear the device while the cloud is empty", async () => {
      const before = await loseTheAnswer({ isGone: false });
      const refused = h.app.sync.replaceWithCloud().catch((err: Error) => err.message);
      await pass(20_000);
      expect(await refused).toMatch(/Nothing on this device was cleared.*deleting your account/);
      expect(await rows(h.device)).toEqual(before);
    });

    if (platform === "web")
      it("sends nothing from another window that takes over meanwhile", async () => {
        let answer!: () => void;
        h.deleteAccount = () => new Promise<void>((resolve) => (answer = resolve));
        await signIn();
        await deleteAccount();
        useElsewhere();
        await pass(10_000);
        h.lock.takeDatabase();
        await pass(60_000);
        expect(h.app.db).toBeTruthy();
        h.app.sync.markDirty();
        await pass(60_000);
        expect(await inCloud()).toEqual([]);
        h.getToken = async () => {
          throw new Error("no such session");
        };
        answer();
        await pass(10 * 60_000);
        expect(await inCloud()).toEqual([]);
        expect(await rows(h.device)).not.toEqual([]);
      });
  });

  it("syncs a new account on a device whose last one was deleted", async () => {
    h.deleteAccount = async () => setUser(null);
    await start(platform);
    setUser("ann");
    await pass(20_000);
    await deleteAccount();
    // Its database is made after the sign-up, and is empty.
    const { db } = h.clouds.ben;
    await db.runAsync("PRAGMA foreign_keys = OFF");
    for (const { name } of await db.getAllAsync(
      "SELECT name FROM sqlite_master WHERE type = 'table'",
    ))
      await db.runAsync(`DROP TABLE ${name}`);
    h.tokenStatus = 500;
    setUser("ben");
    await pass(10_000);
    const name = await edit("ben");
    h.tokenStatus = 200;
    await pass(60_000);
    expect(h.app.sync.lastError).toBeNull();
    expect(await rows(db)).toEqual(inAll([name]));
  });

  it.each([
    ["the device is offline", { offline: true }, null],
    ["the server fails", { tokenStatus: 500 }, expect.stringContaining("500")],
  ])("syncs by itself after a sign-in while %s", async (_, trouble, error) => {
    Object.assign(h, trouble);
    await start(platform);
    setUser("ann");
    await pass(10_000);
    expect(h.app.sync.lastError).toEqual(error);
    expect(h.app.sync.isDirty).toBe(false);
    Object.assign(h, { offline: false, tokenStatus: 200 });
    await pass(40_000);
    expect(h.app.sync.lastError).toBeNull();
    expect(await rows(h.device)).toHaveLength(Object.keys(TABLES).length);
    expect(await rows(h.device)).toEqual(await rows(h.clouds.ann.db));
  });

  it("announces once that the server gives no access, and again if asked", async () => {
    await start(platform);
    h.tokenStatus = 500;
    setUser("ann");
    expect(await announced(120)).toBe(1);
    expect(h.app.sync.lastError).toContain("500");
    void h.app.sync.triggerSync(true);
    expect(await announced(14)).toBe(1);
    expect(screen.queryByText(/Sync failed.*500/)).toBeTruthy();
    expect(await announced(60)).toBe(1);
    h.tokenStatus = 200;
    await pass(40_000);
    expect(h.app.sync).toMatchObject({ syncStatus: "idle", lastError: null });
  });

  it("does not report the wait for a new account's database as a failure", async () => {
    await start(platform);
    h.tokenStatus = 500;
    setUser("ann");
    expect(await announced(10)).toBe(0);
    expect(h.app.sync.lastError).toContain("500");
    h.tokenStatus = 200;
    expect(await announced(40)).toBe(0);
    expect(await rows(h.device)).toEqual(await rows(h.clouds.ann.db));
    expect(h.app.sync.lastError).toBeNull();
  });

  it("holds nothing up while the sign-in service gives no answer", async () => {
    await start(platform);
    h.getToken = () => new Promise(() => {});
    setUser("ann");
    await pass(1_000);
    const name = await edit("ann");
    let began = 0;
    const work = h.app.sync.withoutSync(async () => {
      began = Date.now();
      await pass(20_000);
    });
    const asked = Date.now();
    void h.app.sync.triggerSync(true);
    await work;
    expect(began - asked).toBeLessThan(200);
    await pass(11_000);
    expect(h.app.sync.lastError).toContain("connection");
    expect(h.app.sync.syncStatus).toBe("error");
    h.getToken = currentToken;
    await pass(40_000);
    expect(h.app.sync).toMatchObject({ syncStatus: "idle", lastError: null });
    expect(await rows(h.clouds.ann.db)).toEqual(expect.arrayContaining(inAll([name])));
  });

  it("begins no sync within work that began while it was connecting", async () => {
    await start(platform);
    let answer!: (token: string) => void;
    h.getToken = () => new Promise((resolve) => (answer = resolve));
    setUser("ann");
    await pass(1_000);
    const before = await rows(h.device);
    let after: string[] = [];
    h.getToken = currentToken;
    await h.app.sync.withoutSync(async () => {
      answer(sessionTokenOf("ann"));
      await pass(5_000);
      after = await rows(h.device);
    });
    expect(after).toEqual(before);
    await pass(5_000);
    expect(await rows(h.device)).toEqual(await rows(h.clouds.ann.db));
    expect(h.app.sync.lastError).toBeNull();
  });

  it("says nothing of a sign-in service that cannot be reached", async () => {
    await start(platform);
    h.getToken = async () => null;
    setUser("ann");
    expect(await announced(120)).toBe(0);
    expect(h.app.sync.lastError).toBeNull();
    h.getToken = currentToken;
    await pass(40_000);
    expect(await rows(h.device)).toEqual(await rows(h.clouds.ann.db));
  });

  it("has the cloud at hand for a deletion soon after a sync", async () => {
    await start(platform);
    setUser("ann");
    await pass(20_000);
    setUser(null);
    await pass(100);
    setUser("ann");
    await pass(3_000);
    expect(h.app.sync.lastSyncAt).toBeNull();
    expect(h.app.sync.tursoClient).toBeTruthy();
  });

  it("connects at the next tick if it could not soon after a sync", async () => {
    await start(platform);
    setUser("ann");
    await pass(20_000);
    setUser(null);
    await pass(100);
    h.storage.clear();
    h.tokenStatus = 500;
    setUser("ann");
    await pass(3_000);
    expect(h.app.sync.tursoClient).toBeNull();
    h.tokenStatus = 200;
    await pass(32_000);
    expect(h.app.sync.tursoClient).toBeTruthy();
  });

  it("tells who asked, and no new account, though another sync waited for the failed one", async () => {
    await start(platform);
    h.tokenStatus = 500;
    setUser("ann");
    while (h.app.sync.syncStatus !== "syncing") await pass(1);
    const waited = h.app.sync.triggerSync();
    expect(await announced(25)).toBe(0);
    expect(await waited).toMatchObject({ ok: false, error: expect.stringContaining("500") });
    h.offline = true;
    void h.app.sync.triggerSync(true);
    await pass(1);
    void h.app.sync.triggerSync();
    expect(await announced(14)).toBe(1);
    expect(h.app.sync.lastError).toContain("connection");
  });

  it("shows the latest reason in Settings, also once it is only the connection", async () => {
    await start(platform);
    h.tokenStatus = 500;
    setUser("ann");
    await pass(10_000);
    expect(h.app.sync.lastError).toContain("500");
    h.offline = true;
    expect(await announced(40)).toBe(0);
    expect(h.app.sync.lastError).toContain("connection");
  });

  it("announces once that a sync fails on the server, though the loop goes on trying", async () => {
    await start(platform);
    setUser("ann");
    await pass(20_000);
    const { client } = h.clouds.ann;
    const works = { ...client };
    for (const call of Object.keys(client))
      client[call] = async () => {
        throw new Error("the server is out of order");
      };
    await edit("ann");
    expect(await announced(150)).toBe(1);
    expect(h.app.sync.lastError).toContain("out of order");
    const fails = { ...client };
    Object.assign(client, works);
    expect(await announced(40)).toBe(0);
    expect(await rows(h.device)).toEqual(await rows(h.clouds.ann.db));
    Object.assign(client, fails);
    await edit("ann");
    expect(await announced(100)).toBe(1);
  });

  it("says that there is no connection if the user asks for a sync", async () => {
    await start(platform);
    setUser("ann");
    await pass(20_000);
    h.offline = true;
    void h.app.sync.triggerSync(true);
    await pass(1_000);
    expect(h.app.sync).toMatchObject({
      syncStatus: "error",
      lastError: expect.stringContaining("connection"),
    });
    h.offline = false;
    await pass(40_000);
    expect(h.app.sync).toMatchObject({ syncStatus: "idle", lastError: null });
  });

  it("goes on by itself when the connection is back, and says nothing meanwhile", async () => {
    await start(platform);
    setUser("ann");
    await pass(20_000);
    h.offline = true;
    const name = await edit("ann");
    expect(await announced(100)).toBe(0);
    expect(h.app.sync.lastError).toBeNull();
    h.offline = false;
    await pass(40_000);
    expect(await rows(h.clouds.ann.db)).toEqual(expect.arrayContaining(inAll([name])));
  });

  /** The two ways to clear this device and take everything from the cloud. */
  const replace = {
    "a hard sync": () => fireEvent.click(screen.getByRole("button", { name: "Hard Sync" })),
    "the cloud's data": () =>
      runSyncChoice(() => h.app.sync.syncWithChoice("use-cloud") as Promise<void>),
  };
  const both = Object.entries(replace);

  /** Keep the cloud from answering whether it is there the nth time, until this is called. */
  const holdAnswer = (nth: number) => {
    const { client } = h.clouds.ann;
    const { execute } = client;
    let answer!: () => void;
    const held = new Promise<void>((resolve) => (answer = resolve));
    client.execute = async (query: unknown) => {
      if (query === "SELECT 1" && --nth <= 0) await held;
      return execute(query);
    };
    return answer;
  };
  const full = Object.assign(new Error("database or disk is full"), { name: "LibsqlError" });
  /** Let the cloud fail at everything but that, until this is called. */
  const failSyncs = () => {
    const { client } = h.clouds.ann;
    const works = { ...client };
    for (const call of Object.keys(client))
      client[call] = async (query: unknown) => {
        if (query === "SELECT 1") return works[call](query);
        throw new Error("the server is out of order");
      };
    return () => Object.assign(client, works);
  };

  it.each(
    both.flatMap(([what, ask]) =>
      (["offline", "refused", "tokenStatus"] as const).map((trouble) => [what, trouble, ask]),
    ) as [string, "offline" | "refused" | "tokenStatus", () => void][],
  )("clears nothing for %s that the cloud does not answer (%s)", async (_, trouble, ask) => {
    h.hardSync = true;
    await start(platform);
    setUser("ann");
    await pass(20_000);
    if (trouble === "tokenStatus") {
      setUser(null);
      await pass(100);
      h.storage.clear();
    }
    Object.assign(h, { [trouble]: trouble === "tokenStatus" ? 500 : true });
    setUser("ann");
    await pass(3_000);
    const name = await edit("ann");
    const before = await rows(h.device);
    ask();
    await pass(30_000);
    expect(await rows(h.device)).toEqual(before);
    expect(h.alerts).toEqual([
      expect.stringMatching(/nothing on this device was cleared.*(connection|401|500)/i),
    ]);
    expect(h.questions).toEqual([]);
    Object.assign(h, { offline: false, refused: false, tokenStatus: 200 });
    await pass(40_000);
    expect(await rows(h.clouds.ann.db)).toEqual(expect.arrayContaining(inAll([name])));
  });

  it("sends what is unsent before a hard sync clears it", async () => {
    h.hardSync = true;
    await start(platform);
    setUser("ann");
    await pass(20_000);
    const name = await edit("ann");
    replace["a hard sync"]();
    await pass(20_000);
    expect(h.alerts).toEqual([]);
    expect(h.questions).toEqual([]);
    expect(await rows(h.clouds.ann.db)).toEqual(expect.arrayContaining(inAll([name])));
    expect(await rows(h.device)).toEqual(await rows(h.clouds.ann.db));
    expect(h.closed).toBe(1);
  });

  it("does not send what the cloud's data is to replace", async () => {
    await start(platform);
    setUser("ann");
    await pass(20_000);
    const name = await edit("ann");
    replace["the cloud's data"]();
    await pass(20_000);
    expect(await rows(h.clouds.ann.db)).not.toEqual(expect.arrayContaining(inAll([name])));
    expect(await rows(h.device)).toEqual(await rows(h.clouds.ann.db));
  });

  /** Rows that look as if they had been sent, and that nothing has noticed. */
  const addUnnoticed = async () => {
    const name = await add(h.device, "ann");
    for (const table of Object.keys(TABLES))
      await h.device.runAsync(`UPDATE ${table} SET updated_at = '2020-01-01' WHERE id = ?`, [name]);
    await h.device.runAsync(
      `INSERT INTO practice_sessions (id, session_id, practice_mode, started_at, duration_ms,
        total_items, correct_count) VALUES (?, 'x', 'x', '2020-01-01', 1, 1, 1)`,
      [name],
    );
    return name;
  };
  const sessions = (db: WrappedUserDb) =>
    db.getAllAsync("SELECT id, started_at FROM practice_sessions");

  it("sends before a hard sync what looks as if it had been sent", async () => {
    h.hardSync = true;
    await start(platform);
    setUser("ann");
    await pass(20_000);
    const name = await addUnnoticed();
    const [practiced] = await sessions(h.device);
    // Behind another sync, whose request it joins.
    void h.app.sync.triggerSync();
    replace["a hard sync"]();
    await pass(30_000);
    expect([h.alerts, h.questions]).toEqual([[], []]);
    expect(await rows(h.clouds.ann.db)).toEqual(expect.arrayContaining(inAll([name])));
    expect(await rows(h.device)).toEqual(await rows(h.clouds.ann.db));
    for (const db of [h.clouds.ann.db, h.device]) expect(await sessions(db)).toEqual([practiced]);
  });

  it.each([
    ["the search for it is cut off", "batch", /SUM\(/, "Network request failed", /no connection/],
    ["the server is full", "migrate", /./, "database or disk is full", /full/],
  ])("clears nothing without asking if %s", async (_, call, query, message, reason) => {
    h.hardSync = true;
    await start(platform);
    setUser("ann");
    await pass(20_000);
    await addUnnoticed();
    const before = [await rows(h.device), await sessions(h.device)];
    const { client } = h.clouds.ann;
    const works = client[call];
    client[call] = async (statements: unknown, mode: unknown) => {
      if (query.test(JSON.stringify(statements))) throw new Error(message);
      return works(statements, mode);
    };
    h.answer = false;
    replace["a hard sync"]();
    await pass(20_000);
    expect(h.questions).toEqual([expect.stringMatching(/will be lost/)]);
    expect(h.questions[0]).toMatch(reason);
    expect([await rows(h.device), await sessions(h.device)]).toEqual(before);
  });

  it.each([
    ["yes", true],
    ["no", true],
    ["yes", false],
  ])("asks before a hard sync loses what cannot be sent (%s, %s)", async (reply, isDirty) => {
    h.hardSync = true;
    await start(platform);
    setUser("ann");
    await pass(20_000);
    if (isDirty) await edit("ann");
    const before = await rows(h.device);
    const repair = failSyncs();
    h.answer = null;
    replace["a hard sync"]();
    await pass(10_000);
    expect(h.questions).toEqual([
      expect.stringMatching(/not have been uploaded.*will be lost.*out of order/),
    ]);
    expect(await rows(h.device)).toEqual(before);
    repair();
    const hydrated = h.hydrated.length;
    h.reply!(reply === "yes");
    await pass(10_000);
    expect(h.hydrated.length > hydrated).toBe(reply === "yes");
    expect(await rows(h.device)).toEqual(reply === "yes" ? await rows(h.clouds.ann.db) : before);
    expect(h.closed).toBe(1);
  });

  it("keeps what is changed while a hard sync sends the rest", async () => {
    h.hardSync = true;
    await start(platform);
    setUser("ann");
    await pass(20_000);
    for (let wait = 0; wait <= 2_000; wait += 100) {
      replace["a hard sync"]();
      await pass(wait);
      const name = await edit("ann");
      await pass(8_000);
      expect(await rows(h.device)).toEqual(expect.arrayContaining(inAll([name])));
    }
    expect(h.questions).toEqual([]);
    expect(new Set(h.alerts)).toEqual(
      new Set([expect.stringMatching(/nothing.*cleared.*changed.*meanwhile/i)]),
    );
  });

  it("asks before a hard sync loses a row that the server refused", async () => {
    h.hardSync = true;
    await start(platform);
    setUser("ann");
    await pass(20_000);
    await h.clouds.ann.db.runAsync(
      "CREATE TRIGGER refuse BEFORE INSERT ON course_progress BEGIN SELECT RAISE(IGNORE); END",
    );
    await edit("ann");
    replace["a hard sync"]();
    await pass(20_000);
    expect(h.questions).toEqual([expect.stringMatching(/will be lost if you go on\.$/)]);
  });

  it("asks nothing before a hard sync for a row from a device whose clock is ahead", async () => {
    h.hardSync = true;
    await start(platform);
    const later = new Date(Date.now() + 86_400_000).toISOString();
    await h.clouds.ann.db.runAsync(TABLES.lists, ["ann-ahead", later, later]);
    setUser("ann");
    await pass(20_000);
    expect(await rows(h.device)).toContain("lists ann-ahead");
    replace["a hard sync"]();
    await pass(20_000);
    expect(h.questions).toEqual([]);
    expect(h.alerts).toEqual([]);
    expect(h.closed).toBe(1);
  });

  it.each([
    ["nothing", 1, 0, /was cleared.*writes are blocked/],
    ["nothing", 11, 0, /was cleared.*writes are blocked/],
    ["a confusion taken back before that", 1, 10, /changed on it meanwhile/],
    ["a confusion taken back after that", 11, 0, /changed on it meanwhile/],
  ])(
    "tells a pair that a sync settled again from a change by the user: %s (%i + %i minutes)",
    async (change, before, after, said) => {
      h.hardSync = true;
      await start(platform);
      const { db: cloud, client } = h.clouds.ann;
      // Two devices sent one pair. While the server takes no writes, each sync that compares
      // settles it again: here at the press, and 10 minutes later.
      await cloud.runAsync("DROP INDEX idx_confusion_pairs_unique");
      for (const id of ["pair-1", "pair-2"])
        await cloud.runAsync(
          `INSERT INTO confusion_pairs (id, entry_id_a, kanji_literal_a, entry_id_b, kanji_literal_b,
             confusion_type, confusion_count, last_confused_at, created_at, updated_at)
           VALUES (?, 1, 'a', 2, 'b', 'x', 2, '2026-01-01', '2026-01-01', '2026-01-01')`,
          [id],
        );
      client.migrate = async () => Promise.reject(new Error("writes are blocked"));
      setUser("ann");
      await pass(20_000);
      h.answer = null;
      replace["a hard sync"]();
      await pass(1);
      // Made before the question, so the user agrees to lose it.
      await edit("ann");
      await pass(10_000);
      expect(h.questions).toHaveLength(1);
      await pass(before * 60_000);
      if (change !== "nothing") {
        const [{ pairId }] = await h.device.getAllAsync("SELECT id AS pairId FROM confusion_pairs");
        await takeBackConfusion(getUserDrizzle(h.device), { pairId, eventId: null });
      }
      await pass(after * 60_000);
      h.reply!(true);
      await pass(20_000);
      expect(h.alerts).toEqual([expect.stringMatching(said)]);
    },
  );

  it.each([
    ["nothing", 60],
    ["nothing", 5], // its date has passed by then
    ["the list", 60],
    ["the list", 5],
  ])(
    "tells an edit of a list that a clock dated ahead from the list as it was: %s (%i minutes)",
    async (change, ahead) => {
      h.hardSync = true;
      await start(platform);
      const later = new Date(Date.now() + ahead * 60_000).toISOString();
      await h.clouds.ann.db.runAsync(TABLES.lists, ["ann-ahead", later, later]);
      setUser("ann");
      await pass(20_000);
      h.clouds.ann.client.migrate = async () => Promise.reject(new Error("writes are blocked"));
      await edit("ann");
      h.answer = null;
      replace["a hard sync"]();
      await pass(10_000);
      expect(h.questions).toHaveLength(1);
      if (change === "the list")
        await h.device.runAsync("UPDATE lists SET name = 'new', updated_at = ? WHERE id = ?", [
          new Date().toISOString(),
          "ann-ahead",
        ]);
      await pass(6 * 60_000);
      h.reply!(true);
      await pass(20_000);
      const name = await h.device.getFirstAsync("SELECT name FROM lists WHERE id = 'ann-ahead'");
      if (change === "nothing") {
        expect(h.alerts).toEqual([]);
        expect(h.closed).toBe(1);
      } else {
        expect(h.alerts).toEqual([expect.stringMatching(/changed on it meanwhile/)]);
        expect(name).toEqual({ name: "new" });
      }
    },
  );

  it("does not say of a cleared device that it still has the data", async () => {
    await start(platform);
    setUser("ann");
    await pass(20_000);
    const before = h.hydrated.length;
    replace["the cloud's data"]();
    while (h.hydrated.length === before) await pass(1);
    for (const call of Object.keys(h.clouds.ann.client))
      h.clouds.ann.client[call] = async () => Promise.reject(full);
    await pass(20_000);
    expect(h.alerts).toEqual([expect.stringMatching(/was cleared.*space in the cloud is full/)]);
    for (const said of [h.alerts[0], h.app.sync.lastError])
      expect(said).not.toContain("on this device");
  });

  it.runIf(platform === "native")("clears nothing if it cannot tell what changed", async () => {
    await start(platform);
    setUser("ann");
    await pass(20_000);
    const before = await rows(h.device);
    h.failReads = /json_group_array\(version\)/;
    replace["the cloud's data"]();
    await pass(20_000);
    expect(await rows(h.device)).toEqual(before);
    expect(h.alerts).toEqual([expect.stringMatching(/could not be read/)]);
  });

  it("holds nothing up with its question, and clears no change made meanwhile", async () => {
    h.hardSync = true;
    await start(platform);
    setUser("ann");
    await pass(20_000);
    const repair = failSyncs();
    h.answer = null;
    replace["a hard sync"]();
    await pass(10_000);
    let ran = false;
    await Promise.all([h.app.sync.withoutSync(async () => void (ran = true)), pass(1_000)]);
    expect(ran).toBe(true);
    const name = await edit("ann");
    repair();
    h.reply!(true);
    await pass(20_000);
    expect(h.alerts).toEqual([expect.stringMatching(/nothing.*cleared.*changed.*meanwhile/i)]);
    expect(await rows(h.device)).toEqual(expect.arrayContaining(inAll([name])));
  });

  it.each(
    both.flatMap(([what, ask]) => [
      [what, "answers", ask] as const,
      [what, "answers only that it is there", ask] as const,
    ]),
  )("clears nothing for %s if the cloud was lost and %s", async (_, state, ask) => {
    h.hardSync = true;
    await start(platform);
    setUser("ann");
    await pass(20_000);
    const before = await rows(h.device);
    expect(before.length).toBeGreaterThan(0);
    for (const { name } of h.clouds.ann.raw
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all())
      h.clouds.ann.raw.exec(`DELETE FROM ${name}`);
    const repair = state === "answers" ? () => {} : failSyncs();
    h.answer = true;
    ask();
    await pass(20_000);
    expect(await rows(h.device)).toEqual(before);
    repair();
    await pass(6 * 60_000);
    expect(await rows(h.device)).toEqual(before);
    expect(await rows(h.clouds.ann.db)).toEqual(before);
  });

  it.each(both)("clears nothing changed after %s was asked for", async (_, ask) => {
    h.hardSync = true;
    await start(platform);
    setUser("ann");
    await pass(20_000);
    const answer = holdAnswer(2);
    ask();
    await pass(5_000);
    const name = await edit("ann");
    answer();
    await pass(20_000);
    expect(h.alerts).toEqual([expect.stringMatching(/nothing.*cleared.*changed.*meanwhile/i)]);
    expect(await rows(h.device)).toEqual(expect.arrayContaining(inAll([name])));
  });

  it.runIf(platform === "web").each(both)(
    "clears nothing for %s if a change is still being saved",
    async (_, ask) => {
      h.hardSync = true;
      await start(platform);
      setUser("ann");
      await pass(20_000);
      const answer = holdAnswer(2);
      ask();
      await pass(5_000);
      const at = new Date().toISOString();
      h.slow = `INSERT INTO lists (id, name, created_at, updated_at) VALUES ('ann-slow', 'x', '${at}', '${at}')`;
      const saved = h.app.db.runAsync(h.slow).then(() => h.app.sync.markDirty());
      answer();
      await pass(20_000);
      await saved;
      expect(await rows(h.device)).toContain("lists ann-slow");
      expect(h.alerts).toEqual([expect.stringMatching(/nothing.*cleared.*changed.*meanwhile/i)]);
    },
  );

  it.each(both)("gives up %s that the cloud never answers", async (_, ask) => {
    h.hardSync = true;
    await start(platform);
    setUser("ann");
    await pass(20_000);
    const before = await rows(h.device);
    holdAnswer(2);
    ask();
    await pass(20_000);
    expect(h.alerts).toEqual([expect.stringMatching(/nothing.*cleared.*connection/i)]);
    expect(await rows(h.device)).toEqual(before);
    const name = await edit("ann");
    await pass(40_000);
    expect(await rows(h.clouds.ann.db)).toEqual(expect.arrayContaining(inAll([name])));
  });

  // Which list an old id in the cloud stood for is known from the cards that are cleared.
  it.each([
    ["a hard sync", "fails", async () => Promise.reject(new Error("HTTP status 502")), /502/],
    ["the cloud's data", "fails", async () => Promise.reject(new Error("HTTP status 502")), /502/],
    [
      "a hard sync",
      "finds no room",
      async () => Promise.reject(full),
      /space in the cloud is full/,
    ],
    [
      "the cloud's data",
      "finds no room",
      async () => Promise.reject(full),
      /space in the cloud is full/,
    ],
    ["the cloud's data", "never ends", () => new Promise(() => {}), /connection/],
  ] as const)(
    "clears nothing for %s if moving cards in the cloud %s",
    async (what, _, trouble, reason) => {
      const ask = replace[what];
      h.hardSync = true;
      await start(platform);
      setUser("ann");
      await pass(20_000);
      const { db: cloud, client } = h.clouds.ann;
      const { list, listOf } = await leaveCardInOldList();

      const { migrate } = client;
      client.migrate = trouble;
      const before = await rows(h.device);
      ask();
      await pass(13_000);
      expect(await rows(h.device)).toEqual(before);
      expect(h.alerts).toEqual([expect.stringMatching(/nothing on this device was cleared/i)]);
      expect(h.alerts[0]).toMatch(reason);
      client.migrate = migrate;
      ask();
      await pass(8_000);
      for (const db of [cloud, h.device]) expect(await listOf(db)).toBe(list);
    },
  );

  const LIST = "default-jlpt-n5-words";
  /** Cards of a built-in list, here and in Ann's cloud. Gives what puts one under an old id there. */
  async function addListCards(ids: string[]) {
    const { db: cloud } = h.clouds.ann;
    await h.device.runAsync(
      "INSERT INTO lists (id, name, is_default, created_at, updated_at) VALUES (?, 'x', 1, '', '')",
      [LIST],
    );
    await cloud.runAsync("PRAGMA foreign_keys = OFF");
    for (const db of [h.device, cloud])
      for (const id of ids)
        await db.runAsync(
          `INSERT INTO srs_cards (id, entry_id, list_id, due, stability, difficulty, elapsed_days,
             scheduled_days, reps, lapses, state, created_at, updated_at)
           VALUES (?, 1, ?, '', 0, 0, 0, 0, 1, 0, 2, '2026-01-01', '2026-01-01')`,
          [id, LIST],
        );
    return (id: string) =>
      cloud.runAsync("UPDATE srs_cards SET list_id = ? WHERE id = ?", [`old ${id}`, id]);
  }

  it.each(["the same", "the next"])(
    "comes to no harm if moving cards in the cloud ends late, with %s account here",
    async (who) => {
      await start(platform);
      setUser("ann");
      await pass(20_000);
      const { db: cloud, client } = h.clouds.ann;
      const toOldList = await addListCards(["card"]);
      await toOldList("card");
      await h.device.runAsync("DELETE FROM sync_meta WHERE key = 'cards_moved_in_cloud'");
      const { migrate } = client;
      let release!: () => void;
      const held = new Promise<void>((resolve) => (release = resolve));
      client.migrate = async (statements: unknown) => (await held, migrate(statements));
      const noted = () =>
        h.device.getAllAsync("SELECT value FROM sync_meta WHERE key = 'cards_moved_in_cloud'");
      const listInCloud = () =>
        cloud.getAllAsync("SELECT list_id FROM srs_cards WHERE id = 'card'");
      const before = await rows(h.device);
      replace["the cloud's data"]();
      await pass(12_000);
      expect(h.alerts).toEqual([expect.stringMatching(/nothing.*cleared.*connection/i)]);
      expect(await rows(h.device)).toEqual(before);
      expect(await noted()).toEqual([]);
      expect(await listInCloud()).toEqual([{ list_id: "old card" }]);
      const user = who === "the same" ? "ann" : "ben";
      if (user === "ben") {
        setUser("ben");
        await pass(20_000);
        await h.device.runAsync("DELETE FROM sync_meta WHERE key = 'cards_moved_in_cloud'");
      }
      release();
      await pass(2_000);
      expect(await listInCloud()).toEqual([{ list_id: LIST }]);
      expect(await noted()).toHaveLength(user === "ann" ? 1 : 0);
      replace["the cloud's data"]();
      await pass(20_000);
      expect(h.alerts).toHaveLength(1);
      expect(await rows(h.device)).toEqual(await rows(h.clouds[user].db));
    },
  );

  it.each(both)("searches the cloud again for cards to move before %s", async (_, ask) => {
    h.hardSync = true;
    await start(platform);
    setUser("ann");
    await pass(20_000);
    const { db: cloud, client } = h.clouds.ann;
    const toOldList = await addListCards(["first", "second"]);
    await toOldList("first");
    await h.device.runAsync("DELETE FROM sync_meta WHERE key = 'cards_moved_in_cloud'");

    const { batch, migrate } = client;
    let searches = 0;
    client.batch = async (statements: any[], mode: any) => {
      if (/SELECT id, list_id FROM srs_cards/.test(JSON.stringify(statements))) searches++;
      return batch(statements, mode);
    };
    client.migrate = async () => Promise.reject(full);
    await edit("ann");
    await pass(95_000);
    // The tries in the background go by the first search, which knows nothing of this card.
    expect(searches).toBe(1);
    await toOldList("second");
    client.migrate = migrate;
    h.alerts.length = 0;
    ask();
    await pass(8_000);
    expect(searches).toBeGreaterThan(1);
    expect(h.alerts).toEqual([]);
    for (const db of [cloud, h.device])
      expect(
        await db.getAllAsync(
          "SELECT id, list_id FROM srs_cards WHERE id IN ('first', 'second') ORDER BY id",
        ),
      ).toEqual([
        { id: "first", list_id: LIST },
        { id: "second", list_id: LIST },
      ]);
  });

  it("asks nothing once a hard sync is cancelled, though it could not send", async () => {
    h.hardSync = true;
    await start(platform);
    setUser("ann");
    await pass(20_000);
    failSyncs();
    replace["a hard sync"]();
    await pass(1);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await pass(20_000);
    expect(h.questions).toEqual([]);
    expect(h.alerts).toEqual([]);
  });

  it.each(both)("gives up %s if a sync already waits for the cloud without end", async (_, ask) => {
    h.hardSync = true;
    await start(platform);
    setUser("ann");
    await pass(20_000);
    const { client } = h.clouds.ann;
    for (const call of Object.keys(client)) client[call] = () => new Promise(() => {});
    await edit("ann");
    await pass(40_000);
    expect(h.app.sync.syncStatus).toBe("syncing");
    const before = await rows(h.device);
    ask();
    await pass(11_000);
    expect(h.alerts).toEqual([expect.stringMatching(/nothing.*cleared.*connection/i)]);
    expect(await rows(h.device)).toEqual(before);
  });

  it.each(both)("clears no other account's data for %s", async (_, ask) => {
    h.hardSync = true;
    await start(platform);
    setUser("ann");
    await pass(20_000);
    h.offline = true;
    const name = await edit("ann");
    setUser(null);
    await pass(1_000);
    h.offline = false;
    h.answer = null;
    setUser("ben");
    await pass(20_000);
    expect(h.questions).toHaveLength(1);
    ask();
    await pass(20_000);
    expect(await rows(h.device)).toEqual(expect.arrayContaining(inAll([name])));
    expect(h.questions).toHaveLength(1);
    expect(h.alerts).toEqual([expect.stringMatching(/nothing.*cleared.*account/i)]);
  });

  it.each(["answers", "never answers"])(
    "says and clears nothing once a hard sync is cancelled, if the cloud %s",
    async (what) => {
      h.hardSync = true;
      await start(platform);
      setUser("ann");
      await pass(20_000);
      const answer = holdAnswer(2);
      replace["a hard sync"]();
      await pass(5_000);
      const hydrated = h.hydrated.length;
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      if (what === "answers") answer();
      await pass(20_000);
      expect(h.hydrated).toHaveLength(hydrated);
      expect(h.alerts).toEqual([]);
      expect(h.closed).toBe(1);
    },
  );

  it.each(both)("tells the next account nothing of %s", async (_, ask) => {
    h.hardSync = true;
    await start(platform);
    setUser("ann");
    await pass(20_000);
    holdAnswer(2);
    ask();
    await pass(5_000);
    setUser("ben");
    await pass(30_000);
    expect(h.alerts).toEqual([]);
    expect(await rows(h.device)).toEqual(await rows(h.clouds.ben.db));
  });

  it.each(both)("says that %s could not be downloaded, and goes on trying", async (_, ask) => {
    h.hardSync = true;
    await start(platform);
    setUser("ann");
    await pass(20_000);
    await h.device.runAsync("CREATE TABLE wiped (id)");
    await h.device.runAsync(
      "CREATE TRIGGER wipe AFTER DELETE ON lists BEGIN INSERT INTO wiped VALUES (OLD.id); END",
    );
    await edit("ann");
    ask();
    while (!(await h.device.getFirstAsync("SELECT id FROM wiped"))) await pass(1);
    const repair = failSyncs();
    await pass(20_000);
    expect(h.alerts).toEqual([expect.stringMatching(/was cleared.*failed.*out of order/)]);
    expect(h.app.sync.isDirty).toBe(false);
    repair();
    await pass(40_000);
    expect(await rows(h.device)).toEqual(await rows(h.clouds.ann.db));
  });

  describe("the place in a list, and its settings", () => {
    const LISTS = ["default-jlpt-n5-kanji", "default-jlpt-n5-words", "own"];
    const SET = {
      ...{ flashcard_mode: "srs", front_faces: '["kana"]', back_faces: '["kanji"]' },
      ...{ study_position: 2, configured: 1, auto_play_audio: 1, confusion_detection: 0 },
      ...{ voice_mode: 1, typing_mode: 1, mnemonic_cloze: 1, new_per_session: 7 },
      ...{ disable_flip_animation: 1, disable_swipe_animation: 1 },
      ...{ learning_steps: "[1]", relearning_steps: "[2]" },
    };
    const columns = Object.keys(SET);
    const settings = () =>
      h.device.getAllAsync(
        `SELECT ${columns.join(", ")} FROM lists WHERE id IN (?, ?, ?) ORDER BY id`,
        LISTS,
      );
    const all = LISTS.map(() => SET);
    const visitLists = async () => {
      openLists(true);
      await pass(5_000);
      openLists(false);
      await pass(100);
    };
    beforeEach(async () => {
      h.useBuiltInLists = (await import("@/hooks/useBuiltInLists")).useBuiltInLists;
      h.dictDb = {
        getAllAsync: async (sql: string, [wanted]: any[]) => {
          if (wanted !== 5) return [];
          if (/^SELECT literal.*WHERE jlpt_level/s.test(sql))
            return ["日", "人", "椅"].map((literal) => ({ literal }));
          return /^SELECT id FROM entries/.test(sql) ? [{ id: 11 }, { id: 12 }, { id: 13 }] : [];
        },
      };
      await start(platform);
      setUser("ann");
      await pass(20_000);
      await visitLists();
      await h.device.runAsync(TABLES.lists, ["own", "2026-01-01", "2026-01-01"]);
      await h.device.runAsync(
        `UPDATE lists SET ${columns.map((column) => `${column} = ?`).join(", ")}, updated_at = ?
         WHERE id IN (?, ?, ?)`,
        [...Object.values(SET), new Date().toISOString(), ...LISTS],
      );
      h.app.sync.markDirty();
      await pass(60_000);
      const inCloud = await h.clouds.ann.db.getAllAsync("SELECT id, place FROM built_in_lists");
      expect(inCloud).toEqual([LISTS[0], LISTS[1]].map((id) => ({ id, place: 2 })));
    });
    afterEach(() => openLists(false));

    it("stay with a sign-out, and come back after another account was here", async () => {
      setUser(null);
      await pass(5_000);
      setUser("ann");
      await pass(30_000);
      await visitLists();
      expect(await settings()).toEqual(all);

      setUser("ben");
      await pass(60_000);
      await visitLists();
      const untouched = { study_position: 0, flashcard_mode: "add_order", configured: 0 };
      expect(await settings()).toEqual(Array(2).fill(expect.objectContaining(untouched)));
      expect(await foreign(h.clouds.ben.db, "ben")).toEqual([]);
      setUser("ann");
      await pass(60_000);
      await visitLists();
      expect(await settings()).toEqual(all);
      expect(await h.clouds.ben.db.getAllAsync("SELECT id FROM built_in_lists")).toEqual([]);
    });

    it("come to a new device", async () => {
      setUser(null);
      cleanup();
      await pass(5_000);
      await takeNewDevice();
      vi.resetModules();
      h.useBuiltInLists = (await import("@/hooks/useBuiltInLists")).useBuiltInLists;
      await start(platform);
      setUser("ann");
      await pass(60_000);
      await visitLists();
      expect(await settings()).toEqual(all);
    });
  });

  describe("words studied in a built-in list on another device", () => {
    const N5 = "default-jlpt-n5-kanji";
    beforeEach(async () => {
      h.useBuiltInLists = (await import("@/hooks/useBuiltInLists")).useBuiltInLists;
      // Its N5 has two kanji. 椅 has another level, and 鬱 it lacks.
      h.dictDb = {
        getAllAsync: async (sql: string, [wanted]: any[]) => {
          if (/^SELECT literal.*WHERE jlpt_level/s.test(sql))
            return wanted === 5 ? [{ literal: "日" }, { literal: "人" }] : [];
          if (/^SELECT literal.*json_each/s.test(sql))
            return JSON.parse(wanted)
              .filter((literal: string) => "日人椅".includes(literal))
              .map((literal: string) => ({ literal }));
          return [];
        },
      };
    });
    afterEach(() => openLists(false));

    /** In the cloud, as another device sent it. */
    async function study(user: string, literal: string, changes = "state = 2") {
      const { db } = h.clouds[user];
      const id = `${user}-${literal}`;
      const at = new Date().toISOString();
      await db.runAsync("PRAGMA foreign_keys = OFF");
      await db.runAsync(TABLES.lists, [id, at, at]);
      await db.runAsync(TABLES.srs_cards, [id]);
      await db.runAsync("DELETE FROM lists WHERE id = ?", [id]);
      await db.runAsync(
        `UPDATE srs_cards SET list_id = ?, entry_id = 0, kanji_literal = ?, ${changes} WHERE id = ?`,
        [N5, literal, id],
      );
      const version = "SELECT CAST(value AS INTEGER) + 1 FROM sync_meta WHERE key = 'push_version'";
      await db.runAsync(
        `INSERT OR REPLACE INTO sync_meta (key, value) VALUES ('push_version', COALESCE((${version}), 9))`,
      );
    }
    const kanji = async () =>
      (
        await h.device.getAllAsync(
          "SELECT kanji_literal FROM list_entries WHERE list_id = ? AND deleted_at IS NULL ORDER BY position",
          [N5],
        )
      )
        .map((row: any) => row.kanji_literal)
        .join("");
    /** Has the cards that the cloud has by now come here. */
    async function fetchCards() {
      void h.app.sync.triggerSync(true);
      await pass(20_000);
      const ids = async (db: WrappedUserDb) =>
        (await db.getAllAsync<any>("SELECT id FROM srs_cards ORDER BY id")).map(({ id }) => id);
      expect(await ids(h.device)).toEqual(await ids(h.clouds.ann.db));
    }
    /** To the page and away from it again. */
    async function visitLists() {
      openLists(true);
      await pass(5_000);
      openLists(false);
    }

    it("are added if the page is open as the account signs in", async () => {
      await study("ann", "椅");
      await start(platform);
      openLists(true);
      setUser("ann");
      await pass(30_000);
      expect(await kanji()).toBe("日人椅");
    });

    it("are added if the page is opened once the cards are there", async () => {
      await study("ann", "椅");
      await start(platform);
      setUser("ann");
      await pass(20_000);
      expect(await kanji()).toBe("");
      await visitLists();
      expect(await kanji()).toBe("日人椅");
    });

    it("are added to lists that were made before the first sign-in", async () => {
      await study("ann", "椅");
      setUser("local");
      await start(platform);
      await visitLists();
      expect(await kanji()).toBe("日人");
      setUser("ann");
      await pass(30_000);
      expect(await kanji()).toBe("日人椅");
    });

    it("go both ways if a device with lists and cards of its own is merged into the account", async () => {
      await study("ann", "椅");
      setUser("local");
      await start(platform);
      await visitLists();
      const here = await add(h.device, "here");
      await h.device.runAsync(
        "UPDATE srs_cards SET list_id = ?, entry_id = 0, kanji_literal = '人', state = 2 WHERE id = ?",
        [N5, here],
      );
      setUser("ann");
      await pass(3_000);
      expect(h.choice.visible).toBe(true);
      expect(await kanji()).toBe("日人");
      h.choice.onChoice("merge");
      await pass(60_000);
      expect(await kanji()).toBe("日人椅");
      // From there the other device takes it, as this one took 椅.
      const sent = "SELECT list_id, kanji_literal FROM srs_cards WHERE id = ?";
      expect(await h.clouds.ann.db.getAllAsync(sent, [here])).toEqual([
        { list_id: N5, kanji_literal: "人" },
      ]);
    });

    it("are added to lists that were made before the account was confirmed", async () => {
      await study("ann", "椅");
      setUser("ann", false);
      await start(platform);
      await visitLists();
      expect(await kanji()).toBe("日人");
      setUser("ann");
      await pass(30_000);
      expect(await kanji()).toBe("日人椅");
    });

    it.each([
      ["with the page open", true],
      ["elsewhere, before the page is opened", false],
    ])("stay after the device was refreshed from the cloud %s", async (_, isOpen) => {
      await study("ann", "椅");
      await start(platform);
      setUser("ann");
      await pass(20_000);
      await visitLists();
      openLists(isOpen);
      const refresh = h.app.sync.syncWithChoice("use-cloud");
      await pass(20_000);
      await refresh;
      if (!isOpen) await visitLists();
      expect(await kanji()).toBe("日人椅");
    });

    it("are added as a later sync brings them, once, and only if they are studied", async () => {
      await start(platform);
      setUser("ann");
      await pass(20_000);
      await visitLists();
      await study("ann", "椅");
      await study("ann", "鬱");
      await study("ann", "人", "state = 0");
      await fetchCards();
      expect(await kanji()).toBe("日人椅");
      await visitLists();
      expect(await kanji()).toBe("日人椅");
    });

    it("are added though the sync breaks off once it has the cards", async () => {
      await start(platform);
      setUser("ann");
      await pass(20_000);
      await visitLists();
      await study("ann", "椅");
      const { db, client } = h.clouds.ann;
      await db.runAsync(
        "INSERT INTO user_kanji_notes (literal, mnemonic, updated_at) VALUES ('日', 'x', ?)",
        [new Date().toISOString()],
      );
      const { execute } = client;
      let cuts = 0;
      client.execute = async (query: any) => {
        if (!/FROM user_kanji_notes WHERE literal IN/.test(query.sql ?? query))
          return execute(query);
        cuts += 1;
        throw new TypeError("Network request failed");
      };
      void h.app.sync.triggerSync(true);
      await pass(15_000);
      expect(cuts).toBeGreaterThan(0);
      client.execute = execute;
      await pass(600_000);
      expect(await h.device.getAllAsync("SELECT literal FROM user_kanji_notes")).toHaveLength(1);
      expect(await kanji()).toBe("日人椅");
    });

    it("do not keep the lists shut if they cannot be added", async () => {
      await study("ann", "椅");
      const { getAllAsync } = h.dictDb;
      h.dictDb.getAllAsync = async (sql: string, params: any[]) => {
        if (/json_each/.test(sql)) throw new Error("disk I/O error");
        return getAllAsync(sql, params);
      };
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      await start(platform);
      setUser("ann");
      await pass(20_000);
      await visitLists();
      expect(await kanji()).toBe("日人");
      expect(error).toHaveBeenCalledWith(
        "could not add the studied words to the lists:",
        expect.any(Error),
      );
      const { useBuiltInListsStore } = await import("@/stores/built-in-lists");
      expect(useBuiltInListsStore.getState().madeIn).not.toBeNull();
      error.mockRestore();
    });

    it.each([
      ["that was deleted", "state = 2, deleted_at = updated_at"],
      ["that was never answered", "state = 0"],
    ])("are not added for a card %s", async (_, changes) => {
      await start(platform);
      setUser("ann");
      await pass(20_000);
      await visitLists();
      await study("ann", "椅", changes);
      await fetchCards();
      await visitLists();
      expect(await kanji()).toBe("日人");
    });

    it("of one account are not added to the lists of another", async () => {
      await study("ann", "椅");
      await start(platform);
      openLists(true);
      setUser("ann");
      await pass(30_000);
      expect(await kanji()).toBe("日人椅");
      h.app = null;
      setUser("ben");
      await pass(30_000);
      expect(await kanji()).toBe("日人");
    });
  });

  /** A card that this device moved to a built-in list's fixed id, without a word to the cloud. */
  async function leaveCardInOldList() {
    const { db: cloud } = h.clouds.ann;
    const [{ id }] = await cloud.getAllAsync("SELECT id FROM srs_cards");
    const list = "default-jlpt-n5-words";
    await h.device.runAsync(
      "INSERT INTO lists (id, name, is_default, created_at, updated_at) VALUES (?, 'x', 1, '', '')",
      [list],
    );
    await h.device.runAsync("UPDATE srs_cards SET list_id = ? WHERE id = ?", [list, id]);
    await cloud.runAsync("PRAGMA foreign_keys = OFF");
    await cloud.runAsync("UPDATE srs_cards SET list_id = 'old' WHERE id = ?", [id]);
    await h.device.runAsync("DELETE FROM sync_meta WHERE key = 'cards_moved_in_cloud'");
    const listOf = async (db: WrappedUserDb) =>
      (await db.getAllAsync<any>("SELECT list_id FROM srs_cards WHERE id = ?", [id]))[0]?.list_id;
    return { list, listOf };
  }

  describe("with a request that the cloud never answers", () => {
    /** The next request like this one is not answered. */
    let ignored: RegExp | null;
    let unanswered: string;
    beforeEach(async () => {
      ignored = null;
      const { createTursoClient } =
        await vi.importActual<typeof import("@/db/turso-client")>("@/db/turso-client");
      const { ann } = h.clouds;
      const access = { jwt: "token", url: "libsql://ann" };
      ann.client = createTursoClient(access, async () => access);
      h.toCloud = async (request, init) => {
        const body = await request.text();
        await new Promise((resolve) => setTimeout(resolve, 20));
        if (!ignored?.test(body)) return answerOverHttp(ann.raw, body);
        ignored = null;
        unanswered = body;
        return new Promise((_, reject) =>
          init?.signal?.addEventListener("abort", () => reject(new DOMException("", "AbortError"))),
        );
      };
    });

    /** Begin a sync that has rows to take and to send, and stays at `request`. */
    async function stopAt(request: RegExp, asked: boolean) {
      await start(platform);
      setUser("ann");
      await pass(20_000);
      await add(h.clouds.ann.db, "ann");
      await h.clouds.ann.db.runAsync(
        "INSERT OR REPLACE INTO sync_meta (key, value) VALUES ('push_version', '9')",
      );
      await edit("ann");
      ignored = request;
      void h.app.sync.triggerSync(asked);
      await pass(1_000);
      expect(ignored).toBeNull();
    }
    const points = {
      "at the first read": /push_version'\) AS version/,
      "while downloading": /SELECT id, [^"]* FROM lists WHERE/,
      "while sending": /INSERT OR IGNORE INTO lists/,
    };

    it.each(Object.entries(points))(
      "says so %s, and lets an import or a restore begin",
      async (_, request) => {
        await stopAt(request, true);
        const work = vi.fn(async () => {});
        void h.app.sync.withoutSync(work);
        await pass(100_000);
        expect(work).not.toHaveBeenCalled();
        await pass(25_000);
        expect(work).toHaveBeenCalled();
        expect(h.app.sync).toMatchObject({
          syncStatus: "error",
          lastError: expect.stringContaining("did not answer in time"),
        });
        await pass(60_000);
        expect(h.app.sync).toMatchObject({ syncStatus: "idle", lastError: null });
        expect(await rows(h.device)).toEqual(await rows(h.clouds.ann.db));
      },
    );

    it("goes on with a sync and a hard sync that the user asked for meanwhile", async () => {
      h.hardSync = true;
      await stopAt(points["while sending"], false);
      const asked = vi.fn();
      void h.app.sync.triggerSync(true).then(asked);
      replace["a hard sync"]();
      await pass(150_000);
      expect(asked).toHaveBeenCalledWith(expect.objectContaining({ ok: true }));
      expect(h.closed).toBe(1);
      expect(h.alerts).toEqual([]);
      expect(await rows(h.device)).toEqual(await rows(h.clouds.ann.db));
    });

    it.each([
      ["looking for the cards", /DISTINCT list_id FROM practice_sessions/],
      ["moving them", /UPDATE srs_cards SET list_id/],
    ])("clears nothing if cards of old lists wait at %s, and then lets it be", async (_, at) => {
      await start(platform);
      setUser("ann");
      await pass(20_000);
      const { list, listOf } = await leaveCardInOldList();
      const before = await rows(h.device);
      ignored = at;
      replace["the cloud's data"]();
      // The limit for all of it, which is shorter than that of the request.
      await pass(13_000);
      expect(ignored).toBeNull();
      expect(h.alerts).toEqual([expect.stringMatching(/was cleared.* did not answer in time/)]);
      expect(await rows(h.device)).toEqual(before);
      replace["the cloud's data"]();
      await pass(8_000);
      expect(h.alerts).toHaveLength(1);
      expect([await listOf(h.device), await listOf(h.clouds.ann.db)]).toEqual([list, list]);
      const after = await rows(h.device);
      // It arrives after all, and then the request reaches its own limit.
      answerOverHttp(h.clouds.ann.raw, unanswered);
      await pass(150_000);
      expect([await listOf(h.device), await listOf(h.clouds.ann.db)]).toEqual([list, list]);
      expect(await rows(h.device)).toEqual(after);
      expect(h.alerts).toHaveLength(1);
      expect(h.app.sync).toMatchObject({ syncStatus: "idle", lastError: null });
    });

    it("goes on with deleting the account", async () => {
      h.deleteAccount = async () => setUser(null);
      await stopAt(points["while sending"], false);
      await deleteAccount();
      expect(h.user).toBe("ann");
      await pass(130_000);
      expect(h.user).toBeNull();
      expect(await rows(h.device)).toEqual([]);
    });
  });

  describe("with a token that has expired", () => {
    /** The token expires as the next request like this one arrives. */
    let expiresAt: RegExp | null;
    let failures: number;
    const expire = () => (h.token += "+");
    beforeEach(async () => {
      expiresAt = null;
      failures = 0;
      const { ann } = h.clouds;
      ann.connect = (
        await vi.importActual<typeof import("@/db/turso-client")>("@/db/turso-client")
      ).createTursoClient;
      h.toCloud = async (request) => {
        const body = await request.text();
        await new Promise((resolve) => setTimeout(resolve, 20));
        if (expiresAt?.test(body)) {
          expiresAt = null;
          expire();
        }
        if (request.headers.get("authorization") === `Bearer ${h.token}`)
          return answerOverHttp(ann.raw, body);
        return new Response('{"error":"Unauthorized: `The JWT has expired`"}', { status: 401 });
      };
    });

    async function open() {
      await start(platform);
      setUser("ann");
      failures += await announced(20);
    }
    /** Nobody was told of anything, and both sides have all there is. */
    async function expectAllSynced(names: string[], tokensAsked: number) {
      expect([failures, h.alerts, h.questions]).toEqual([0, [], []]);
      expect(h.app.sync).toMatchObject({ syncStatus: "idle", lastError: null, isDirty: false });
      expect(h.tokensAsked).toBe(tokensAsked);
      expect(JSON.parse(h.storage.get("turso_token_ann")!)).toEqual({
        jwt: h.token,
        url: "libsql://ann",
      });
      expect(await rows(h.device)).toEqual(expect.arrayContaining(inAll(names)));
      expect(await rows(h.device)).toEqual(await rows(h.clouds.ann.db));
    }

    it.each([
      ["after the app was closed for long", null],
      ["while it sets up the server", /CREATE TABLE/],
    ])("gets another at the first sync (%s)", async (_, request) => {
      const jwt = request ? h.token : "of last month";
      h.storage.set("turso_token_ann", JSON.stringify({ jwt, url: "libsql://ann" }));
      expiresAt = request;
      await setDataOwner(h.device, "ann");
      const name = await add(h.device, "ann");
      await open();
      expect(expiresAt).toBeNull();
      await expectAllSynced([name], 1);
    });

    it("leaves quietly if another account is signed in by the time a session token comes", async () => {
      await open();
      const before = await rows(h.clouds.ben.db);
      expire();
      const requests: (() => void)[] = [];
      h.getToken = () => new Promise((resolve) => requests.push(() => resolve(currentToken())));
      await edit("ann");
      while (!requests[0]) await pass(1);
      setUser(null);
      await pass(3_000);
      h.getToken = currentToken;
      setUser("ben");
      requests.forEach((answer) => answer());
      failures += await announced(60);
      expect([failures, h.alerts]).toEqual([0, []]);
      const databaseOf = (user: string) => JSON.parse(h.storage.get(`turso_token_${user}`)!).url;
      expect([databaseOf("ann"), databaseOf("ben")]).toEqual(["libsql://ann", "libsql://ben"]);
      expect(await rows(h.clouds.ben.db)).toEqual(before);
      expect(await rows(h.device)).toEqual(before);
      expect(await foreign(h.clouds.ann.db, "ann")).toEqual([]);
    });

    it("gets another each week while the app stays open", async () => {
      await open();
      const names: string[] = [];
      for (let week = 0; week < 3; week++) {
        expire();
        names.push(await add(h.clouds.ann.db, "ann"));
        await h.clouds.ann.db.runAsync(
          "INSERT OR REPLACE INTO sync_meta (key, value) VALUES ('push_version', ?)",
          [String(100 * (week + 1))],
        );
        names.push(await edit("ann"));
        failures += await announced(700);
      }
      await expectAllSynced(names, 4);
    });

    it.each([
      ["at the first read", /push_version'\) AS version/],
      ["while comparing", /FROM lists[^"]*GROUP BY/],
      ["while downloading", /SELECT id, [^"]* FROM lists WHERE/],
      ["while sending", /INSERT OR IGNORE INTO lists/],
      ["while sending a text", /UPDATE books SET raw_content/],
    ])("goes on with a sync if that happens %s", async (_, request) => {
      await open();
      const theirs = await add(h.clouds.ann.db, "ann");
      await h.clouds.ann.db.runAsync(
        "INSERT OR REPLACE INTO sync_meta (key, value) VALUES ('push_version', '9')",
      );
      const ours = await edit("ann");
      expiresAt = request;
      void h.app.sync.triggerSync(true);
      failures += await announced(20);
      expect(expiresAt).toBeNull();
      await expectAllSynced([theirs, ours], 2);
      const text = "SELECT raw_content FROM books WHERE id = ?";
      expect(await h.clouds.ann.db.getFirstAsync(text, [ours])).toEqual({ raw_content: "text" });
      expect(await h.device.getFirstAsync(text, [theirs])).toEqual({ raw_content: "text" });
    });

    it("gets another for a hard sync", async () => {
      h.hardSync = true;
      await open();
      const name = await edit("ann");
      expire();
      replace["a hard sync"]();
      failures += await announced(20);
      expect(h.closed).toBe(1);
      await expectAllSynced([name], 2);
    });

    it.each([
      ["before", null],
      ["while the cloud is emptied", /DELETE FROM lists/],
      ["just after that", /SELECT 1 FROM lists LIMIT 1/],
    ])("gets another to delete the account (%s)", async (_, request) => {
      h.deleteAccount = async () => setUser(null);
      await open();
      if (request) expiresAt = request;
      else expire();
      await deleteAccount();
      expect([h.user, expiresAt, h.alerts]).toEqual([null, null, [DELETED]]);
      expect(await rows(h.device)).toEqual([]);
      expect(await rows(h.clouds.ann.db)).toEqual([]);
      expect(h.tokensAsked).toBe(2);
    });

    it("says nothing while there is no way to get another, and goes on at once then", async () => {
      await open();
      expire();
      h.offline = true;
      const name = await edit("ann");
      failures += await announced(300);
      expect(h.app.sync.isDirty).toBe(true);
      h.offline = false;
      failures += await announced(35);
      await expectAllSynced([name], 2);
    });

    it("says once that there were too many requests, and goes on by itself", async () => {
      await open();
      expire();
      h.tokenStatus = 429;
      const name = await edit("ann");
      expect(await announced(120)).toBe(1);
      expect(h.app.sync).toMatchObject({
        isDirty: true,
        lastError: "There were too many requests. Please try again in a few minutes.",
      });
      h.tokenStatus = 200;
      const { tokensAsked } = h;
      await pass(100_000);
      await expectAllSynced([name], tokensAsked + 1);
    });
  });

  it("clears nothing at a first sign-in that the cloud does not answer", async () => {
    await start(platform);
    const name = await edit("ann");
    h.tokenStatus = 500;
    setUser("ann");
    await pass(3_000);
    h.choice.onChoice("use-cloud");
    await pass(20_000);
    expect(await rows(h.device)).toEqual(inAll([name]));
    expect(h.choice.visible).toBe(true);
    expect(h.choice.error).toMatch(/500/);
    h.tokenStatus = 200;
    h.choice.onChoice("use-cloud");
    await pass(60_000);
    expect(await rows(h.device)).toEqual(await rows(h.clouds.ann.db));
  });

  it("asks again at a first sign-in that the cloud never answers", async () => {
    await start(platform);
    const name = await edit("ann");
    setUser("ann");
    await pass(3_000);
    holdAnswer(1);
    h.choice.onChoice("use-cloud");
    await pass(20_000);
    expect(await rows(h.device)).toEqual(inAll([name]));
    expect(h.choice.visible).toBe(true);
    expect(h.choice.error).toMatch(/connection/);
  });

  it("answers a sync that waited for one whose own request for a token failed", async () => {
    await start(platform);
    setUser("ann");
    await pass(20_000);
    setUser(null);
    await pass(100);
    h.storage.clear();
    const requests: ((token: Promise<string>) => void)[] = [];
    h.getToken = () => new Promise((resolve) => requests.push(resolve));
    setUser("ann");
    while (!requests[0]) await pass(1);
    void h.app.sync.triggerSync();
    while (!requests[1]) await pass(1);
    let answer: unknown;
    void h.app.sync.triggerSync().then((result: unknown) => (answer = result));
    h.getToken = currentToken;
    requests[0](Promise.resolve(sessionTokenOf("ann")));
    await pass(500);
    requests[1](Promise.reject(new Error("no such session")));
    await pass(8_000);
    expect(answer).toMatchObject({ ok: true });
  });

  it("ignores an answer given after its account has left", async () => {
    await start(platform);
    setUser("ann");
    await pass(20_000);
    h.answer = null;
    setUser("ben");
    await pass(3_000);
    setUser("ann");
    await pass(3_000);
    h.reply!(false);
    await pass(3_000);
    expect(h.user).toBe("ann");
  });

  it("fills the stores afresh, though the new account has nothing in the cloud", async () => {
    await h.clouds.ben.db.runAsync("DELETE FROM lists");
    await start(platform);
    setUser("ann");
    await pass(20_000);
    h.answer = null;
    setUser("ben");
    await pass(3_000);
    h.hydrated = [];
    h.reply!(true);
    await pass(200);
    expect(h.app.db).toBeTruthy();
    expect(h.hydrated).toContain(h.app.db);
  });

  it("fills the stores afresh, though what a reset had put aside cannot be deleted", async () => {
    await h.clouds.ben.db.runAsync("DELETE FROM lists");
    await start(platform);
    setUser("ann");
    await pass(20_000);
    h.answer = null;
    setUser("ben");
    await pass(3_000);
    const { recovery } = await import("@/db/phone-recovery");
    const forget = vi.fn(() => {
      throw new Error("no");
    });
    const { phone } = recovery;
    recovery.phone = { ...phone!, forget };
    h.hydrated = [];
    h.reply!(true);
    await pass(200);
    expect(h.app.db).toBeTruthy();
    expect(h.hydrated).toContain(h.app.db);
    expect(forget).toHaveBeenCalledOnce();
    recovery.phone = phone;
  });

  it("asks again if declining cannot sign out", async () => {
    await start(platform);
    setUser("ann");
    await pass(20_000);
    Object.assign(h, { answer: null, failSignOut: true });
    setUser("ben");
    await pass(3_000);
    h.reply!(false);
    await pass(3_000);
    expect(h.questions).toEqual([
      expect.not.stringContaining("no answer"),
      expect.stringContaining("no answer from the server"),
    ]);
    expect(h.app.db).toBeNull();
  });

  it("asks again if declining waits for the sign-in service without end", async () => {
    await start(platform);
    setUser("ann");
    await pass(20_000);
    Object.assign(h, { answer: null, signOutHangs: true });
    setUser("ben");
    await pass(3_000);
    h.reply!(false);
    await pass(5_000);
    expect(h.app.sync.answering).toBe("sign-out");
    await pass(10_000);
    expect(h.questions[1]).toMatch(/Could not sign out/);
    expect([h.app.sync.answering, h.app.sync.needsReconciliation]).toEqual([null, true]);
    h.signOutHangs = false;
    h.reply!(false);
    await pass(3_000);
    expect(h.user).toBeNull();
  });

  it("does not record the next account as owner if the last one returns during the wipe", async () => {
    await start(platform);
    setUser("ann");
    await pass(20_000);
    h.answer = null;
    setUser("ben");
    await pass(3_000);
    h.reply!(true);
    await pass(3);
    h.answer = true;
    setUser("ann");
    await pass(3_000);
    expect(await getDataOwner(h.device)).toBe("ann");
    await edit("ann");
    await pass(60_000);
    expect(h.app.sync.lastError).toBeNull();
    expect(await rows(h.device)).toEqual(await rows(h.clouds.ann.db));
  });

  it("has a first sign-in's data deleted only if the user says so twice", async () => {
    await start(platform);
    const name = await add(h.device, "ann");
    setUser("ann");
    await pass(3_000);
    fireEvent.click(screen.getByRole("button", { name: "Use Cloud Data" }));
    await pass(3_000);
    screen.getByText(/on this device are deleted/);
    expect(await rows(h.device)).toEqual(inAll([name]));
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.queryByText(/on this device are deleted/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Merge" }));
    await pass(60_000);
    expect(h.choice.visible).toBe(false);
    expect(h.questions).toEqual([]);
    expect(await rows(h.clouds.ann.db)).toEqual(expect.arrayContaining(inAll([name])));
  });

  describe("with an account that is not confirmed yet", () => {
    const owner = () => getDataOwner(h.device);
    const expectNothingAsked = () => {
      expect(h.choice.visible).toBe(false);
      expect(h.questions).toEqual([]);
    };

    it.each([
      ["nobody's", null],
      ["another account's", "ben"],
    ])("asks nothing about data that is %s, and has it on the screens", async (_, whose) => {
      if (whose) await setDataOwner(h.device, whose);
      const name = await add(h.device, "ben");
      Object.assign(h, { user: "ann", isConfirmed: false, downloads: 0 });
      await start(platform);
      await pass(60_000);
      expectNothingAsked();
      expect(h.app.sync.syncStatus).toBe("disabled");
      expect(h.downloads).toBe(1);
      expect(await owner()).toBe(whose);
      expect(h.tokensAsked).toBe(0);
      expect(h.app.db).toBeTruthy();
      expect(await rows(h.device)).toEqual(inAll([name]));

      // It turns out that nobody is signed in.
      const later = await edit("ben");
      setUser(null);
      await pass(3_000);
      expectNothingAsked();
      expect(await owner()).toBe(whose);
      expect(h.app.db).toBeTruthy();
      expect(await rows(h.device)).toEqual(inAll([name, later]));
      expect(await foreign(h.clouds.ann.db, "ann")).toEqual([]);
    });

    it("asks once the server has answered, and only once", async () => {
      await start(platform);
      const name = await add(h.device, "ann");
      setUser("ann", false);
      await pass(20_000);
      expectNothingAsked();
      const later = await edit("ann");
      const { mounts } = h;
      setUser("ann");
      await pass(3_000);
      expect(h.choice.visible).toBe(true);
      expect(h.app.db).toBeNull();
      expect(h.mounts).toBe(mounts + 1);
      // The question stays whatever becomes of the connection.
      setUser("ann", false);
      await pass(3_000);
      expect(h.choice.visible).toBe(true);
      expect(h.app.db).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Merge" }));
      await pass(60_000);
      expect(await rows(h.clouds.ann.db)).toEqual(expect.arrayContaining(inAll([name, later])));

      cleanup();
      await pass(5_000);
      vi.resetModules();
      Object.assign(h, { app: null, choice: { visible: false }, onUser: new Set() });
      await start(platform);
      for (const isConfirmed of [false, true]) {
        setUser("ann", isConfirmed);
        await pass(3_000);
        expectNothingAsked();
        expect(h.app.db).toBeTruthy();
        expect(await rows(h.device)).toEqual(expect.arrayContaining(inAll([name, later])));
      }
    });

    it("asks before it clears another account's data, once the server has answered", async () => {
      await setDataOwner(h.device, "ben");
      const name = await add(h.device, "ben");
      await start(platform);
      h.answer = null;
      setUser("ann", false);
      await pass(20_000);
      expectNothingAsked();
      setUser("ann");
      await pass(3_000);
      expect(h.questions).toEqual([expect.stringContaining("different account")]);
      expect(h.app.db).toBeNull();
      expect(await rows(h.device)).toEqual(inAll([name]));
      h.reply!(true);
      await pass(60_000);
      expect(await owner()).toBe("ann");
      expect(await foreign(h.device, "ann")).toEqual([]);
    });

    it("lets the known owner go on without a connection, and sync when it is back", async () => {
      await setDataOwner(h.device, "ann");
      const name = await add(h.device, "ann");
      h.offline = true;
      Object.assign(h, { user: "ann", isConfirmed: false });
      await start(platform);
      await pass(20_000);
      expectNothingAsked();
      expect(h.app.db).toBeTruthy();
      expect(await rows(h.device)).toEqual(inAll([name]));
      const later = await edit("ann");
      const { mounts } = h;
      h.offline = false;
      await pass(60_000);
      expect(await rows(h.clouds.ann.db)).toEqual(expect.arrayContaining(inAll([name, later])));
      setUser("ann");
      await pass(3_000);
      expectNothingAsked();
      expect(h.mounts).toBe(mounts);
      expect(await rows(h.clouds.ann.db)).toEqual(expect.arrayContaining(inAll([name, later])));
    });

    it("does not sync if the user asks for it, and does so by itself once it can", async () => {
      await start(platform);
      setUser("ann", false);
      await pass(3_000);
      void h.app.sync.triggerSync(true);
      await pass(3_000);
      expect(h.app.sync).toMatchObject({ syncStatus: "disabled", lastError: null });
      expect(h.tokensAsked).toBe(0);
      setUser("ann");
      await pass(20_000);
      expect(h.app.sync).toMatchObject({ syncStatus: "idle", lastError: null });
      expect(h.app.sync.lastSyncAt).toBeTruthy();
      expect(await owner()).toBe("ann");
    });
  });

  describe("on a device from another instance of the sign-in service", () => {
    // `built_in_lists` has only what a sync writes there from `lists`.
    const MUTABLE = MUTABLE_TABLES.filter(({ name }) => name !== "built_in_lists");
    const SYNCED = [...MUTABLE, ...CLOUD_APPEND_TABLES];
    const OLD = "2026-01-05T10:00:00.000Z";
    const LATER = "2026-01-06T10:00:00.000Z";
    let nodes = 0;

    /** One row, with something in each column that must have a value. */
    async function insert(table: string, values: Record<string, unknown>) {
      const columns = await (h.device as WrappedUserDb).getAllAsync<{
        name: string;
        type: string;
        notnull: number;
        dflt_value: string | null;
      }>(`PRAGMA table_info(${table})`);
      const row: Record<string, unknown> = {};
      for (const { name, type, notnull, dflt_value } of columns)
        if (name in values) row[name] = values[name];
        else if (notnull && dflt_value === null) row[name] = type === "TEXT" ? "x" : 0;
      await h.device.runAsync(
        `INSERT INTO ${table} (${Object.keys(row)}) VALUES (${Object.keys(row).map(() => "?")})`,
        Object.values(row),
      );
    }
    /** A row in each table that syncs, and progress in a built-in list. */
    async function fill(id: string, at: string) {
      const dates = { created_at: at, updated_at: at, started_at: at, added_at: at };
      const own: Record<string, object> = {
        list_entries: { list_id: id },
        srs_cards: { list_id: id },
        books: { saved: 1, raw_content: `text of ${id}` },
        user_kanji_notes: { literal: id },
        furigana_pins: { book_id: id },
        confusion_pairs: { kanji_literal_a: id, kanji_literal_b: id },
        course_progress: { node: ++nodes },
      };
      await h.device.runAsync(
        "INSERT OR IGNORE INTO lists (id, name, is_default, created_at, updated_at) VALUES ('default-x', 'x', 1, '', '')",
      );
      for (const { name } of SYNCED) await insert(name, { id, ...dates, ...own[name] });
      await insert("srs_cards", { id: `${id} built in`, list_id: "default-x", reps: 1, ...dates });
    }
    /** What syncs of a device, or all that a cloud has, each with its version and state. */
    async function held(db: WrappedUserDb, isCloud = false) {
      const found: string[] = [];
      for (const table of SYNCED) {
        // Every book of the user's, or one that should have been sent and is not would pass.
        const sent = table.name === "books" ? "is_default = 0" : "";
        const filter = "pushFilter" in table && !isCloud ? sent || table.pushFilter : "1";
        const deleted =
          "deleted_at" in ((await db.getFirstAsync<any>(`SELECT * FROM ${table.name}`)) ?? {});
        const rows = await db.getAllAsync<{ row: string }>(
          `SELECT '${table.name} ' || ${table.pk} || ' ' || ${table.timestampCol}
             || ${deleted ? "IIF(deleted_at IS NULL, '', ' deleted')" : "''"} AS row
           FROM ${table.name} WHERE ${filter}`,
        );
        found.push(...rows.map(({ row }) => row));
      }
      return found.sort();
    }
    const setInstance = (host: string) =>
      vi.stubEnv("EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY", `pk_live_${btoa(`${host}$`)}`);
    async function restart() {
      cleanup();
      await pass(5_000);
      vi.resetModules();
      Object.assign(h, {
        app: null,
        choice: { visible: false },
        questions: [],
        onUser: new Set(),
        user: null,
      });
      await start(platform);
    }
    /** The update that brings the new instance. No build before it noted which one it had. */
    async function update() {
      cleanup();
      await pass(5_000);
      await h.device.runAsync(
        "UPDATE sync_meta SET value = replace(value, '@old.example', '') WHERE key = 'data_owner'",
      );
      setInstance("new.example");
      await restart();
    }
    async function signIn(user: string) {
      setUser(user);
      await pass(3_000);
      expect(h.questions).toEqual([]);
      expect(h.choice.visible).toBe(true);
      fireEvent.click(screen.getByRole("button", { name: "Merge" }));
      await pass(60_000);
      expect(h.choice.visible).toBe(false);
      expect(h.app.sync).toMatchObject({ syncStatus: "idle", lastError: null, isDirty: false });
      expect(h.alerts).toEqual([]);
    }

    beforeEach(async () => {
      // As a new account's is: without a table.
      openCloud("new-ann", createSyncServer());
      openCloud("new-ben", createSyncServer());
      setInstance("old.example");
      await setDataOwner(h.device, "ann");
      await fill("sent", OLD);
      await start(platform);
      setUser("ann");
      await pass(20_000);
      expect(await held(h.clouds.ann.db, true)).toEqual(await held(h.device));
    });

    /** Notes about the old cloud that would hide, hold back or delete rows, were they still heeded. */
    async function noteWhatHurts() {
      const later = new Date(Date.now() + 60_000).toISOString();
      for (const [key, value] of Object.entries({
        last_pushed_at: later,
        last_pulled_at: later,
        last_sync_completed_at: new Date().toISOString(),
        compared_at: new Date().toISOString(),
        compared_at_version: "0",
        last_seen_push_version: "0",
        sent_until: later,
        refused_rows: JSON.stringify(SYNCED.map(({ name }) => `push ${name} sent ${OLD}`)),
        losing_pairs: JSON.stringify(["sent"]),
        sync_paused_until: String(Date.now() + 5 * 60_000),
        cards_moved_in_cloud: "1",
        sessions_cleared_here: later,
        sessions_cleared_until: later,
      }))
        await h.device.runAsync("INSERT OR REPLACE INTO sync_meta (key, value) VALUES (?, ?)", [
          key,
          value,
        ]);
    }

    it.each(["signed in", "signed out", "signed in and offline"])(
      "sends all there is to the new account's cloud if it was %s",
      async (state) => {
        if (state === "signed out") setUser(null);
        if (state === "signed in and offline") h.offline = true;
        await pass(3_000);
        await fill("unsent", new Date().toISOString());
        await fill("deleted", OLD);
        for (const { name } of MUTABLE)
          await h.device.runAsync(
            `UPDATE ${name} SET deleted_at = updated_at WHERE ${name === "user_kanji_notes" ? "literal" : "id"} = 'deleted'`,
          );
        await insert("books", { id: "removed", saved: 0, created_at: OLD, updated_at: OLD });
        await h.device.runAsync(
          "INSERT INTO sync_meta (key, value) VALUES ('removed_book:removed', '1')",
        );
        await noteWhatHurts();
        await update();
        expect(h.app.db).toBeTruthy();
        await fill("after", new Date().toISOString());
        const marked = await add(h.device, "ann");
        h.offline = false;
        const before = await held(h.device);
        expect(before).toContain(`books removed ${OLD}`);
        for (const id of ["sent", "unsent", "deleted", "after"])
          for (const { name } of SYNCED)
            expect(before.some((row) => row.startsWith(`${name} ${id} `))).toBe(true);

        await signIn("new-ann");
        const { db } = h.clouds["new-ann"];
        expect(await held(h.device)).toEqual(before);
        expect(await held(db, true)).toEqual(before);
        const textless = "SELECT id FROM books WHERE raw_content IS NULL ORDER BY id";
        expect(await db.getAllAsync(textless)).toEqual([{ id: "deleted" }, { id: "removed" }]);
        expect(await marks()).toContain(marked);
        expect(await getDataOwner(h.device)).toBe("new-ann");
        // It is an ordinary device of that account from now on.
        const edited = await edit("ann");
        await pass(60_000);
        expect(await rows(db)).toEqual(expect.arrayContaining(inAll([edited])));
      },
    );

    const starter = { id: "default-yume-juuya", is_default: 1, created_at: OLD, updated_at: LATER };
    const deleted = { id: "left", deleted_at: OLD };
    it.each<[string, Record<string, unknown>?]>([
      ["furigana_pins"],
      ["confusion_pairs"],
      ["course_progress"],
      ["practice_sessions"],
      ["practice_events"],
      ["confusion_events"],
      ["game_scores"],
      ["books", starter],
      ["books", deleted],
      ["lists", deleted],
      ["lists", { id: "default-x", is_default: 1, study_position: 40 }],
      ["user_kanji_notes", { literal: "水", deleted_at: OLD }],
    ])("asks before it gives rows of %s alone to the next account (%o)", async (kept, row) => {
      const tables = [...SYNCED, ...LOCAL_APPEND_TABLES, { name: "review_marks" }].reverse();
      for (const { name } of tables) await h.device.runAsync(`DELETE FROM ${name}`);
      await insert(kept, row ?? { id: "left" });
      await update();
      setUser("new-ben");
      await pass(3_000);
      expect([h.questions, h.choice.visible]).toEqual([[], true]);
      fireEvent.click(screen.getByRole("button", { name: "Use Cloud Data" }));
      await pass(1_000);
      fireEvent.click(screen.getByRole("button", { name: "Delete and Use Cloud Data" }));
      await pass(60_000);
      expect(await getDataOwner(h.device)).toBe("new-ben");
      expect(await h.device.getAllAsync(`SELECT 1 FROM ${kept}`)).toEqual([]);
      expect(await h.clouds["new-ben"].db.getAllAsync("SELECT 1 FROM practice_sessions")).toEqual(
        [],
      );
    });

    it("asks nothing if nobody left anything, and syncs from then on", async () => {
      for (const { name } of [...SYNCED, { name: "review_marks" }].reverse())
        await h.device.runAsync(`DELETE FROM ${name}`);
      // As the app made them, and nobody has touched them.
      const untouched = { created_at: OLD, updated_at: UNTOUCHED_DATE, is_default: 1 };
      await insert("lists", { id: "default-x", ...untouched });
      await insert("books", { id: "default-yume-juuya", ...untouched });
      await noteWhatHurts();
      await update();
      setUser("new-ann");
      await pass(20_000);
      expect([h.questions, h.choice.visible]).toEqual([[], false]);
      const name = await edit("ann");
      await pass(60_000);
      expect(await rows(h.clouds["new-ann"].db)).toEqual(inAll([name]));
    });

    it("sends a book that was removed and deleted before the first sync got through", async () => {
      await update();
      setUser("new-ann");
      await pass(3_000);
      h.offline = true;
      fireEvent.click(screen.getByRole("button", { name: "Merge" }));
      await pass(3_000);
      const db = h.app.db as WrappedUserDb;
      for (const work of [
        setBookSaved(db, "sent", 0),
        softDelete(db, "books", "id = ?", ["sent"]),
      ]) {
        await pass(1_000);
        await work;
      }
      h.app.sync.markDirty();
      h.offline = false;
      await pass(60_000);
      const cloud = h.clouds["new-ann"].db;
      expect(
        await cloud.getAllAsync(
          "SELECT saved, deleted_at IS NOT NULL AS deleted FROM books WHERE id = 'sent'",
        ),
      ).toEqual([{ saved: 0, deleted: 1 }]);
    });

    it.each(["edited", "looked at"])(
      "has a second device double nothing if the one %s last signs in first",
      async (which) => {
        for (const id of ["x", "y"])
          await insert("books", {
            ...{ id, saved: 1, raw_content: "text" },
            ...{ created_at: new Date().toISOString(), updated_at: new Date().toISOString() },
          });
        void h.app.sync.triggerSync(true);
        await pass(20_000);
        const first = { device: h.device, driver: h.driver };
        setUser(null);
        cleanup();
        await pass(5_000);
        await takeNewDevice();
        const second = { device: h.device, driver: h.driver };
        await restart();
        setUser("ann");
        await pass(60_000);
        expect(await held(second.device)).toEqual(await held(first.device));
        const name = (id: string, to: string) =>
          h.device.runAsync("UPDATE lists SET name = ?, updated_at = ? WHERE id = ?", [
            to,
            new Date().toISOString(),
            id,
          ]);
        // Each goes on alone, and has heard nothing of the other when it is updated.
        h.offline = true;
        await name("sent", "older");
        await fill("second", new Date().toISOString());
        await insert("list_entries", {
          id: "word 2",
          list_id: "sent",
          entry_id: 7,
          updated_at: OLD,
        });
        await pass(1_000);
        Object.assign(h, first);
        await name("sent", "newer");
        await fill("first", new Date().toISOString());
        await insert("list_entries", {
          id: "word 1",
          list_id: "sent",
          entry_id: 7,
          updated_at: OLD,
        });
        const db = h.device as WrappedUserDb;
        for (const id of ["x", "y"])
          expect(await db.getFirstAsync("SELECT saved FROM books WHERE id = ?", [id])).toEqual({
            saved: 1,
          });
        for (const id of ["x", "y"]) await setBookSaved(db, id, 0);
        await softDelete(db, "books", "id = ?", ["y"]);
        h.offline = false;

        const order = which === "edited" ? [first, second] : [second, first];
        for (const device of order) {
          cleanup();
          await pass(5_000);
          Object.assign(h, device);
          await update();
          await signIn("new-ann");
        }
        // The first one hears of what the second one had.
        cleanup();
        await pass(5_000);
        Object.assign(h, order[0]);
        await restart();
        setUser("new-ann");
        await pass(60_000);
        expect(h.questions).toEqual([]);
        const all = await held(first.device);
        expect(await held(second.device)).toEqual(all);
        expect(await held(h.clouds["new-ann"].db, true)).toEqual(all);
        const versions = SYNCED.flatMap(({ name }) =>
          ["sent", "first", "second"].map((id) => {
            const rows = all.filter((row) => row.startsWith(`${name} ${id} 2`));
            return `${name} ${id}: ${rows.length}`;
          }),
        );
        expect(versions.filter((row) => !row.endsWith(": 1"))).toEqual([]);
        for (const { device } of [first, second]) {
          expect(await device.getFirstAsync("SELECT name FROM lists WHERE id = 'sent'")).toEqual({
            name: "newer",
          });
          expect(
            await device.getAllAsync(
              "SELECT id, saved, deleted_at IS NOT NULL AS deleted FROM books WHERE id IN ('x', 'y')",
            ),
          ).toEqual([
            { id: "x", saved: 0, deleted: 0 },
            { id: "y", saved: 0, deleted: 1 },
          ]);
          // The word that both had added is one.
          expect(
            await device.getAllAsync(
              "SELECT entry_id FROM list_entries WHERE entry_id = 7 AND deleted_at IS NULL",
            ),
          ).toHaveLength(1);
        }
      },
    );

    /** Another device that has all the first one had, as it was then. */
    const secondDevice = async () => {
      const first = { device: h.device, driver: h.driver };
      setUser(null);
      cleanup();
      await pass(5_000);
      await takeNewDevice();
      await restart();
      setUser("ann");
      await pass(60_000);
      const second = { device: h.device, driver: h.driver };
      expect(await held(second.device)).toEqual(await held(first.device));
      return { first, second };
    };
    type Device = Awaited<ReturnType<typeof secondDevice>>["first"];
    /** Go on with this device, which is still that of the instance before or is not. */
    async function takeUp(device: Device, isUpdated = false) {
      cleanup();
      await pass(5_000);
      Object.assign(h, device);
      if (isUpdated) await restart();
      else await update();
    }
    const textIn = async (db: WrappedUserDb) =>
      (
        await db.getFirstAsync<{ raw_content: string | null }>(
          "SELECT raw_content FROM books WHERE id = 'sent' AND deleted_at IS NULL",
        )
      )?.raw_content;

    it.each(["with the text", "without it"])(
      "keeps the text of a book that one device never got, if the one %s signs in first",
      async (which) => {
        const { first, second } = await secondDevice();
        await second.device.runAsync("UPDATE books SET raw_content = NULL WHERE id = 'sent'");
        const order = which === "with the text" ? [first, second] : [second, first];
        for (const device of order) {
          await takeUp(device);
          await signIn("new-ann");
        }
        expect(await textIn(h.clouds["new-ann"].db)).toBe("text of sent");
        for (const device of [second, first]) {
          await takeUp(device, true);
          setUser("new-ann");
          await pass(60_000);
          expect(h.questions).toEqual([]);
          expect(await textIn(device.device)).toBe("text of sent");
        }
      },
    );

    it("does not bring back what was deleted before a second device signed in a week later", async () => {
      const { first, second } = await secondDevice();
      await takeUp(first);
      await signIn("new-ann");
      const db = h.app.db as WrappedUserDb;
      for (const { name } of MUTABLE) {
        const key = name === "user_kanji_notes" ? "literal" : "id";
        const deletion = softDelete(db, name, `${key} = ?`, ["sent"]);
        await pass(100);
        await deletion;
      }
      h.app.sync.markDirty();
      await pass(60_000);
      const left = await held(first.device);
      expect(left.filter((row) => / sent .* deleted$/.test(row))).toHaveLength(MUTABLE.length);
      cleanup();
      await pass(5_000);
      vi.setSystemTime(Date.now() + 7 * 24 * 60 * 60_000);

      await takeUp(second);
      await signIn("new-ann");
      expect(await held(second.device)).toEqual(left);
      expect(await held(h.clouds["new-ann"].db, true)).toEqual(left);
    });

    it("leaves the build before all it needs to go on, until somebody signs in", async () => {
      const notes = () =>
        h.device.getAllAsync(
          "SELECT key, value FROM sync_meta WHERE key != 'sync_dirty' ORDER BY key",
        );
      await update();
      const before = await notes();
      const stored = [...h.storage];
      const cloud = await held(h.clouds.ann.db, true);
      setUser(null);
      await pass(60_000);
      await fill("meanwhile", new Date().toISOString());
      await pass(60_000);
      expect(await notes()).toEqual(before);
      expect([...h.storage]).toEqual(stored);
      expect(await held(h.clouds.ann.db, true)).toEqual(cloud);
      expect(before).toContainEqual({ key: "data_owner", value: "ann" });
    });

    it("asks another account of the new instance as ever, and lets nothing through", async () => {
      await update();
      await signIn("new-ann");
      const { value } = (await h.device.getFirstAsync(
        "SELECT value FROM sync_meta WHERE key = 'data_owner'",
      )) as { value: string };
      expect(value).toBe("new-ann@new.example");
      h.answer = null;
      setUser(null);
      await pass(3_000);
      setUser("new-ben");
      await pass(3_000);
      expect(h.questions).toEqual([expect.stringContaining("data from a different account")]);
      expect([h.choice.visible, h.app.db]).toEqual([false, null]);
      h.reply!(true);
      await pass(60_000);
      expect(await held(h.device)).toEqual([]);
      expect(await held(h.clouds["new-ben"].db, true)).toEqual([]);
      expect(await getDataOwner(h.device)).toBe("new-ben");
    });

    it("does not take the same user id in another instance for the same account", async () => {
      setInstance("new.example");
      await restart();
      openCloud("ann", createSyncServer());
      expect(await getDataOwner(h.device)).toBeNull();
      const before = await held(h.device);
      await signIn("ann");
      expect(await held(h.clouds.ann.db, true)).toEqual(before);
    });
  });

  it.each([1, 2, 3, 4, 5, 6, 7, 8])("mixes nothing in a random sequence (%i)", async (seed) => {
    let state = seed * 7919;
    random = () => (state = (state * 48271) % 2147483647) / 2147483647;
    const pick = <T,>(items: T[]) => items[Math.floor(random() * items.length)];
    await start(platform);
    for (let i = 0; i < 25; i++) {
      const step = random();
      if (platform === "web" && step > 0.85) {
        if (h.lock.isDatabaseElsewhere()) h.lock.takeDatabase();
        else useElsewhere();
      } else if (step < 0.4) setUser(pick([...USERS, null]));
      else if (h.user && h.app.db) await edit(h.user);
      await pass(pick([1, 5, 60, 300, 1_000, 2_500, 35_000]));
    }
    if (!h.user) setUser("ann");
    if (h.lock.isDatabaseElsewhere()) h.lock.takeDatabase();
    await pass(6 * 60_000);
    for (const user of USERS) expect(await foreign(h.clouds[user].db, user)).toEqual([]);
    expect(await rows(h.device)).toEqual(await rows(h.clouds[h.user!].db));
    expect((await marks()).filter((name: string) => !name.startsWith(h.user!))).toEqual([]);
  });
});
