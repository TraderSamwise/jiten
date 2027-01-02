// @vitest-environment jsdom

/** Searches on the dictionary screen that end after the field, the mode or the dictionary changed. */
import React, { useImperativeHandle } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useSearchStore, type SearchMode } from "@/stores/search";

const h = vi.hoisted(() => ({
  keepsRowInPlace: true,
  scrollToOffset: vi.fn(),
  databases: { dictDb: null as unknown, extendedDb: null as unknown, isReady: true } as object,
  params: {} as object,
  push: null as unknown as (path: string) => void,
  useSearchInAddress: vi.fn(),
  announce: vi.fn(),
  firstWord: undefined as string | undefined,
  firstName: undefined as object | undefined,
  small: null as { text: string } | null,
  /** What every query waits for before it answers. */
  answer: Promise.resolve(),
  /** Whether the screen still waits for its last search for a word or a name. */
  isWanted: undefined as (() => boolean) | undefined,
}));

vi.mock("react-native", () => {
  const Box = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>;
  return {
    View: Box,
    ScrollView: Box,
    Pressable: ({ children, onPress }: { children?: React.ReactNode; onPress: () => void }) => (
      <button onClick={onPress}>{children}</button>
    ),
    ActivityIndicator: () => <i>busy</i>,
    Platform: { OS: "web" },
    SectionList: (props: any) => {
      const { sections, renderItem, ListHeaderComponent, ListEmptyComponent, ref } = props;
      const scrollTo = ({ y, animated }: any) => h.scrollToOffset({ offset: y, animated });
      useImperativeHandle(ref, () => ({ getScrollResponder: () => ({ scrollTo }) }));
      return (
        <div>
          {ListHeaderComponent}
          {sections.length === 0
            ? ListEmptyComponent
            : sections.flatMap((s: any) =>
                s.data.map((item: any) => <p key={item.id}>{renderItem({ item, section: s })}</p>),
              )}
        </div>
      );
    },
    useWindowDimensions: () => ({ width: 400, height: 800 }),
  };
});
vi.mock("@shopify/flash-list", () => ({
  FlashList: (props: any) => {
    const { data, renderItem, keyExtractor, ListEmptyComponent, ref } = props;
    h.keepsRowInPlace = !props.maintainVisibleContentPosition?.disabled;
    useImperativeHandle(ref, () => ({ scrollToOffset: h.scrollToOffset }));
    return (
      <div>
        {data.length === 0
          ? ListEmptyComponent
          : data.map((item: any) => <p key={keyExtractor(item)}>{renderItem({ item })}</p>)}
      </div>
    );
  },
}));
vi.mock("expo-router", () => {
  const router = { push: (path: string) => h.push(path) };
  return {
    useRouter: () => router,
    useLocalSearchParams: () => h.params,
    useNavigation: () => ({ isFocused: () => true, addListener: () => () => {} }),
  };
});
vi.mock("@/lib/announce", () => ({ announce: h.announce }));
vi.mock("@/hooks/useSearchInAddress", () => ({ useSearchInAddress: h.useSearchInAddress }));
vi.mock("@/components/ui/text", () => ({
  Text: ({ children }: { children?: React.ReactNode }) => <span>{children}</span>,
}));
vi.mock("@/components/ui/button", () => ({
  Button: ({ label, onPress }: any) => <button onClick={onPress}>{label}</button>,
}));
vi.mock("@/components/EntryCard", () => ({
  EntryCard: ({ entry, showsMarks }: any) => entry.id + (showsMarks ? " with its marks" : ""),
}));
vi.mock("@/components/GlossGroupCard", () => ({ GlossGroupCard: () => null }));
vi.mock("@/components/KanjiCard", () => ({ KanjiCard: ({ kanji }: any) => kanji.literal }));
vi.mock("@/components/NameCard", () => ({ NameCard: ({ name }: any) => name.id }));
vi.mock("@/components/CounterCard", () => ({
  CounterCard: ({ counter }: any) => counter.counterId,
}));
vi.mock("@/db/provider", () => ({ useDatabase: () => h.databases }));
vi.mock("@/components/DictUpdateOffer", () => ({ DictUpdateOffer: () => null }));
vi.mock("@/hooks/useSmallDictionary", () => ({ useSmallDictionary: () => h.small }));
vi.mock("@/lib/icons", () => ({ X: () => null }));
vi.mock("@/db/search", () => ({
  searchDictionary: async (
    _db: unknown,
    query: string,
    _limit: number,
    _extDb: unknown,
    isWanted: () => boolean,
  ) => {
    h.isWanted = isWanted;
    await h.answer;
    const { firstWord, firstName } = h;
    return { japanese: firstName ? [] : [{ id: `word ${query}` }], firstWord, firstName };
  },
}));
vi.mock("@/db/name-search", () => ({
  searchNames: async (
    _db: unknown,
    query: string,
    _limit: number,
    filter: string,
    isWanted: () => boolean,
  ) => {
    h.isWanted = isWanted;
    await h.answer;
    return [{ id: `name ${query}${filter === "all" ? "" : ` (${filter})`}` }];
  },
}));
vi.mock("@/db/counter-search", () => ({
  searchCounters: async (_extDb: unknown, _dictDb: unknown, query: string) => {
    await h.answer;
    return [{ counterId: `counter ${query}` }];
  },
}));

import { noteNotStored, NotStoredError } from "@/db/not-stored";
import SearchScreen from "@/app/(tabs)/dictionary/index";

/** Two radicals, 猫 with the first of them, and 犬 for any other search. */
const dictionary = () => ({
  getFirstAsync: async (_sql: string, [literal]: string[]) => {
    await h.answer;
    return literal === "猫" ? { literal } : null;
  },
  getAllAsync: async (sql: string, params: unknown[] = []) => {
    if (sql.includes("DISTINCT radical FROM")) return [{ radical: "艹" }, { radical: "田" }];
    await h.answer;
    if (sql.includes("kanji_radicals")) return [{ literal: params[0] === "艹" ? "猫" : "畑" }];
    return [{ literal: "犬" }];
  },
});

const push = vi.fn();
const settle = () => act(() => vi.advanceTimersByTimeAsync(300));
const text = () => document.body.textContent;
const store = () => useSearchStore.getState();

async function type(query: string) {
  act(() => store().setQuery(query));
  await settle();
}

async function open(mode: SearchMode) {
  act(() => store().setSearchMode(mode));
  const view = render(<SearchScreen />);
  await settle();
  return view;
}

/** Searches from now on are still running until the result is called. */
function hold(): () => Promise<void> {
  let release = () => {};
  h.answer = new Promise((resolve) => (release = resolve));
  return async () => {
    release();
    await settle();
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  h.databases = { dictDb: dictionary(), extendedDb: {}, isReady: true };
  h.params = {};
  h.answer = Promise.resolve();
  h.firstWord = h.firstName = undefined;
  h.push = push.mockClear();
});
afterEach(() => {
  cleanup();
  act(() => store().clear());
  vi.useRealTimers();
});

describe.each([
  ["normal", "word neko with its marks", "Type to search the dictionary"],
  ["kanji", "犬", "Search by English meaning or Japanese reading"],
  ["names", "name neko", "Search Japanese names"],
  ["counter", "counter neko", "Search counters by word, reading, or meaning"],
] as const)("a search in %s mode", (mode, result, hint) => {
  it("shows what it found", async () => {
    await open(mode);
    await type("neko");
    expect(text()).toContain(result);
    expect(text()).not.toContain("busy");
  });

  it("says that it failed, and tries again", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const page = await open(mode);
    h.answer = Promise.reject(new Error("disk I/O error"));
    h.answer.catch(() => {});
    await type("neko");
    expect(text()).toContain("The search failed: disk I/O error");
    expect(text()).not.toMatch(/No .* found|busy/);
    // Whatever other data opens meanwhile.
    h.databases =
      mode === "kanji"
        ? { ...h.databases, extendedDb: {} }
        : mode === "normal"
          ? h.databases
          : { ...h.databases, dictDb: dictionary() };
    page.rerender(<SearchScreen />);
    await settle();
    expect(text()).toContain("The search failed: disk I/O error");
    h.answer = Promise.resolve();
    fireEvent.click(screen.getByText("Try again"));
    expect(text()).toContain("busy");
    expect(text()).not.toMatch(/No .* found/);
    await settle();
    expect(text()).toContain(result);
    expect(text()).not.toContain("failed");
  });

  it("shows nothing once the field was cleared", async () => {
    await open(mode);
    const answer = hold();
    await type("neko");
    expect(text()).toContain("busy");
    await type("");
    expect(text()).not.toContain("busy");
    await answer();
    expect(text()).toContain(hint);
    expect(text()).not.toContain(result);
  });

  it("searches in another mode for what was typed, and leaves no older answer there", async () => {
    await open(mode);
    const answer = hold();
    await type("neko");
    const next = mode === "kanji" ? "radical" : "kanji";
    act(() => store().setSearchMode(next));
    await settle();
    await answer();
    expect(text()).toContain(next === "radical" ? "Select radicals above" : "犬");
    expect(text()).not.toContain("busy");
    act(() => store().setSearchMode(mode));
    expect(text()).toContain("busy");
    expect(text()).not.toMatch(/No .* found/);
    expect(text()).not.toContain(result);
    await settle();
    expect(text()).toContain(result);
    expect(text()).not.toContain("busy");
  });
});

it.each([
  ["a word", "normal", "the next letter", () => store().setQuery("neko")],
  ["a word", "normal", "another mode", () => store().setSearchMode("kanji")],
  ["a word", "normal", "leaving the page", () => cleanup()],
  ["a name", "names", "the next letter", () => store().setQuery("neko")],
  ["a name", "names", "a tap on another group", () => store().setNameFilter("place")],
  ["a name", "names", "another mode", () => store().setSearchMode("kanji")],
  ["a name", "names", "leaving the page", () => cleanup()],
] as const)("a search for %s in %s mode can stop at %s", async (_what, mode, _when, go) => {
  await open(mode);
  const answer = hold();
  await type("nek");
  expect(h.isWanted?.()).toBe(true);
  const { isWanted } = h;
  act(go);
  expect(isWanted?.()).toBe(false);
  await answer();
});

it("does not show words found before for what was typed in another mode since", async () => {
  await open("normal");
  await type("neko");
  act(() => store().setSearchMode("kanji"));
  await type("inu");
  act(() => store().setSearchMode("normal"));
  expect(text()).not.toContain("word neko");
  await settle();
  expect(text()).toContain("word inu");
});

it.each([
  ["normal", "neko"],
  ["names", "cat"],
] as const)("in %s mode has %s in its address after a search for both", async (mode, kept) => {
  h.params = { q: "cat" };
  await open(mode);
  await type("neko");
  expect(h.useSearchInAddress).toHaveBeenLastCalledWith(kept, expect.any(Function));
});

it.each([
  ["normal", () => store().setQuery("neko"), "word neko"],
  ["kanji", () => store().setQuery("neko"), "犬"],
  ["kanji", () => store().setQuery("猫"), "猫"],
  ["radical", () => store().setSelectedRadicals(["艹"]), "猫"],
] as const)(
  "a screen closed during its search in %s mode leaves no spinner on the one below",
  async (mode, search, result) => {
    await open(mode);
    act(search);
    await settle();
    const answer = hold();
    const above = render(<SearchScreen />);
    await settle();
    expect(text()).toContain("busy");
    above.unmount();
    await answer();
    expect(text()).toContain(result);
    expect(text()).not.toContain("busy");
  },
);

it("shows the name that a text begins with", async () => {
  await open("normal");
  h.firstWord = "田中";
  h.firstName = { id: "name 田中" };
  await type("田中さんが来た");
  expect(text()).toContain("No entry for the whole text. Results for 田中:name 田中");
  await settle();
  await settle();
  expect(h.announce).toHaveBeenLastCalledWith(
    "No entry for the whole text. Results for 田中: 1 result",
  );
});

it("has an example of each kind on the first page, until something is typed", async () => {
  await open("normal");
  const shown = () => ["water", "食べる", "arigatou"].filter((each) => screen.queryByText(each));
  expect(shown()).toHaveLength(3);
  fireEvent.click(screen.getByText("食べる"));
  await settle();
  expect(text()).toContain("word 食べる");
  expect(store().query).toBe("食べる");
  await type("neko");
  expect(shown()).toEqual([]);
});

it("says for which word the results are if no entry is for the whole text", async () => {
  await open("normal");
  h.firstWord = "東京";
  await type("東京に行く");
  expect(text()).toContain("No entry for the whole text. Results for 東京:word 東京に行く");
  await settle();
  await settle();
  expect(h.announce).toHaveBeenLastCalledWith(
    "No entry for the whole text. Results for 東京: 1 result",
  );
  h.small = { text: "Only common words." };
  await type("鰯雲");
  expect(text()).toContain("Results for 東京:Only common words.word 鰯雲");
  await settle();
  await settle();
  expect(h.announce).toHaveBeenLastCalledWith(
    "No entry for the whole text. Only common words. Results for 東京: 1 result",
  );
  h.small = null;
  h.firstWord = undefined;
  await type("東京");
  await settle();
  await settle();
  expect(h.announce).toHaveBeenLastCalledWith("1 result");
  expect(text()).not.toContain("No entry");
});

describe("the names of one group", () => {
  const tap = (group: string) => act(async () => void fireEvent.click(screen.getByText(group)));
  const answerAtOnce = () => act(() => vi.advanceTimersByTimeAsync(1));

  it("go at once when another is tapped, and its own are asked for without a pause", async () => {
    await open("names");
    await type("osaka");
    expect(text()).toContain("name osaka");
    const answer = hold();
    await tap("Places");
    expect(text()).not.toContain("name osaka");
    expect(text()).toContain("busy");
    expect(text()).not.toContain("No names found");
    await answer();
    expect(text()).toContain("name osaka (place)");
    expect(text()).not.toContain("busy");
    await tap("All");
    await answerAtOnce();
    expect(text()).toMatch(/name osaka(?! \()/);
  });

  it("are those of the last tap, whatever answers last", async () => {
    await open("names");
    await type("osaka");
    const places = hold();
    await tap("Places");
    await answerAtOnce();
    const people = hold();
    await tap("People");
    await answerAtOnce();
    await people();
    expect(text()).toContain("name osaka (person)");
    await places();
    expect(text()).toContain("name osaka (person)");
    expect(text()).not.toContain("(place)");
  });

  it("stay if their own button is tapped again", async () => {
    await open("names");
    await type("osaka");
    await tap("All");
    expect(text()).toContain("name osaka");
    expect(text()).not.toContain("busy");
  });
});

it.each(["normal", "kanji", "names", "counter"] as const)(
  "what is found in %s mode is read from the top, and not from a row of the last search",
  async (mode) => {
    const page = await open(mode);
    await type("neko");
    if (mode !== "normal") expect(h.keepsRowInPlace).toBe(false);
    h.scrollToOffset.mockClear();
    const answer = hold();
    await type("inu");
    // The old ones stay until then, where somebody may be reading.
    expect(h.scrollToOffset).not.toHaveBeenCalled();
    await answer();
    expect(h.scrollToOffset).toHaveBeenCalledExactlyOnceWith({ offset: 0, animated: false });
    // The same search, with a space behind it or in a newer file, under somebody who reads.
    await type("inu ");
    h.databases = { dictDb: dictionary(), extendedDb: {}, isReady: true };
    page.rerender(<SearchScreen />);
    await settle();
    expect(h.scrollToOffset).toHaveBeenCalledOnce();
  },
);

describe("a search by radicals", () => {
  const radical = (name: string) => fireEvent.click(screen.getAllByText(name)[0]);

  it("keeps what was typed before, for the next mode", async () => {
    await open("normal");
    await type("neko");
    act(() => store().setSearchMode("radical"));
    await settle();
    expect(text()).toContain("Select radicals above");
    expect(text()).not.toContain("busy");
    act(() => store().setSearchMode("names"));
    await settle();
    expect(text()).toContain("name neko");
  });

  it("lets go of all radicals at once", async () => {
    await open("radical");
    expect(screen.queryByText("Clear")).toBeNull();
    radical("艹");
    radical("田");
    await settle();
    expect(text()).toContain("艹 田");
    fireEvent.click(screen.getByText("Clear"));
    await settle();
    expect(store().selectedRadicals).toEqual([]);
    expect(text()).toContain("Select radicals above");
  });

  it("shows nothing once the radical was taken back", async () => {
    await open("radical");
    const answer = hold();
    radical("艹");
    await settle();
    expect(text()).toContain("busy");
    radical("艹");
    await answer();
    expect(text()).toContain("Select radicals above");
    expect(text()).not.toContain("猫");
  });

  it("does not show an older answer over a newer one", async () => {
    await open("radical");
    const older = hold();
    radical("艹");
    radical("艹");
    h.answer = Promise.resolve();
    radical("田");
    await settle();
    expect(text()).toContain("畑");
    await older();
    expect(text()).toContain("畑");
    expect(text()).not.toContain("猫");
  });

  it("leaves nothing in kanji mode once that was chosen", async () => {
    await open("radical");
    const answer = hold();
    radical("艹");
    await settle();
    act(() => store().setSearchMode("kanji"));
    await answer();
    expect(text()).toContain("Search by English");
    expect(text()).not.toContain("猫");
  });
});

describe("a search for a single kanji", () => {
  const PAGE = `/dictionary/kanji/${encodeURIComponent("猫")}`;

  it("opens its page, and shows it on coming back", async () => {
    await open("kanji");
    await type("猫");
    expect(push.mock.calls).toEqual([[PAGE]]);
    expect(text()).toBe("猫");
  });

  it("is listed if it was typed in another mode, and opens no page", async () => {
    await open("normal");
    await type("猫");
    act(() => store().setSearchMode("kanji"));
    await settle();
    expect(text()).toContain("猫");
    expect(push).not.toHaveBeenCalled();
  });

  it("does not say that nothing was found while it is running", async () => {
    await open("kanji");
    const answer = hold();
    await type("猫");
    expect(text()).not.toContain("No kanji found");
    await answer();
    expect(text()).toBe("猫");
  });

  it("says so if there is no such kanji", async () => {
    await open("kanji");
    await type("inu");
    await type("㐂");
    expect(push).not.toHaveBeenCalled();
    expect(text()).toBe("No kanji found");
  });

  it("opens no page once the field was cleared", async () => {
    await open("kanji");
    const answer = hold();
    await type("猫");
    await type("");
    await answer();
    expect(push).not.toHaveBeenCalled();
    expect(text()).toContain("Search by English");
  });

  it("opens its page once when the full dictionary arrives", async () => {
    const view = await open("kanji");
    await type("猫");
    // An input method can report the same text again.
    await type("猫");
    h.databases = { ...h.databases, dictDb: dictionary() };
    view.rerender(<SearchScreen />);
    await settle();
    expect(push).toHaveBeenCalledOnce();
    expect(text()).toBe("猫");
  });

  it("opens its page once when the screen is built again, as after a hand-over on web", async () => {
    const view = await open("kanji");
    await type("猫");
    view.unmount();
    render(<SearchScreen />);
    await settle();
    expect(push).toHaveBeenCalledOnce();
  });

  it("opens its page again when it is typed again", async () => {
    await open("kanji");
    await type("猫");
    await type("");
    await type("猫");
    expect(push).toHaveBeenCalledTimes(2);
  });
});

it("says that a search by component failed, and tries again", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  await open("radical");
  h.answer = Promise.reject(new Error("disk I/O error"));
  h.answer.catch(() => {});
  act(() => store().setSelectedRadicals(["艹"]));
  await settle();
  expect(text()).toContain("The search failed: disk I/O error");
  h.answer = Promise.resolve();
  fireEvent.click(screen.getByText("Try again"));
  await settle();
  expect(text()).toContain("猫");
});

it("says that the components could not be read, and tries again", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const readable = dictionary();
  let isReadable = false;
  const getAllAsync = async (sql: string, params?: unknown[]) => {
    if (!isReadable && sql.includes("DISTINCT radical FROM")) throw new Error("disk I/O error");
    return readable.getAllAsync(sql, params);
  };
  h.databases = { ...h.databases, dictDb: { ...readable, getAllAsync } };
  await open("radical");
  act(() => store().setSelectedRadicals(["艹"]));
  await settle();
  expect(text()).toContain("The components could not be loaded: disk I/O error");
  expect(text()).toContain("猫");
  isReadable = true;
  fireEvent.click(screen.getByText("Try again"));
  await settle();
  expect(text()).toContain("田");
  expect(text()).toContain("猫");
  expect(text()).not.toMatch(/could not|busy/);
});

it("says why the data of names is not tried again in this tab", async () => {
  h.databases = {
    dictDb: dictionary(),
    extendedDb: null,
    isReady: true,
    backgroundStatus: [{ key: "extended", state: "error" }],
  };
  noteNotStored("extended", "Names and counters", new NotStoredError(new RangeError("too big")));
  await open("names");
  expect(text()).toContain("not enough memory for it. Close other tabs");
  expect(screen.queryByText("Try again")).toBeNull();
  sessionStorage.clear();
});

it.each(["names", "counter"] as const)(
  "says in %s mode whether its data is still to come or could not be loaded",
  async (mode) => {
    const retryBackgroundDownloads = vi.fn();
    const without = (state: string) => ({
      dictDb: dictionary(),
      extendedDb: null,
      isReady: true,
      backgroundStatus: [{ key: "extended", state }],
      retryBackgroundDownloads,
    });
    h.databases = without("downloading");
    const page = await open(mode);
    expect(text()).toContain("once its data is downloaded");
    h.databases = without("error");
    page.rerender(<SearchScreen />);
    expect(text()).toContain("its data could not be loaded");
    fireEvent.click(screen.getByText("Try again"));
    expect(retryBackgroundDownloads).toHaveBeenCalledOnce();
  },
);

it.each(["normal", "kanji", "radical"] as const)(
  "searches for the words of a link, also after a search in %s mode",
  async (mode) => {
    await open(mode);
    if (mode !== "radical") await type("inu");
    act(() => h.useSearchInAddress.mock.lastCall![1]("neko"));
    await settle();
    expect(text()).toContain("word neko");
  },
);
