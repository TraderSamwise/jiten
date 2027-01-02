/**
 * The app's pages as the web build draws them, with the real controls of react-native-web: a test
 * can ask what a screen reader is told and what a key does. Stubbed are the databases behind the
 * dictionary, animation, gestures, icons and the router.
 */
import React from "react";
import { readFileSync } from "fs";
import path from "path";
import Database from "better-sqlite3";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { vi } from "vitest";
import type { AccountDeletion } from "@/lib/delete-account";
import { createTestDb } from "./test-db";

const h = vi.hoisted(() => ({
  userDb: null as unknown,
  onUserDb: new Set<() => void>(),
  databases: {} as Record<string, unknown>,
  onDatabases: new Set<() => void>(),
  params: {} as Record<string, string>,
  accountDeletion: undefined as AccountDeletion | undefined,
  isFocused: true,
  onFocus: new Set<() => void>(),
  isSignedOut: false,
  session: { getToken: async (): Promise<string | null> => null, signOut: async () => {} },
  /** Where the router was sent. */
  visited: [] as string[],
  /** What the pages of the book in the web view tell the app. */
  tellFromBook: (_message: string) => {},
  /** What the app told them, since the page was opened. */
  toldToBook: [] as { type: string; [key: string]: unknown }[],
  /** The file that the user picks. */
  picked: null as { uri: string; file?: File } | null,
  /** What the gestures of the page call, by its name. */
  gesture: {} as Record<string, (event: object) => void>,
}));

vi.mock("react-native", async () => ({
  ...(await vi.importActual<object>("react-native-web")),
  ActionSheetIOS: {},
}));
vi.mock("react-native-reanimated", async () => {
  const { View } = await vi.importActual<any>("react-native-web");
  const still = (value: unknown) => value;
  return {
    default: { View, ScrollView: View },
    useSharedValue: (value: unknown) => React.useRef({ value }).current,
    useAnimatedStyle: () => ({}),
    interpolate: () => 0,
    cancelAnimation() {},
    withTiming: still,
    withSpring: still,
    withRepeat: still,
    withSequence: still,
    withDelay: (_: number, value: unknown) => value,
    runOnJS: still,
    Easing: { inOut: still, out: still, in: still },
  };
});
vi.mock("react-native-gesture-handler", async () => {
  const { ScrollView } = await vi.importActual<any>("react-native-web");
  const take = (name: string) => (run: () => void) => {
    if (name.startsWith("on")) h.gesture[name] = run;
    return gesture;
  };
  const gesture: any = new Proxy({}, { get: (_, name: string) => take(name) });
  const Children = ({ children }: { children: React.ReactNode }) => children;
  return {
    Gesture: gesture,
    GestureDetector: Children,
    GestureHandlerRootView: Children,
    ScrollView,
    PointerType: { KEY: 3 },
  };
});
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
vi.mock("react-native-svg", () => {
  const Svg = () => <svg />;
  return { default: Svg, Path: Svg, Rect: Svg, Text: Svg, G: Svg, Line: Svg };
});
vi.mock("@shopify/flash-list", () => ({
  FlashList: ({ data = [], renderItem, keyExtractor, ...parts }: any) => {
    const part = (Part: any) => (typeof Part === "function" ? <Part /> : Part);
    return (
      <>
        {part(parts.ListHeaderComponent)}
        {data.map((item: unknown, index: number) => (
          <React.Fragment key={keyExtractor(item, index)}>
            {renderItem({ item, index })}
          </React.Fragment>
        ))}
        {data.length === 0 && part(parts.ListEmptyComponent)}
      </>
    );
  },
}));
vi.mock("@/lib/announce", () => vi.importActual("@/lib/announce.web"));
vi.mock("nativewind", () => ({ useColorScheme: () => ({ colorScheme: "light" }) }));
vi.mock("expo-document-picker", () => ({
  getDocumentAsync: async () => ({ canceled: false, assets: [h.picked] }),
}));
vi.mock("@react-navigation/elements", () => ({ HeaderBackButton: () => null }));
vi.mock("@react-navigation/native", () => ({
  useRoute: () => ({ name: "page", params: h.params }),
  useFocusEffect: (effect: React.EffectCallback) => React.useEffect(effect, [effect]),
  CommonActions: {},
}));
vi.mock("expo-router", () => {
  const router = {
    push: (to: string) => h.visited.push(to),
    replace: (to: string) => h.visited.push(to),
    back: () => h.visited.push("back"),
    canGoBack: () => true,
    setParams() {},
  };
  /** The page's own button in the header above it has to be drawn too. */
  const headers = new Set<(header: React.ReactNode) => void>();
  const navigation = {
    setOptions: ({ headerRight }: { headerRight?: () => React.ReactNode }) =>
      headers.forEach((show) => show(headerRight?.())),
    getState: () => ({ routes: [{ key: "1", name: "index" }] }),
    isFocused: () => h.isFocused,
    addListener: (type: string, listener: () => void) => {
      if (type === "focus") h.onFocus.add(listener);
      return () => h.onFocus.delete(listener);
    },
    setParams() {},
  };
  return {
    router,
    Redirect: ({ href }: { href: string }) => {
      React.useEffect(() => void h.visited.push(href), [href]);
      return null;
    },
    useRouter: () => router,
    useNavigation: () => navigation,
    useLocalSearchParams: () => h.params,
    useGlobalSearchParams: () => h.params,
    usePathname: () => "/",
    useSegments: () => ["(tabs)"],
    useFocusEffect: (effect: React.EffectCallback) =>
      React.useEffect(() => {
        let leave = effect();
        const comeBack = () => {
          leave?.();
          leave = effect();
        };
        h.onFocus.add(comeBack);
        return () => {
          h.onFocus.delete(comeBack);
          leave?.();
        };
      }, [effect]),
    Stack: { Screen: () => null },
    HeaderRight: () => {
      const [header, setHeader] = React.useState<React.ReactNode>(null);
      headers.add(setHeader);
      return header;
    },
  };
});
vi.mock("@tradersamwise/jiten-reader-react-native/reader-view", () => ({
  ReaderView: ({
    onMessage,
    ref,
  }: {
    onMessage: (message: string) => void;
    ref?: React.Ref<object>;
  }) => {
    h.tellFromBook = onMessage;
    const page = React.useRef<HTMLElement>(null);
    const focus = () => page.current!.focus();
    React.useImperativeHandle(ref, () => ({
      focus,
      postMessage: (message: string) => void h.toldToBook.push(JSON.parse(message)),
    }));
    return <article ref={page} tabIndex={-1} />;
  },
}));
vi.mock("@/lib/icons", () => {
  const source = readFileSync(path.resolve(__dirname, "../lib/icons.ts"), "utf8");
  const [, names] = source.match(/import \{([^}]*)\} from "lucide-react-native"/)!;
  // Nameless, as a real one is.
  return Object.fromEntries(names.match(/\w+/g)!.map((name) => [name, () => <svg />]));
});
vi.mock("@clerk/clerk-expo", () => {
  const useForm = () => ({ isLoaded: true });
  return { useSignIn: useForm, useSignUp: useForm };
});
vi.mock("@/lib/auth", () => {
  const auth = {
    get isSignedIn() {
      return !h.isSignedOut;
    },
    isLoaded: true,
    userId: "local",
    getToken: () => h.session.getToken(),
    signOut: () => h.session.signOut(),
  };
  return {
    useAuth: () => auth,
    useUser: () => ({}),
    useIsAccountConfirmed: () => true,
    useAccountDeletion: () => h.accountDeletion,
    useIsSignedOut: () => h.isSignedOut,
    withClerk: (Page: unknown) => Page,
  };
});
vi.mock("@/db/user-provider", () => {
  const subscribe = (listener: () => void) => {
    h.onUserDb.add(listener);
    return () => h.onUserDb.delete(listener);
  };
  return { useUserDb: () => React.useSyncExternalStore(subscribe, () => h.userDb) };
});
vi.mock("@/db/provider", () => {
  const subscribe = (listener: () => void) => {
    h.onDatabases.add(listener);
    return () => h.onDatabases.delete(listener);
  };
  return { useDatabase: () => React.useSyncExternalStore(subscribe, () => h.databases) };
});
vi.mock("@/db/sync-provider", () => {
  const sync = {
    syncStatus: "idle",
    isDirty: false,
    lastSyncAt: null,
    markDirty() {},
    noteClock() {},
    triggerSync: async () => {},
    clearCloud: async () => true,
    withoutSync: (task: () => Promise<unknown>) => task(),
  };
  return { useSync: () => sync };
});

vi.stubGlobal("__DEV__", false);
vi.stubGlobal("React", React); // for the files that leave its import to the bundler

import * as router from "expo-router";

const HeaderRight = (router as unknown as { HeaderRight: React.ComponentType }).HeaderRight;

/** Finds nothing where the test's dictionary has no such table. */
const queries = (db: Database.Database) => {
  const read = async <T,>(run: () => T, nothing: T) => {
    try {
      return run();
    } catch (err) {
      if (/no such (table|column)/.test(String(err))) return nothing;
      throw err;
    }
  };
  return {
    getAllAsync: (sql: string, params: unknown[] = []) =>
      read(() => db.prepare(sql).all(...params), []),
    getFirstAsync: (sql: string, params: unknown[] = []) =>
      read(() => db.prepare(sql).get(...params) ?? null, null),
  };
};

function dictionary() {
  const db = new Database(":memory:");
  db.exec(`
    CREATE TABLE entries (id INTEGER PRIMARY KEY, common INTEGER NOT NULL DEFAULT 1,
      priority INTEGER NOT NULL DEFAULT 0, jlpt_level INTEGER);
    CREATE TABLE kanji (id INTEGER PRIMARY KEY, entry_id INTEGER, text TEXT,
      common INTEGER NOT NULL DEFAULT 1, tags TEXT);
    CREATE TABLE kana (id INTEGER PRIMARY KEY, entry_id INTEGER, text TEXT, romaji TEXT,
      common INTEGER NOT NULL DEFAULT 1, tags TEXT);
    CREATE TABLE senses (id INTEGER PRIMARY KEY, entry_id INTEGER, part_of_speech TEXT,
      glosses TEXT, field TEXT, misc TEXT, info TEXT);
    CREATE TABLE pitch_accents (entry_id INTEGER, reading TEXT, pitch_number INTEGER);
    CREATE TABLE kanji_characters (literal TEXT PRIMARY KEY, grade INTEGER, stroke_count INTEGER,
      frequency_rank INTEGER, jlpt_level INTEGER, meanings TEXT, readings_on TEXT,
      readings_kun TEXT, heisig_index INTEGER, nanori TEXT, glyph_origin TEXT);
    CREATE TABLE kanji_radicals (literal TEXT, radical TEXT);
    CREATE TABLE kanji_similarity (literal TEXT, similar TEXT, score REAL, rank INTEGER);
    INSERT INTO kanji_characters (literal, grade, stroke_count, meanings) VALUES
      ('猫', 8, 11, '["cat"]'), ('犬', 1, 4, '["dog"]');
    CREATE VIRTUAL TABLE kanji_meanings_fts USING fts5(literal, meanings);
    INSERT INTO kanji_meanings_fts SELECT literal, meanings FROM kanji_characters;
    INSERT INTO kanji_radicals VALUES ('猫', '田'), ('猫', '艹');
  `);
  for (const [id, kanji, kana, gloss] of [
    [1, "猫", "ねこ", "cat"],
    [2, "犬", "いぬ", "dog"],
    [3, "鳥", "とり", "bird"],
    [4, "魚", "さかな", "fish"],
  ]) {
    db.prepare("INSERT INTO entries (id) VALUES (?)").run(id);
    db.prepare("INSERT INTO kanji (entry_id, text) VALUES (?, ?)").run(id, kanji);
    db.prepare("INSERT INTO kana (entry_id, text) VALUES (?, ?)").run(id, kana);
    db.prepare("INSERT INTO senses (entry_id, glosses) VALUES (?, ?)").run(
      id,
      JSON.stringify([{ lang: "eng", text: gloss }]),
    );
  }
  return db;
}

export type UserDb = ReturnType<typeof createTestDb>;

/** The course as the database provider gives it with its flag: 猫, with one primitive. */
export function setCourse(isThere: boolean) {
  const db = new Database(":memory:");
  db.exec(`
    CREATE TABLE primitives (id INTEGER, keyword TEXT, display_glyph TEXT, real_glyph TEXT,
      strokes INTEGER);
    CREATE TABLE kanji_primitives (literal TEXT, position INTEGER, glyph TEXT,
      primitive_id INTEGER, keyword TEXT, is_primitive INTEGER);
    INSERT INTO primitives (id, keyword) VALUES (7, 'flowers');
    INSERT INTO kanji_primitives VALUES ('猫', 0, NULL, 7, 'flowers', 1);
  `);
  const frames = new Map([["猫", { index: 244, keyword: "pussycat", lesson: 10 }]]);
  h.databases = { ...h.databases, course: isThere ? { frames, db: queries(db) } : null };
}

/** What the extended data has of names: two readings of 田中, and another spelling of one. */
function names() {
  const db = new Database(":memory:");
  db.exec(`
    CREATE TABLE names (id INTEGER PRIMARY KEY, kanji TEXT, kana TEXT, name_type TEXT,
      translation TEXT, category TEXT, name_freq INTEGER);
    INSERT INTO names VALUES (1, '田中', 'たなか', 'surname', 'Tanaka', 'person', 1392),
      (2, '田中', 'でんちゅう', 'given', 'Denchuu', 'person', 1),
      (3, '田仲', 'たなか', 'surname', 'Tanaka', 'person', 5);`);
  return db;
}

/** The databases of a test: one list with the four words of the dictionary, and a book. */
export async function openDatabases(): Promise<UserDb> {
  const userDb = createTestDb();
  h.userDb = userDb;
  const dictDb = queries(dictionary());
  h.databases = {
    dictDb,
    extendedDb: queries(names()),
    strokesDb: queries(new Database(":memory:")),
    recordings: { isFetched: false, has: async () => true, read: async () => null, prepare() {} },
    optionalDataSource: {},
    isReady: true,
    backgroundStatus: [],
    downloadStatus: { state: "ready" },
  };
  await userDb.runAsync(
    "INSERT INTO lists (id, name, created_at, updated_at) VALUES ('l', 'Animals', '', '')",
  );
  for (const id of [1, 2, 3, 4])
    await userDb.runAsync(
      `INSERT INTO list_entries (id, list_id, entry_id, added_at, position, updated_at)
       VALUES (?, 'l', ?, '', ?, '')`,
      [`e${id}`, id, id],
    );
  await userDb.runAsync(
    `INSERT INTO books (id, title, source, html_content, raw_content, created_at, updated_at)
     VALUES ('b', 'I am a cat', 'aozora', '<p>吾輩は猫である。</p>', '吾輩は猫である。', '', '')`,
  );
  return userDb;
}

export const settle = (ms = 30) =>
  act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));

export async function openPage(page: React.ReactElement, params: Record<string, string> = {}) {
  h.params = params;
  h.visited = [];
  // Awaited, as a page may wait for a setting that is stored.
  const view = await act(async () =>
    render(
      <>
        <HeaderRight />
        <React.Suspense>{page}</React.Suspense>
      </>,
    ),
  );
  await settle();
  // Some pages read only once the way to them has been drawn.
  for (let i = 0; i < 20 && screen.queryAllByRole("progressbar").length > 0; i++) await settle();
  return view;
}

/** Of a page with one gesture: a swipe along these points of its view. */
export async function swipe(points: { x: number; y: number }[]) {
  await act(async () => h.gesture.onStart(points[0]));
  for (const point of points) await act(async () => h.gesture.onUpdate(point));
  await act(async () => h.gesture.onEnd(points.at(-1)!));
  await settle();
}

export function closePage() {
  cleanup();
  h.isSignedOut = false;
  h.visited = [];
  h.toldToBook = [];
  h.isFocused = true;
}

/** An open page hears of it as it is next drawn. */
export const signOut = () => (h.isSignedOut = true);

/** What the pages of the book in the web view tell the app. */
export async function tellFromBook(message: { type: string; [key: string]: unknown }) {
  h.tellFromBook(JSON.stringify(message));
  await settle();
}

/** What the app told the pages of the book, of one type. */
export const toldToBook = (type: string) => h.toldToBook.filter((told) => told.type === type);

/** For the next import. */
export const pickFile = (text: string, name: string) =>
  void (h.picked = { uri: `file:${name}`, file: new File([text], name) });

/** A tap on the percentage at the foot of a book. */
export const tapPercentage = () => tellFromBook({ type: "percentTap" });

/** Whether the page is the one on top, or another lies over it. */
export function setFocused(isFocused: boolean) {
  h.isFocused = isFocused;
  if (isFocused) h.onFocus.forEach((listener) => listener());
}

/** As while another window still had it. */
export function closeExtendedDb() {
  h.databases = { ...h.databases, extendedDb: null };
}

/** What `useDatabase()` gives a page, for the test itself, which cannot call a hook. */
export const databases = () => h.databases as any;

/** Before a page opens: the small dictionary, which has every word but `lacking`. */
const dictionaryWithout = (lacking: number[]) => {
  const db = dictionary();
  for (const table of ["entries", "kanji", "kana", "senses"])
    db.prepare(
      `DELETE FROM ${table} WHERE ${table === "entries" ? "id" : "entry_id"} IN (SELECT value FROM json_each(?))`,
    ).run(JSON.stringify(lacking));
  return db;
};
export function openSmallDictionary(...lacking: number[]) {
  h.databases = { ...h.databases, dictDb: queries(dictionaryWithout(lacking)) };
}
/** It takes the place of the small one, under the page, and has words that are not common too. */
export async function openFullDictionary(...lacking: number[]) {
  const full = dictionaryWithout(lacking);
  full.exec("UPDATE entries SET common = 0 WHERE id = 4");
  h.databases = { ...h.databases, dictDb: queries(full) };
  await act(async () => h.onDatabases.forEach((listener) => listener()));
  await settle(200);
}

/** What the sign-in service answers who is signed in. */
export const setSession = (session: typeof h.session) => void (h.session = session);

/** Undefined as for someone without an account. */
export const setAccountDeletion = (deletion?: AccountDeletion) =>
  void (h.accountDeletion = deletion);

/** Null as while it is opened, and while another window has it. */
export async function setUserDb(userDb: UserDb | null) {
  h.userDb = userDb;
  await act(async () => h.onUserDb.forEach((listener) => listener()));
  await settle();
}

/** Where the router was sent since this was last asked. */
export const visited = () => h.visited.splice(0);

/**
 * What a browser does with a key on what has the focus, of which jsdom does nothing: Enter clicks
 * a button on its way down, Space on its way up, also a switch, and either can be prevented.
 */
export async function pressKey(target: HTMLElement, key: "Enter" | " ") {
  target.focus();
  if (document.activeElement !== target) throw new Error("It cannot have the focus");
  // Also the button around it, which is why a button may hold no other control.
  const button = target.closest<HTMLElement>("button");
  const isFree = fireEvent.keyDown(target, { key });
  if (isFree && button && key === "Enter") fireEvent.click(button);
  fireEvent.keyUp(document.activeElement!, { key });
  const switched = target.matches("[type=checkbox]") ? target : button;
  if (isFree && switched && key === " ") fireEvent.click(switched);
  await settle();
}
