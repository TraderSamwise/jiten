// @vitest-environment jsdom

/** What the list pages, the bookmark menu and the kanji page show, against a real user database. */
import React from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { AppState } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WrappedUserDb } from "@/db/user-db";
import { createTestDb } from "./test-db";

const h = vi.hoisted(() => ({
  userDb: null as unknown as WrappedUserDb,
  dictDb: { missing: 0 },
  params: {} as object,
  lastSyncAt: null as string | null,
  lastPullAt: null as string | null,
  markDirty: vi.fn(),
  focus: [] as (() => void)[],
  os: "ios",
  // Set to hold up what the dictionary answers.
  lookup: undefined as Promise<void> | undefined,
  searching: undefined as Promise<void> | undefined,
  /** Of the words that the dictionary lacks. */
  counting: undefined as Promise<void> | undefined,
  found: undefined as number[] | undefined,
  useSearchInAddress: vi.fn(),
  // Called only once React has loaded.
  span: ({ children, label }: any) => <span>{children ?? label}</span>,
}));

vi.mock("react-native", async () => {
  const { AppState } = await vi.importActual<any>("./__mocks__/react-native");
  const View = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>;
  return {
    AppState,
    View,
    ScrollView: View,
    Modal: View,
    RefreshControl: () => null,
    ActivityIndicator: () => null,
    Pressable: ({
      children,
      onPress,
      disabled,
    }: {
      children?: React.ReactNode;
      onPress?: () => void;
      disabled?: boolean;
    }) => (
      <div
        role="button"
        aria-disabled={disabled}
        onClick={(e) => {
          e.stopPropagation();
          onPress?.();
        }}
      >
        {children}
      </div>
    ),
    TextInput: (p: {
      value: string;
      placeholder?: string;
      onChangeText: (t: string) => void;
      onBlur?: () => void;
      editable?: boolean;
    }) => (
      <input
        readOnly={p.editable === false}
        placeholder={p.placeholder}
        value={p.value}
        onChange={(e) => p.onChangeText(e.target.value)}
        onBlur={p.onBlur}
      />
    ),
    Platform: {
      get OS() {
        return h.os;
      },
      select: () => undefined,
    },
    Dimensions: { get: () => ({ width: 400, height: 800 }) },
    Linking: {},
    InteractionManager: {
      runAfterInteractions: (run: () => void) => {
        run();
        return { cancel() {} };
      },
    },
    useWindowDimensions: () => ({ width: 400, height: 800 }),
  };
});
const useFocusEffect = (effect: () => void) => {
  React.useEffect(() => {
    h.focus.push(effect);
    effect();
    // Or coming back would also do what the page no longer does.
    return () => void h.focus.splice(h.focus.indexOf(effect), 1);
  }, [effect]);
};
vi.mock("expo-router", () => ({
  useFocusEffect: (effect: () => void) => useFocusEffect(effect),
  useLocalSearchParams: () => h.params,
  useNavigation: () => ({ setOptions() {}, isFocused: () => true, addListener: () => () => {} }),
  useRouter: () => ({ push() {} }),
}));
vi.mock("@/hooks/useSearchInAddress", () => ({ useSearchInAddress: h.useSearchInAddress }));
vi.mock("@react-navigation/native", () => ({
  useFocusEffect: (effect: () => void) => useFocusEffect(effect),
}));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0 }) }));
vi.mock("@shopify/flash-list", () => ({
  FlashList: ({
    data,
    renderItem,
    onEndReached,
    ListHeaderComponent,
    ListEmptyComponent,
    ListFooterComponent,
  }: any) => (
    <div>
      {ListHeaderComponent}
      {data.length === 0 && ListEmptyComponent}
      {ListFooterComponent}
      {data.map((item: any, i: number) => (
        <div key={i}>{renderItem({ item })}</div>
      ))}
      <button onClick={onEndReached}>more</button>
    </div>
  ),
}));
vi.mock("@/lib/navigation", () => ({ useTabRouter: () => ({}) }));
vi.mock("react-native-reanimated", () => ({
  default: { View: h.span },
  useSharedValue: (value: number) => ({ value }),
  useAnimatedStyle: () => ({}),
  withTiming: (value: number) => value,
}));
vi.mock("expo-document-picker", () => ({}));
vi.mock("@/lib/icons", () => {
  const Icon = () => null;
  return {
    Trash2: Icon,
    EllipsisVertical: Icon,
    Plus: Icon,
    FolderOpen: Icon,
    Bookmark: Icon,
    ChevronDown: Icon,
    BarChart3: Icon,
    Pencil: () => <i>pencil</i>,
    Check: () => <i>tick</i>,
  };
});
vi.mock("@/components/ui/text", () => ({ Text: h.span }));
vi.mock("@/components/ui/button", () => ({
  Button: ({ label, children, onPress, disabled }: any) => (
    <button onClick={onPress} disabled={disabled}>
      {label}
      {children}
    </button>
  ),
}));
vi.mock("@/components/ui/separator", () => ({ Separator: () => null }));
vi.mock("@/components/ui/badge", () => ({ Badge: h.span }));
vi.mock("@/components/ui/card", () => ({
  PressableCard: h.span,
  Card: h.span,
  CardTitle: h.span,
  CardDescription: h.span,
}));
vi.mock("@/components/CustomHeaderScreen", () => ({ CustomHeaderScreen: () => null }));
vi.mock("@/components/ProgressBar", () => ({
  StudyProgressBar: (p: any) => <i>{`${p.learned}+${p.learning} of ${p.total}`}</i>,
}));
vi.mock("@/components/SyncChoiceModal", () => ({ SyncChoiceModal: () => null }));
vi.mock("@/lib/seed-default-lists", async (original) => ({
  ...(await original<object>()),
  seedDefaultListsIfNeeded: async () => false,
}));
vi.mock("@/components/SwipeableRow", () => ({
  SwipeableRow: ({ actions, children }: any) => (
    <div>
      {children}
      {actions.map((a: any) => (
        <button key={a.label} onClick={a.onPress}>
          {a.label}
        </button>
      ))}
    </div>
  ),
}));
vi.mock("@/components/ListEntryCard", () => ({
  ListEntryCard: ({ entry }: any) => <b>{entry.id}</b>,
}));
vi.mock("@/components/FlashcardSettingsModal", () => ({ FlashcardSettingsModal: () => null }));
vi.mock("@/components/GamesModal", () => ({ GamesModal: () => null }));
vi.mock("@/components/SmartReviewModal", () => ({ SmartReviewModal: () => null }));
vi.mock("@/components/ExportListModal", () => ({ ExportListModal: () => null }));
vi.mock("@/components/EntryCard", () => ({ EntryCard: () => null }));
vi.mock("@/components/StrokeOrderDiagram", () => ({ StrokeOrderDiagram: () => null }));
vi.mock("@/components/CollapsibleSection", () => ({ CollapsibleSection: () => null }));
vi.mock("@/components/PrimitiveGlyph", () => ({ PrimitiveGlyph: () => null }));
vi.mock("@/components/MnemonicText", () => ({ MnemonicText: ({ mnemonic }: any) => mnemonic }));
vi.mock("@/components/MnemonicEditor", () => ({
  MnemonicEditor: ({ onSave, saving }: any) => (
    <button disabled={saving} onClick={() => onSave("My story")}>
      save story
    </button>
  ),
}));
const COURSE = vi.hoisted(() => ({
  frames: new Map([["食", { index: 1, keyword: "eat", lesson: 1 }]]),
  db: null,
}));
vi.mock("@/db/user-provider", () => ({ useUserDb: () => h.userDb }));
vi.mock("@/db/provider", () => ({
  useDatabase: () => ({ dictDb: h.dictDb, strokesDb: null, course: COURSE, isReady: true }),
}));
vi.mock("@/db/sync-provider", () => ({
  useSync: () => ({
    lastSyncAt: h.lastSyncAt,
    lastPullAt: h.lastPullAt,
    markDirty: h.markDirty,
    triggerSync() {},
  }),
}));
vi.mock("@/db/search", () => ({
  getEntries: async (db: { missing: number }, ids: number[]) => {
    await h.lookup;
    return ids.filter((id) => id !== db.missing).map((id) => ({ id }));
  },
  hasAllEntries: async () => true,
  countMissing: async (db: { missing: number }, rows: { entry_id: number }[]) => {
    await h.counting;
    return rows.filter((row) => row.entry_id === db.missing).length;
  },
  // Finds every word of the list but the last, unless a test says which.
  searchListEntries: async (_db: unknown, _query: string, ids: Set<number>) => {
    const found = h.found ?? [...ids].slice(0, -1);
    await h.searching;
    return found;
  },
  getWordsForKanjiAsync: async () => ({ words: [], total: 0 }),
}));
vi.mock("@/db/kanji-search", () => {
  const none = async () => [];
  return {
    getKanjiAsync: async () => ({
      literal: "食",
      readingsOn: [],
      readingsKun: [],
      meanings: [],
      nanori: [],
    }),
    getKanjiBatchAsync: none,
    getSimilarKanjiAsync: none,
    getSimilarByMeaningAsync: none,
    getRadicalsForKanjiAsync: none,
    getKanjiUsingRadicalAsync: async () => ({ kanji: [], total: 0 }),
    getStrokePathsAsync: none,
    getPrimitivesForKanjiAsync: none,
  };
});

import ListsIndexScreen from "@/app/(tabs)/lists/index";
import ListDetailScreen from "@/app/(tabs)/lists/[id]";
import { BookmarkPopover } from "@/components/BookmarkPopover";
import { KanjiDetail } from "@/components/KanjiDetail";
import { useQuickBookmark, useQuickBookmarkKanji } from "@/hooks/useQuickBookmark";
import { getUserDrizzle } from "@/db/drizzle";
import { setLastUsedListId } from "@/lib/quick-bookmark";
import { answerInPlace, startOver } from "@/lib/study-place";
import { useListSortMode } from "@/stores/list-sort";
import { useFlagsStore } from "@/stores/flags";
import { useListsStore } from "@/stores/lists";

const AT = "2026-01-01T00:00:00.000Z";
const later = () => new Date().toISOString();
const addList = (id: string, name = id) =>
  h.userDb.runAsync("INSERT INTO lists (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)", [
    id,
    name,
    AT,
    AT,
  ]);
const addWord = (entryId: number, at = AT) =>
  h.userDb.runAsync(
    "INSERT INTO list_entries (id, list_id, entry_id, added_at, position, updated_at) VALUES (?, 'one', ?, ?, ?, ?)",
    [`w${entryId}`, entryId, AT, entryId, at],
  );
const removeWord = (entryId: number) =>
  h.userDb.runAsync("UPDATE list_entries SET deleted_at = ?, updated_at = ? WHERE id = ?", [
    later(),
    later(),
    `w${entryId}`,
  ]);
/** Awaited, because reading the saved sort order suspends the list page. */
async function show(element: React.ReactElement) {
  let page!: ReturnType<typeof render>;
  await act(async () => void (page = render(element)));
  return page;
}
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 20)));
/** What the app asks of the database waits, as during a restore, until it is released. */
function holdDatabase() {
  let release!: () => void;
  h.userDb.alone(() => new Promise<void>((resolve) => (release = resolve)));
  return () => act(async () => release());
}

beforeEach(async () => {
  h.userDb = createTestDb();
  useFlagsStore.setState({ account: ["rtk"] });
  h.dictDb = { missing: 0 };
  h.os = "ios";
  h.params = { id: "one" };
  h.focus = [];
  h.lastSyncAt = h.lastPullAt = null;
  h.lookup = h.searching = h.counting = h.found = undefined;
  h.markDirty.mockClear();
  await addList("one", "One");
  useListsStore.setState({ scrollCache: {} });
});
afterEach(cleanup);

describe("the list page", () => {
  const words = () => [...document.querySelectorAll("b")].map((b) => Number(b.textContent));
  const range = (from: number, to: number) =>
    Array.from({ length: to - from + 1 }, (_, i) => from + i);

  function hold(what: "lookup" | "searching") {
    let release!: () => void;
    h[what] = new Promise<void>((resolve) => (release = resolve));
    return release;
  }

  async function open(count: number, shown = Math.min(count, 100)) {
    for (let i = 1; i <= count; i++) await addWord(i);
    await useListsStore.getState().load(h.userDb);
    const page = await show(<ListDetailScreen />);
    await waitFor(() => expect(words()).toHaveLength(shown));
    return page;
  }
  const comeBack = async () => {
    await act(async () => h.focus.at(-1)!());
    await settle();
  };

  it.each([
    ["was deleted", "UPDATE lists SET deleted_at = '2026-01-02'"],
    ["is unknown", "DELETE FROM lists"],
  ])("says so if the list %s, and offers nothing to study", async (_, lose) => {
    await h.userDb.runAsync(lose);
    useListsStore.setState({ lists: [] });
    await show(<ListDetailScreen />);
    await screen.findByText(/This list does not exist/);
    expect(document.body.textContent).not.toMatch(/Study|Games|empty/);
    // It may still come with a sync.
    await h.userDb.runAsync("DELETE FROM lists");
    await addList("one", "One");
    await act(() => useListsStore.getState().load(h.userDb));
    await screen.findByText(/This list is empty/);
  });

  it("says that the words could not be read, and tries again", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await addWord(1);
    await useListsStore.getState().load(h.userDb);
    h.lookup = Promise.reject(new Error("disk I/O error"));
    h.lookup.catch(() => {});
    await show(<ListDetailScreen />);
    await screen.findByText("The list could not be loaded: disk I/O error");
    expect(document.body.textContent).not.toMatch(/Loading|empty/);
    h.lookup = undefined;
    fireEvent.click(screen.getByText("Try again"));
    await waitFor(() => expect(words()).toEqual([1]));
    expect(document.body.textContent).not.toContain("could not be loaded");
  });

  it("shows the words that a sync then loads in the place of the failure", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await addWord(1);
    await useListsStore.getState().load(h.userDb);
    h.lookup = Promise.reject(new Error("disk I/O error"));
    h.lookup.catch(() => {});
    const page = await show(<ListDetailScreen />);
    await screen.findByText(/could not be loaded/);
    h.lookup = undefined;
    h.lastSyncAt = later();
    page.rerender(<ListDetailScreen />);
    await waitFor(() => expect(words()).toEqual([1]));
  });

  it("shows what it has if a sync's reload fails in the place of a new order", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const page = await open(3);
    const { result: order } = renderHook(() => useListSortMode("one"));
    const release = hold("lookup");
    await act(async () => order.current[1]("added"));
    await settle();
    expect(document.body.textContent).toContain("Loading list...");
    await addWord(4);
    h.lookup = Promise.reject(new Error("disk I/O error"));
    h.lookup.catch(() => {});
    h.lastSyncAt = later();
    page.rerender(<ListDetailScreen />);
    release();
    await settle();
    expect(words()).toEqual([1, 2, 3]);
    await act(async () => order.current[1]("list"));
  });

  it("says that more words could not be read, and tries again", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await open(150);
    h.lookup = Promise.reject(new Error("disk I/O error"));
    h.lookup.catch(() => {});
    fireEvent.click(screen.getByText("more"));
    await screen.findByText("More of the list could not be loaded: disk I/O error");
    h.lookup = undefined;
    fireEvent.click(screen.getByText("Try again"));
    await waitFor(() => expect(words()).toHaveLength(150));
    expect(document.body.textContent).not.toContain("could not");
  });

  it("forgets that more words could not be read once a sync has loaded them all", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const page = await open(101);
    h.lookup = Promise.reject(new Error("disk I/O error"));
    h.lookup.catch(() => {});
    fireEvent.click(screen.getByText("more"));
    await screen.findByText(/More of the list could not be loaded/);
    h.lookup = undefined;
    await removeWord(101);
    h.lastSyncAt = later();
    page.rerender(<ListDetailScreen />);
    await settle();
    expect(words()).toHaveLength(100);
    expect(document.body.textContent).not.toContain("could not");
  });

  it("still says that words are missing after a sync that changed nothing", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const page = await open(150);
    h.lookup = Promise.reject(new Error("disk I/O error"));
    h.lookup.catch(() => {});
    fireEvent.click(screen.getByText("more"));
    await screen.findByText(/More of the list could not be loaded/);
    h.lookup = undefined;
    h.lastSyncAt = later();
    page.rerender(<ListDetailScreen />);
    await settle();
    expect(words()).toHaveLength(100);
    expect(document.body.textContent).toContain("More of the list could not be loaded");
  });

  it("says nothing of a failed page that a sync has made needless", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const page = await open(101);
    let fail = (_: Error) => {};
    h.lookup = new Promise<void>((_, reject) => (fail = reject));
    fireEvent.click(screen.getByText("more"));
    await settle();
    h.lookup = undefined;
    await removeWord(101);
    h.lastSyncAt = later();
    page.rerender(<ListDetailScreen />);
    await settle();
    fail(new Error("disk I/O error"));
    await settle();
    expect(words()).toHaveLength(100);
    expect(document.body.textContent).not.toContain("could not");
  });

  it("forgets that more words could not be read once the missing one is removed", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await open(101);
    h.lookup = Promise.reject(new Error("disk I/O error"));
    h.lookup.catch(() => {});
    fireEvent.click(screen.getByText("more"));
    await screen.findByText(/More of the list could not be loaded/);
    h.lookup = undefined;
    h.found = [101];
    const field = screen.getByPlaceholderText(/Search/);
    fireEvent.change(field, { target: { value: "x" } });
    await waitFor(() => expect(words()).toEqual([101]));
    fireEvent.click(screen.getByText("Remove"));
    await settle();
    fireEvent.change(field, { target: { value: "" } });
    await waitFor(() => expect(words()).toHaveLength(100));
    expect(document.body.textContent).not.toContain("could not");
  });

  it("keeps the search in its address", async () => {
    await open(3);
    fireEvent.change(screen.getByPlaceholderText(/Search/), { target: { value: "cat" } });
    expect(h.useSearchInAddress).toHaveBeenLastCalledWith("cat", expect.any(Function));
    act(() => h.useSearchInAddress.mock.lastCall![1]("dog"));
    expect(screen.getByPlaceholderText<HTMLInputElement>(/Search/).value).toBe("dog");
  });

  it("says that a search failed, and tries again", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await open(3);
    h.searching = Promise.reject(new Error("disk I/O error"));
    h.searching.catch(() => {});
    fireEvent.change(screen.getByPlaceholderText(/Search/), { target: { value: "x" } });
    await screen.findByText("The search failed: disk I/O error");
    h.searching = undefined;
    fireEvent.click(screen.getByText("Try again"));
    await waitFor(() => expect(words()).toEqual([1, 2]));
  });

  it("takes the first of two searches in an address", async () => {
    h.params = { id: "one", q: ["a", "b"] };
    await open(3, 2);
    expect((screen.getByPlaceholderText(/Search/) as HTMLInputElement).value).toBe("a");
  });

  it("counts the new words of today, and lets the learner in for more", async () => {
    await h.userDb.runAsync(
      "UPDATE lists SET flashcard_mode = 'srs', configured = 1, new_per_session = 2",
    );
    await open(5);
    const study = () => screen.getByText(/^Study/).closest("button")!;
    await screen.findByText("Study (2 new)");
    const begin = (...ids: number[]) =>
      h.userDb.runAsync(
        `INSERT INTO srs_cards (id, entry_id, list_id, due, stability, difficulty, elapsed_days,
           scheduled_days, reps, lapses, state, last_review, created_at, updated_at)
         SELECT 'c' || value, value, 'one', '2099-01-01', 1, 1, 0, 9, 2, 0, 2, ?, '', ''
         FROM json_each(?)`,
        [new Date().toISOString(), JSON.stringify(ids)],
      );
    await begin(1, 2);
    await comeBack();
    expect([study().textContent, study().disabled]).toEqual(["Study", false]);
    await begin(3, 4, 5);
    await comeBack();
    expect([study().textContent, study().disabled]).toEqual(["Study", true]);
  });

  it("offers to study the words that are due later today, one still being learned too", async () => {
    vi.useFakeTimers({ now: new Date(2026, 2, 10, 10), toFake: ["Date"] });
    await h.userDb.runAsync("UPDATE lists SET flashcard_mode = 'srs', configured = 1");
    const soon = new Date(2026, 2, 10, 15).toISOString();
    for (const [id, state] of [
      [1, 2],
      [2, 1],
    ]) {
      await h.userDb.runAsync(
        `INSERT INTO srs_cards (id, entry_id, list_id, due, stability, difficulty, elapsed_days,
           scheduled_days, reps, lapses, state, created_at, updated_at)
         VALUES (?, ?, 'one', ?, 1, 1, 0, 0, 1, 0, ?, ?, ?)`,
        [`c${id}`, id, soon, state, AT, AT],
      );
    }
    // One in a step that ends after this study day.
    await h.userDb.runAsync("UPDATE srs_cards SET due = ? WHERE id = 'c2'", [
      new Date(2026, 2, 11, 3).toISOString(),
    ]);
    const page = await open(2);
    await screen.findByText("Study (1 due)");
    await h.userDb.runAsync("UPDATE srs_cards SET due = ? WHERE id = 'c2'", [soon]);
    await h.userDb.runAsync("UPDATE srs_cards SET due = ? WHERE id = 'c1'", [
      new Date(2026, 2, 20).toISOString(),
    ]);
    await act(async () => h.focus.at(-1)!());
    const study = await screen.findByText("Study (1 due)");
    expect(study.closest("button")?.disabled).toBe(false);
    await h.userDb.runAsync("UPDATE srs_cards SET due = ? WHERE id = 'c1'", [
      new Date(2026, 2, 11, 15).toISOString(),
    ]);
    // The next morning both are, and after a session none.
    vi.setSystemTime(new Date(2026, 2, 11, 8));
    act(() => (AppState as any)._simulateChange("active"));
    await screen.findByText("Study (2 due)");
    // A sync brings the review of one, from another device.
    const reviewed = new Date(2026, 2, 20).toISOString();
    await h.userDb.runAsync("UPDATE srs_cards SET due = ? WHERE id = 'c1'", [reviewed]);
    h.lastSyncAt = later();
    page.rerender(<ListDetailScreen />);
    await screen.findByText("Study (1 due)");
    await h.userDb.runAsync("UPDATE srs_cards SET state = 2, due = ?", [reviewed]);
    await act(async () => h.focus.at(-1)!());
    await screen.findByText("Study");
    vi.useRealTimers();
  });

  it("shows the word after the first page once one on it is removed", async () => {
    await open(150);
    // Twice, as an impatient finger does.
    const remove = screen.getAllByText("Remove")[4];
    fireEvent.click(remove);
    fireEvent.click(remove);
    await settle();
    fireEvent.click(screen.getByText("more"));
    await settle();
    expect(words()).toEqual([...range(1, 4), ...range(6, 150)]);
    expect(useListsStore.getState().lists[0].entryCount).toBe(149);
    expect(h.markDirty).toHaveBeenCalled();
  });

  it("keeps its rows as the full dictionary comes, which has a word more", async () => {
    h.dictDb = { missing: 3 };
    const page = await open(150, 99);
    fireEvent.click(screen.getByText("more"));
    await settle();
    expect(words()).toHaveLength(149);
    const seen = new Set<number>();
    const watch = new MutationObserver(() => seen.add(words().length));
    watch.observe(document.body, { childList: true, subtree: true });
    h.dictDb = { missing: 0 };
    page.rerender(<ListDetailScreen />);
    await settle();
    watch.disconnect();
    expect(words()).toEqual(range(1, 150));
    expect([...seen].filter((count) => count < 149)).toEqual([]);
  });

  it.each([
    ["counted", undefined],
    ["not to be counted", new Error("disk I/O error")],
  ])("does not go on naming words that a sync has replaced, be the others %s", async (_, err) => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    h.dictDb = { missing: 3 };
    const page = await open(5, 4);
    await screen.findByText(/^1 word of this list is not in the dictionary/);
    await h.userDb.runAsync("UPDATE list_entries SET entry_id = 9 WHERE entry_id = 3");
    let answer!: () => void;
    h.counting = new Promise((resolve, reject) => (answer = () => (err ? reject(err) : resolve())));
    h.counting.catch(() => {}); // It can fail before the page asks.
    h.lastSyncAt = later();
    page.rerender(<ListDetailScreen />);
    // The count comes a moment after the rows.
    await waitFor(() => expect(words()).toHaveLength(5));
    answer();
    await waitFor(() => expect(screen.queryByText(/not in the dictionary/)).toBeNull());
    warn.mockRestore();
  });

  it("does not call a list empty of whose words it can show none, nor while it counts them", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    h.dictDb = { missing: 1 };
    h.counting = Promise.reject(new Error("disk I/O error"));
    h.counting.catch(() => {});
    await open(1, 0);
    await settle();
    expect(screen.getByPlaceholderText("Search 1 word...")).not.toBeNull();
    expect(document.body.textContent).not.toContain("This list is empty");
    vi.mocked(console.warn).mockRestore();
  });

  it("keeps the rows that were loading as the full dictionary came", async () => {
    h.dictDb = { missing: 120 };
    const page = await open(250);
    const more = hold("lookup");
    fireEvent.click(screen.getByText("more"));
    await settle();
    const all = hold("lookup");
    h.dictDb = { missing: 0 };
    page.rerender(<ListDetailScreen />);
    await settle();
    more();
    await settle();
    all();
    await settle();
    expect(words()).toEqual(range(1, 200));
  });

  it("says that the full dictionary could not be read, and tries again", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    h.dictDb = { missing: 3 };
    const page = await open(5, 4);
    h.lookup = Promise.reject(new Error("disk I/O error"));
    h.lookup.catch(() => {});
    h.dictDb = { missing: 0 };
    page.rerender(<ListDetailScreen />);
    await screen.findByText("The list could not be loaded: disk I/O error");
    h.lookup = undefined;
    fireEvent.click(screen.getByText("Try again"));
    await waitFor(() => expect(words()).toEqual(range(1, 5)));
  });

  it("shows what another page did to the list, and keeps its place", async () => {
    await open(150);
    fireEvent.click(screen.getByText("more"));
    await settle();
    await removeWord(3);
    await addWord(151, later());
    await comeBack();
    expect(words()).toEqual([1, 2, ...range(4, 151)]);
  });

  it("counts the words that are stored, not the ones it shows, after a removal", async () => {
    await open(3);
    await addWord(4, later());
    fireEvent.click(screen.getAllByText("Remove")[0]);
    await settle();
    expect(words()).toEqual([2, 3, 4]);
    expect(useListsStore.getState().lists[0].entryCount).toBe(3);
  });

  /** The page reads its rows, and has them only once released. */
  function holdRows() {
    const read = h.userDb.getAllAsync;
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    h.userDb.getAllAsync = async (sql, params) => {
      h.userDb.getAllAsync = read;
      const rows = await read(sql, params);
      await held;
      return rows as never;
    };
    return release;
  }

  it("shows a removal that a sync brings with an earlier date", async () => {
    const page = await open(3);
    await h.userDb.runAsync(
      "UPDATE list_entries SET deleted_at = ?, updated_at = ? WHERE id = 'w1'",
      ["2025-01-01", "2025-01-01"],
    );
    h.lastSyncAt = later();
    page.rerender(<ListDetailScreen />);
    await waitFor(() => expect(words()).toEqual([2, 3]));
  });

  it("skips and repeats nothing if the next page is asked for during a reload", async () => {
    await open(250);
    const page = hold("lookup");
    fireEvent.click(screen.getByText("more"));
    h.lookup = undefined;
    await removeWord(1);
    await comeBack();
    expect(words()).toEqual(range(2, 101));
    await act(async () => page());
    await settle();
    expect(words()).toEqual(range(2, 201));
    fireEvent.click(screen.getByText("more"));
    await settle();
    expect(words()).toEqual(range(2, 250));
  });

  it("looks words up in the full dictionary once it has replaced the small one", async () => {
    h.dictDb = { missing: 150 };
    const page = await open(250);
    const release = hold("lookup");
    fireEvent.click(screen.getByText("more"));
    h.lookup = undefined;
    h.dictDb = { missing: 0 };
    page.rerender(<ListDetailScreen />);
    await settle();
    await act(async () => release());
    await settle();
    expect(words()).toEqual(range(1, 200));
  });

  it("reloads from the full dictionary after a removal too", async () => {
    h.dictDb = { missing: 2 };
    const page = await open(4, 3);
    h.dictDb = { missing: 0 };
    page.rerender(<ListDetailScreen />);
    await waitFor(() => expect(words()).toEqual([1, 2, 3, 4]));
    // Added elsewhere, so that the removal's reload has something to show.
    await addWord(5, later());
    fireEvent.click(screen.getAllByText("Remove")[0]);
    await settle();
    expect(words()).toEqual([2, 3, 4, 5]);
  });

  describe("with a search open", () => {
    const type = (text: string) =>
      fireEvent.change(screen.getByPlaceholderText(/^Search/), { target: { value: text } });

    beforeEach(async () => {
      await open(4);
      type("word");
      await waitFor(() => expect(words()).toEqual([1, 2, 3]));
    });

    it("shows what another page did to the list", async () => {
      await removeWord(2);
      await comeBack();
      expect(words()).toEqual([1, 3]);
    });

    it("keeps out a word removed while the search runs again", async () => {
      const release = hold("searching");
      await addWord(5, later());
      await comeBack();
      h.searching = undefined;
      fireEvent.click(screen.getAllByText("Remove")[0]);
      await settle();
      await act(async () => release());
      await settle();
      expect(words()).toEqual([2, 3, 4]);
    });

    it("shows no word of a list that a sync empties while it runs", async () => {
      const release = hold("searching");
      type("another word");
      // The pause after typing, before the search starts.
      await act(() => new Promise((resolve) => setTimeout(resolve, 300)));
      for (const id of [1, 2, 3, 4]) await removeWord(id);
      await comeBack();
      h.searching = undefined;
      await act(async () => release());
      await settle();
      expect(words()).toEqual([]);
    });

    it("shows the whole list if it is cleared while it runs again", async () => {
      const release = hold("searching");
      await addWord(5, later());
      await comeBack();
      type("");
      await act(async () => release());
      await settle();
      expect(words()).toEqual([1, 2, 3, 4, 5]);
    });
  });

  it("keeps a word off the page that was removed during a reload", async () => {
    await open(3);
    const release = holdRows();
    await act(async () => h.focus.at(-1)!());
    fireEvent.click(screen.getAllByText("Remove")[0]);
    await settle();
    await act(async () => release());
    await settle();
    expect(words()).toEqual([2, 3]);
  });

  it("on web, does not bring back an outdated copy", async () => {
    h.os = "web";
    const page = await open(3);
    page.unmount();
    // As many words as before.
    await removeWord(3);
    await addWord(4, later());
    await show(<ListDetailScreen />);
    await settle();
    expect(words()).toEqual([1, 2, 4]);
  });

  it("on web, shows a word once the dictionary that has it arrives", async () => {
    h.os = "web";
    h.dictDb = { missing: 2 };
    for (const id of [1, 2, 3]) await addWord(id);
    await useListsStore.getState().load(h.userDb);
    const page = await show(<ListDetailScreen />);
    await waitFor(() => expect(words()).toEqual([1, 3]));
    h.dictDb = { missing: 0 };
    page.rerender(<ListDetailScreen />);
    await waitFor(() => expect(words()).toEqual([1, 2, 3]));
  });
});

describe("the page of all lists", () => {
  const nameField = () => screen.getByPlaceholderText<HTMLInputElement>("List name...");

  it("takes no other name while a list is being created, as that would be lost", async () => {
    await show(<ListsIndexScreen />);
    await screen.findByText("One");
    const release = holdDatabase();
    fireEvent.click(screen.getByText("New List"));
    fireEvent.change(nameField(), { target: { value: "N5" } });
    fireEvent.click(screen.getByText("Create"));
    await settle();
    expect(nameField().readOnly).toBe(true);
    expect(screen.getByText<HTMLButtonElement>("Creating...").disabled).toBe(true);
    expect(screen.getByText<HTMLButtonElement>("Cancel").disabled).toBe(true);
    await release();
    await screen.findByText("N5");
    expect(screen.queryByPlaceholderText("List name...")).toBeNull();
    fireEvent.click(screen.getByText("New List"));
    expect(nameField().readOnly).toBe(false);
    expect(nameField().value).toBe("");
  });

  it("lets a name be changed and tried again after it was refused", async () => {
    await show(<ListsIndexScreen />);
    await screen.findByText("One");
    const write = h.userDb.runAsync;
    h.userDb.runAsync = async () => {
      throw new Error("refused");
    };
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    fireEvent.click(screen.getByText("New List"));
    fireEvent.change(nameField(), { target: { value: "N5" } });
    fireEvent.click(screen.getByText("Create"));
    await settle();
    process.off("unhandledRejection", unhandled);
    expect(unhandled).toHaveBeenCalledOnce();
    h.userDb.runAsync = write;
    expect(nameField().readOnly).toBe(false);
    fireEvent.click(screen.getByText("Create"));
    await screen.findByText("N5");
  });
});

it("counts the due cards of the lists again at each visit, and after each sync or pull", async () => {
  const setDue = async (count: number) => {
    await h.userDb.runAsync("DELETE FROM srs_cards");
    for (let id = 1; id <= count; id++)
      await h.userDb.runAsync(
        `INSERT INTO srs_cards (id, entry_id, list_id, due, stability, difficulty, elapsed_days,
           scheduled_days, reps, lapses, state, created_at, updated_at)
         VALUES (?, ?, 'one', ?, 1, 1, 1, 1, 1, 0, 2, '', '')`,
        [`c${id}`, id, AT],
      );
  };
  await h.userDb.runAsync("UPDATE lists SET flashcard_mode = 'srs', configured = 1");
  await setDue(4);
  const page = await show(<ListsIndexScreen />);
  await screen.findByText("4 due");
  // Back from a session.
  await setDue(3);
  await act(async () => h.focus.forEach((effect) => effect()));
  await screen.findByText("3 due");
  await setDue(2);
  h.lastSyncAt = later();
  page.rerender(<ListsIndexScreen />);
  await screen.findByText("2 due");
  await setDue(1);
  h.lastPullAt = later();
  page.rerender(<ListsIndexScreen />);
  await screen.findByText("1 due");
});

describe("the bar of a list on the page that was left open", () => {
  const bar = () => screen.queryByText(/ of 3$/)?.textContent;
  const comeBack = async () => {
    await act(async () => h.focus.forEach((effect) => effect()));
    await settle();
  };
  const addCard = (word: number, columns: string, ...values: number[]) =>
    h.userDb.runAsync(
      `INSERT INTO srs_cards (id, entry_id, list_id, due, stability, difficulty, elapsed_days,
         scheduled_days, reps, lapses, created_at, updated_at, state, ${columns})
       VALUES (?, ?, 'one', '', 1, 1, 1, 1, 1, 0, '', '', ?, ?)`,
      [`c${word}`, word, ...values],
    );
  async function open(mode: string) {
    for (const word of [1, 2, 3]) await addWord(word);
    await h.userDb.runAsync("UPDATE lists SET configured = 1, flashcard_mode = ?", [mode]);
    await show(<ListsIndexScreen />);
    await screen.findByText("One");
    expect(bar()).toBeUndefined();
  }

  it.each([
    ["srs", 2, 0],
    ["simple_srs", 0, 1],
  ])("has what a session made of its cards (%s)", async (mode, state, stage) => {
    await open(mode);
    await addCard(1, "simple_stage", state, stage);
    await comeBack();
    expect(bar()).toBe("1+0 of 3");
    await addCard(2, "simple_stage", 1, 0);
    await comeBack();
    expect(bar()).toBe("1+1 of 3");
  });

  it("has the words passed in a list studied in order, without a failed one", async () => {
    await open("add_order");
    const drizzle = getUserDrizzle(h.userDb);
    await answerInPlace(drizzle, "one", "w1", false);
    await answerInPlace(drizzle, "one", "w2", true);
    await comeBack();
    expect(bar()).toBe("1+0 of 3");
    for (const word of ["w1", "w3"]) await answerInPlace(drizzle, "one", word, true);
    await comeBack();
    expect(bar()).toBe("3+0 of 3");
    expect(await startOver(drizzle, "one", async (rows) => rows)).toBe(true);
    await comeBack();
    expect(bar()).toBeUndefined();
  });

  it("stays as it was if the cards cannot be read", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await open("srs");
    await addCard(1, "simple_stage", 2, 0);
    await comeBack();
    const read = h.userDb.getAllAsync;
    h.userDb.getAllAsync = async () => Promise.reject(new Error("disk I/O error"));
    await comeBack();
    expect([bar(), warn.mock.calls.length]).toEqual(["1+0 of 3", 1]);
    h.userDb.getAllAsync = read;
  });
});

describe("renaming a list", () => {
  const rename = (name: "One" | "Two") =>
    fireEvent.click(screen.getAllByText("Rename")[name === "One" ? 0 : 1]);

  it("takes no typing while the name is stored, and leaves another list's field open", async () => {
    await addList("two", "Two");
    await show(<ListsIndexScreen />);
    await screen.findByText("One");
    const release = holdDatabase();
    rename("One");
    fireEvent.change(screen.getByDisplayValue("One"), { target: { value: "Uno" } });
    fireEvent.blur(screen.getByDisplayValue("Uno"));
    await settle();
    expect(screen.getByDisplayValue<HTMLInputElement>("Uno").readOnly).toBe(true);
    rename("Two");
    fireEvent.change(screen.getByDisplayValue("Two"), { target: { value: "Dos" } });
    expect(screen.getByDisplayValue<HTMLInputElement>("Dos").readOnly).toBe(false);
    await release();
    await screen.findByText("Uno");
    fireEvent.blur(screen.getByDisplayValue("Dos"));
    await screen.findByText("Dos");
    expect(await h.userDb.getAllAsync("SELECT name FROM lists ORDER BY id")).toEqual([
      { name: "Uno" },
      { name: "Dos" },
    ]);
  });
});

it("keeps a refused name of a list in its field, to be tried again", async () => {
  await show(<ListsIndexScreen />);
  fireEvent.click(await screen.findByText("Rename"));
  fireEvent.change(screen.getByDisplayValue("One"), { target: { value: "Uno" } });
  const write = h.userDb.runAsync;
  h.userDb.runAsync = async () => {
    throw new Error("refused");
  };
  const unhandled = vi.fn();
  process.on("unhandledRejection", unhandled);
  fireEvent.blur(screen.getByDisplayValue("Uno"));
  await settle();
  process.off("unhandledRejection", unhandled);
  expect(unhandled).toHaveBeenCalledOnce();
  h.userDb.runAsync = write;
  expect(screen.getByDisplayValue<HTMLInputElement>("Uno").readOnly).toBe(false);
  fireEvent.blur(screen.getByDisplayValue("Uno"));
  await screen.findByText("Uno");
});

describe("the bookmark menu", () => {
  it("shows a list together with its tick, and never those of the last word", async () => {
    await addList("two", "Two");
    await addWord(7);
    const read = h.userDb.getAllAsync;
    h.userDb.getAllAsync = async (sql, params) => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      return read(sql, params) as never;
    };
    const seen = new Set<string>();
    const watch = new MutationObserver(() => {
      if (screen.queryByText("One")) seen.add(String(screen.queryAllByText("tick").length));
    });
    watch.observe(document.body, { childList: true, subtree: true });
    const menu = await show(<BookmarkPopover visible onClose={() => {}} entryId={7} />);
    await screen.findByText("tick");
    menu.rerender(<BookmarkPopover visible={false} onClose={() => {}} entryId={8} />);
    await settle();
    expect(seen).toEqual(new Set(["1"]));
    seen.clear();
    menu.rerender(<BookmarkPopover visible onClose={() => {}} entryId={8} />);
    await settle();
    await screen.findByText("One");
    await settle();
    expect(seen).toEqual(new Set(["0"]));
    watch.disconnect();
  });

  it("does not offer a review session's list, which the next review empties", async () => {
    await addList("_smart_one", "Smart Review");
    await show(<BookmarkPopover visible onClose={() => {}} entryId={7} />);
    await screen.findByText("One");
    expect(screen.queryByText("Smart Review")).toBeNull();
  });

  it("does not offer a list that was deleted elsewhere and came back without its words", async () => {
    await addList("gone", "Gone");
    for (const entry of [1, 2])
      await h.userDb.runAsync(
        `INSERT INTO list_entries (id, list_id, entry_id, added_at, updated_at, deleted_at)
         VALUES (?, 'gone', ?, ?, ?, ?)`,
        [`gone${entry}`, entry, AT, AT, AT],
      );
    await show(<BookmarkPopover visible onClose={() => {}} entryId={7} />);
    await screen.findByText("One");
    expect(screen.queryByText("Gone")).toBeNull();
  });

  it("shows what was stored when a save is refused half way", async () => {
    // Neither the entry's insert nor the reads, only the card's.
    const write = h.userDb.runAsync;
    const read = h.userDb.getAllAsync;
    const refuse = (sql: string) => {
      if (/^insert.*srs_cards/i.test(sql)) throw new Error("refused");
    };
    h.userDb.runAsync = async (sql, params) => (refuse(sql), write(sql, params));
    h.userDb.getAllAsync = async (sql, params) => (refuse(sql), read(sql, params) as never);
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    await show(<BookmarkPopover visible onClose={() => {}} entryId={7} />);
    fireEvent.click(await screen.findByText("One"));
    await settle();
    process.off("unhandledRejection", unhandled);
    expect(unhandled).toHaveBeenCalledOnce();
    expect(await read("SELECT id FROM list_entries")).toHaveLength(1);
    expect(screen.queryByText("tick")).not.toBeNull();
    expect(h.markDirty).toHaveBeenCalled();
  });

  const createList = async (name: string) => {
    fireEvent.click(screen.getByText("New List..."));
    fireEvent.change(screen.getByPlaceholderText("List name..."), { target: { value: name } });
    const create = screen.getByText("Create");
    fireEvent.click(create);
    fireEvent.click(create);
    await settle();
  };
  const words = (sql = "deleted_at IS NULL") =>
    h.userDb.getAllAsync(
      `SELECT l.name, e.entry_id, e.kanji_literal FROM list_entries e
       JOIN lists l ON l.id = e.list_id WHERE e.${sql}`,
    );

  it.each([
    ["word", { entryId: 7 }, { entry_id: 7, kanji_literal: null }],
    ["kanji", { kanjiLiteral: "食" }, { entry_id: 0, kanji_literal: "食" }],
  ])("makes one list with the %s in it, however often Create is tapped", async (_, of, saved) => {
    const toggled = vi.fn();
    await useListsStore.getState().load(h.userDb); // without the lists of the test before
    await show(<BookmarkPopover visible onClose={() => {}} {...of} onListToggled={toggled} />);
    await createList(" N5 ");
    expect(await h.userDb.getAllAsync("SELECT name FROM lists WHERE id <> 'one'")).toEqual([
      { name: "N5" },
    ]);
    expect(screen.getAllByText("N5")).toHaveLength(1);
    expect(await words()).toEqual([{ name: "N5", ...saved }]);
    expect(screen.getAllByText("tick")).toHaveLength(1);
    expect(toggled.mock.calls.map(([, added]) => added)).toEqual([true]);
    expect(useListsStore.getState().lists.find((list) => list.name === "N5")?.entryCount).toBe(1);

    fireEvent.click(screen.getByText("N5"));
    await settle();
    expect(await words()).toEqual([]);
    expect(screen.queryByText("tick")).toBeNull();
  });

  it("shows the new list without the word if that could not be saved", async () => {
    const write = h.userDb.runAsync;
    h.userDb.runAsync = async (sql, params) => {
      if (/insert into "?list_entries/i.test(sql)) throw new Error("refused");
      return write(sql, params);
    };
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    await show(<BookmarkPopover visible onClose={() => {}} entryId={7} />);
    await createList("N5");
    process.off("unhandledRejection", unhandled);
    expect(unhandled).toHaveBeenCalledOnce();
    expect([screen.queryByText("N5"), screen.queryByText("tick")]).toEqual([
      expect.anything(),
      null,
    ]);
    h.userDb.runAsync = write;
    fireEvent.click(screen.getByText("N5"));
    await settle();
    expect(await words()).toHaveLength(1);
  });

  it("takes no other name while a list is being created, as that would be lost", async () => {
    await show(<BookmarkPopover visible onClose={() => {}} entryId={7} />);
    await screen.findByText("One");
    const release = holdDatabase();
    fireEvent.click(screen.getByText("New List..."));
    const name = screen.getByPlaceholderText<HTMLInputElement>("List name...");
    fireEvent.change(name, { target: { value: "N5" } });
    fireEvent.click(screen.getByText("Create"));
    await settle();
    expect(name.readOnly).toBe(true);
    expect(screen.getByText("Creating...").closest('[aria-disabled="true"]')).not.toBeNull();
    await release();
    await screen.findByText("N5");
  });
});

it.each([
  ["word", () => useQuickBookmark(7, false)],
  ["kanji", () => useQuickBookmarkKanji("食", false)],
])("a %s saved with one tap is sent with the next sync", async (_what, useBookmark) => {
  await useListsStore.getState().load(h.userDb);
  setLastUsedListId("one");
  const { result } = renderHook(useBookmark);
  await act(() => result.current.handlePress());
  expect(await h.userDb.getAllAsync("SELECT id FROM list_entries")).toHaveLength(1);
  expect(h.markDirty).toHaveBeenCalled();
});

describe("the kanji page", () => {
  it("keeps the story in the editor until it is stored", async () => {
    await show(<KanjiDetail literal="食" />);
    fireEvent.click(await screen.findByText(/Tap to add/));
    const write = h.userDb.runAsync;
    h.userDb.runAsync = async () => {
      throw new Error("refused");
    };
    fireEvent.click(screen.getByText("save story"));
    await screen.findByText(/did not save/);
    h.userDb.runAsync = write;
    const release = holdDatabase();
    fireEvent.click(screen.getByText("save story"));
    await settle();
    expect(screen.queryByText(/did not save/)).toBeNull();
    await release();
    await waitFor(() => expect(screen.queryByText("save story")).toBeNull());
    expect(await h.userDb.getAllAsync("SELECT mnemonic FROM user_kanji_notes")).toEqual([
      { mnemonic: "My story" },
    ]);
  });

  it("takes no more typing while it is saving, as that would be lost", async () => {
    await show(<KanjiDetail literal="食" />);
    const write = h.userDb.runAsync;
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    h.userDb.runAsync = async (sql, params) => {
      await held;
      return write(sql, params);
    };
    fireEvent.click(await screen.findByText(/Tap to add/));
    fireEvent.click(screen.getByText("save story"));
    fireEvent.click(screen.getByText("pencil"));
    const keyword = screen.getByPlaceholderText<HTMLInputElement>("eat");
    fireEvent.change(keyword, { target: { value: "dine" } });
    fireEvent.blur(keyword);
    await settle();
    expect(screen.getByText<HTMLButtonElement>("save story").disabled).toBe(true);
    expect(keyword.readOnly).toBe(true);
    await act(async () => release());
    await screen.findByText("dine");
    expect(await h.userDb.getAllAsync("SELECT mnemonic, keyword FROM user_kanji_notes")).toEqual([
      { mnemonic: "My story", keyword: "dine" },
    ]);
  });

  it("shows a story written elsewhere when it is come back to", async () => {
    await show(<KanjiDetail literal="食" />);
    await screen.findByText(/Tap to add/);
    await h.userDb.runAsync(
      "INSERT INTO user_kanji_notes (literal, mnemonic, keyword, updated_at) VALUES ('食', 'Theirs', 'dine', '')",
    );
    fireEvent.click(screen.getByText("pencil"));
    await act(async () => h.focus.forEach((focus) => focus()));
    await screen.findByText("Theirs");
    // Left as it was opened, which says nothing about the keyword that has come since.
    fireEvent.blur(screen.getByPlaceholderText("eat"));
    await screen.findByText("dine");
    expect(
      await h.userDb.getAllAsync("SELECT mnemonic, keyword, deleted_at FROM user_kanji_notes"),
    ).toEqual([{ mnemonic: "Theirs", keyword: "dine", deleted_at: null }]);
  });

  it("keeps a keyword in its field until it is stored", async () => {
    await show(<KanjiDetail literal="食" />);
    await screen.findByText(/Tap to add/);
    fireEvent.click(screen.getByText("pencil"));
    fireEvent.change(screen.getByPlaceholderText("eat"), { target: { value: "dine" } });
    const write = h.userDb.runAsync;
    h.userDb.runAsync = async () => {
      throw new Error("refused");
    };
    fireEvent.blur(screen.getByPlaceholderText("eat"));
    await screen.findByText(/did not save/);
    expect(screen.getByDisplayValue("dine")).toBeTruthy();
    h.userDb.runAsync = write;
    const release = holdDatabase();
    fireEvent.blur(screen.getByPlaceholderText("eat"));
    await settle();
    expect(screen.queryByText(/did not save/)).toBeNull();
    await release();
    await screen.findByText("dine");
    expect(await h.userDb.getAllAsync("SELECT keyword FROM user_kanji_notes")).toEqual([
      { keyword: "dine" },
    ]);
  });
});
