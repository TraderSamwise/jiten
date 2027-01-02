// @vitest-environment jsdom

/** Everything that can be pressed or typed into says what it is, on every main page. */
import React from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  closePage,
  openDatabases,
  openPage,
  pressKey,
  settle,
  visited,
  tapPercentage,
  type UserDb,
} from "./real-pages";

vi.mock("@/lib/env", () => ({ env: { API_BASE_URL: "http://localhost" } }));
let heardAloud: (words: string) => void;
vi.mock("@/lib/voice-recognition", () => ({
  useVoiceRecognition: ({ onResult }: { onResult: (words: string) => void }) => {
    heardAloud = onResult;
    return { isListening: true };
  },
  isVoiceRecognitionAvailable: () => true,
  requestVoicePermissions: async () => true,
}));
const batch = vi.hoisted(() => {
  const round = {
    entry: { id: 1 },
    readings: ["ねこ"],
    sentence: {
      sentence: "猫がいる。",
      targetSurface: "猫",
      targetReading: "ねこ",
      english: "There is a cat.",
    },
    question: {
      sentence: "猫がいる。",
      answerSurface: "猫",
      answerReading: "ねこ",
      english: "There is a cat.",
      hint: "",
    },
    options: [
      { word: "猫", surface: "猫", reading: "ねこ" },
      { word: "犬", surface: "犬", reading: "いぬ" },
    ],
    answerIndex: 0,
  };
  const none = () => {};
  const state = { rounds: [round, round], ensureAhead: none, reset: none, start: async () => 2 };
  return () => state;
});
vi.mock("@/hooks/useContextSentences", () => ({
  useContextSentences: batch,
  toPlayableEntries: (entries: unknown[]) => entries,
}));
vi.mock("@/hooks/useFillBlankQuestions", () => ({ useFillBlankQuestions: batch }));

import DictionaryScreen from "@/app/(tabs)/dictionary/index";
import LearnScreen from "@/app/(tabs)/learn/index";
import NodeScreen from "@/app/(tabs)/learn/node";
import RtkScreen from "@/app/(tabs)/learn/rtk";
import ConnectGameScreen from "@/app/(tabs)/lists/connect-game";
import ContextGameScreen from "@/app/(tabs)/lists/context-game";
import FillBlankScreen from "@/app/(tabs)/lists/fill-blank";
import ListScreen from "@/app/(tabs)/lists/[id]";
import ListsScreen from "@/app/(tabs)/lists/index";
import MarkedForReviewScreen from "@/app/(tabs)/lists/marked-for-review";
import StatsScreen from "@/app/(tabs)/lists/stats";
import StudyScreen from "@/app/(tabs)/lists/study";
import TypingGameScreen from "@/app/(tabs)/lists/typing-game";
import BookScreen from "@/app/(tabs)/reader/[bookId]";
import BrowseScreen from "@/app/(tabs)/reader/browse";
import BrowseSyosetuScreen from "@/app/(tabs)/reader/browse-syosetu";
import LibraryScreen from "@/app/(tabs)/reader/index";
import SettingsScreen from "@/app/(tabs)/settings";
import SignInScreen from "@/app/sign-in";
import SignUpScreen from "@/app/sign-up";
import { DayReviewDetail } from "@/components/DayReviewDetail";
import { DictionaryHeader } from "@/components/DictionaryHeader";
import { DictionaryPopup } from "@/components/DictionaryPopup";
import { ErrorScreen } from "@/components/ErrorScreen";
import { FlashcardSettingsModal } from "@/components/FlashcardSettingsModal";
import { KanjiDetail } from "@/components/KanjiDetail";
import { NameDetail } from "@/components/NameDetail";
import { StudyProgressBar } from "@/components/ProgressBar";
import { WordDetail } from "@/components/WordDetail";
import { useBookmarkStore } from "@/stores/bookmarks";
import { useFlagsStore } from "@/stores/flags";
import { useListsStore } from "@/stores/lists";
import { useSearchStore } from "@/stores/search";

let db: UserDb;
beforeEach(async () => {
  db = await openDatabases();
  await db.runAsync(
    "INSERT INTO review_marks (id, entry_id, list_id, marked_at) VALUES ('m', 1, 'l', ?)",
    [new Date().toISOString()],
  );
  await useListsStore.getState().load(db);
});
afterEach(() => {
  // Or the next test would find the typing game under way.
  screen.queryAllByRole("button", { name: "Close" }).forEach((each) => fireEvent.click(each));
  closePage();
  useSearchStore.setState({ searchMode: "normal", query: "" });
});

const CONTROLS = "button, a, input, textarea, [role=button], [tabindex='0']";
const isUnseen = (each: Element) => getComputedStyle(each).visibility === "hidden";
/** What react-native-web puts right before and after an open dialog, to keep the focus in it. */
const isFocusGuard = (each: Element) =>
  each.matches(":is([role=presentation], [role=none]):empty") &&
  [each.previousElementSibling, each.nextElementSibling].some((beside) =>
    beside?.querySelector("[aria-modal]"),
  );

/** The controls on the screen that do not say what they are, or what they do. */
function nameless() {
  const controls = [...document.querySelectorAll(CONTROLS)].filter(
    (each) => !isUnseen(each) && !isFocusGuard(each),
  );
  expect(controls.length).toBeGreaterThan(0);
  return controls
    .filter((each) => {
      const label = each.getAttribute("aria-label");
      const isField = each.matches("input, textarea");
      const hasRole = isField || each.matches("button, a[href], [role=link]");
      const isNested = !!each.parentElement!.closest("button, a");
      // A placeholder goes away, and a sign such as "+" or "✕" is no name.
      const isNamed = /\p{L}{2}|\p{Lo}|\d/u.test(
        (isField ? label : (label ?? each.textContent)) ?? "",
      );
      return !hasRole || isNested || !isNamed;
    })
    .map((each) => each.outerHTML);
}

const header = { options: {}, route: { name: "word/[id]", key: "1" } };
const Header = () => (
  <DictionaryHeader {...(header as unknown as React.ComponentProps<typeof DictionaryHeader>)} />
);
const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
const retry = { label: "Try again", onPress() {} };
const LIST = { listId: "l" };
const FlashcardSettings = () => <FlashcardSettingsModal visible onClose={() => {}} listId="l" />;

describe("every control has a name", () => {
  beforeEach(() => useFlagsStore.setState({ account: ["rtk", "syosetu"] }));
  /** The page, its address, and what is pressed on it one after the other. */
  it.each<[string, React.ReactElement, Record<string, string>, ...string[]]>([
    ["the header of the dictionary", <Header key="" />, {}],
    ["a word", <WordDetail key="" entryId={1} />, {}],
    ["a name", <NameDetail key="" nameId={1} />, {}],
    ["a kanji", <KanjiDetail key="" literal="猫" />, {}, "Components", "Edit keyword: none"],
    ["the lists", <ListsScreen key="" />, {}, "New List"],
    ["a list", <ListScreen key="" />, { id: "l" }, "List menu"],
    ["the flashcard settings", <FlashcardSettings key="" />, {}, "FSRS", "Simple SRS"],
    ["the flags", <MarkedForReviewScreen key="" />, LIST, "Today1"],
    ["the statistics", <StatsScreen key="" />, LIST],
    ["the connect game", <ConnectGameScreen key="" />, LIST, "Start"],
    ["the study page", <StudyScreen key="" />, LIST, "Study menu"],
    ["the typing game", <TypingGameScreen key="" />, LIST, "Start", "Settings"],
    ["Read in Context", <ContextGameScreen key="" />, LIST, "Start", "Settings"],
    ["Fill in the Blank", <FillBlankScreen key="" />, LIST, "Start", "Settings"],
    ["the learn tab", <LearnScreen key="" />, {}],
    ["the course", <RtkScreen key="" />, {}, "Review"],
    ["a node of the course", <NodeScreen key="" />, { unit: "1", node: "0" }],
    ["the library", <LibraryScreen key="" />, {}],
    ["the search for books", <BrowseScreen key="" />, {}],
    ["the search for novels", <BrowseSyosetuScreen key="" />, {}],
    ["a book", <BookScreen key="" />, { bookId: "b" }, "Reader settings", "Advanced furigana"],
    ["the settings", <SettingsScreen key="" />, {}],
    ["signing in", <SignInScreen key="" />, {}],
    ["signing up", <SignUpScreen key="" />, {}],
    ["an error", <ErrorScreen key="" source="" message="" primaryAction={retry} />, {}],
  ])("on %s", async (_, page, address, ...presses) => {
    await openPage(page, address);
    expect(nameless()).toEqual([]);
    for (const name of presses) {
      fireEvent.click(screen.getByRole("button", { name }));
      await settle(60);
      expect(nameless()).toEqual([]);
    }
  });

  it("and one without is found in an open menu, also if it is empty like a focus guard", async () => {
    await openPage(<ListScreen />, { id: "l" });
    fireEvent.click(button("List menu"));
    await settle(60);
    const added = ["<button></button>", '<div role="presentation" tabindex="0"></div>'];
    const entry = button("Export List");
    entry.insertAdjacentHTML("afterend", added.join(""));
    expect(nameless()).toEqual(added);
    entry.parentElement!.querySelectorAll(":empty").forEach((each) => each.remove());
  });

  it.each([
    ["radical", ""],
    ["names", "たなか"],
    ["kanji", "猫"],
  ] as const)("on a search for %s", async (searchMode, query) => {
    useSearchStore.setState({ searchMode, query });
    await openPage(<DictionaryScreen />);
    await settle(400); // it waits for the typing to end
    expect(nameless()).toEqual([]);
  });

  it("on a name, which the search opens, and which leads to its kanji and to others", async () => {
    useSearchStore.setState({ searchMode: "names", query: "たなか" });
    await openPage(<DictionaryScreen />);
    await settle(400);
    visited();
    fireEvent.click(screen.getAllByText("田中")[0]);
    expect(visited()).toEqual(["/dictionary/name/1"]);
    closePage();
    await openPage(<NameDetail nameId={1} />);
    for (const name of ["田", /^でんちゅう/, "田仲"])
      fireEvent.click(screen.getByRole("link", { name }));
    const kanji = `/dictionary/kanji/${encodeURIComponent("田")}`;
    expect(visited()).toEqual([kanji, "/dictionary/name/2", "/dictionary/name/3"]);
  });

  it("on a word that was looked up in a book", async () => {
    const entry = (id: number) => ({
      id,
      common: true,
      jlptLevel: null,
      kanji: [{ text: "猫", common: true, tags: [] }],
      kana: [{ text: "ねこ", romaji: null, common: true, tags: [] }],
      senses: [],
      pitchAccents: [],
    });
    const word = { entries: [entry(1), entry(2)], matchedText: "猫", deinflectReasons: [] };
    await openPage(<DictionaryPopup visible onClose={() => {}} results={[word]} />);
    expect(nameless()).toEqual([]);
    expect(document.querySelector("[aria-live]")!.textContent).toBe("猫, ねこ");
    const [previous, next] = ["Previous entry", "Next entry"].map(button);
    expect([previous.disabled, next.disabled]).toEqual([true, false]);
  });

  it("on a name that was looked up in a book, which leads to its page", async () => {
    const name = {
      kanji: "田中",
      kana: "たなか",
      nameType: "surname,place",
      translation: "Tanaka",
    };
    const nameMatches = [1, 2].map((id) => ({ ...name, id }));
    const found = { entries: [], nameMatches, matchedText: "田中", deinflectReasons: [] };
    await openPage(<DictionaryPopup visible onClose={() => {}} results={[found]} />);
    expect(nameless()).toEqual([]);
    visited();
    fireEvent.click(screen.getAllByRole("link", { name: /Tanaka/ })[1]);
    expect(visited()).toEqual(["/reader/name/2"]);
  });
});

describe("a tapped word is told", () => {
  const told = () => document.querySelector("[aria-live]")!.textContent;
  const form = (text: string) => ({ text, common: true, tags: [], romaji: null });
  const see = {
    id: 1,
    common: true,
    jlptLevel: null,
    kanji: [form("見る"), form("観る")],
    kana: [form("みる")],
    senses: [],
    pitchAccents: [],
  };
  const popup = (visible: boolean, results: object[]) => (
    <DictionaryPopup
      visible={visible}
      onClose={() => {}}
      query="観る"
      results={results as React.ComponentProps<typeof DictionaryPopup>["results"]}
    />
  );

  it("as the page has it, and closing it says nothing", async () => {
    const found = [{ entries: [see], matchedText: "観る", deinflectReasons: [] }];
    const { rerender } = render(popup(true, found));
    await settle();
    expect(told()).toBe("観る, みる");
    rerender(popup(false, []));
    await settle();
    expect(told()).toBe("観る, みる");
  });

  it("with the reading of a count", async () => {
    const count = { matchedText: "18歳", countReading: "じゅうはっさい", deinflectReasons: [] };
    render(popup(true, [{ ...count, entries: [see] }]));
    await settle();
    expect(told()).toBe("18歳, じゅうはっさい");
  });
});

it("the slider of a book has a name and a value, and the keys move it", async () => {
  await openPage(<BookScreen />, { bookId: "b" });
  await tapPercentage();
  const slider = screen.getByRole("slider", { name: "Place in the book" });
  expect(document.activeElement).toBe(slider);
  const at = () => Number(slider.getAttribute("aria-valuenow"));
  const start = at();
  fireEvent.keyDown(slider, { key: "ArrowLeft" });
  fireEvent.keyDown(slider, { key: "ArrowLeft" });
  fireEvent.keyDown(slider, { key: "ArrowRight" });
  expect(at()).toBe(start + 5);
  expect(slider.getAttribute("aria-valuetext")).toBe(`${start + 5}%`);
  for (const [key, place] of [
    ["End", 100],
    ["ArrowUp", 100],
    ["ArrowDown", 95],
    ["Home", 0],
  ] as const) {
    fireEvent.keyDown(slider, { key });
    expect(at()).toBe(place);
  }
});

it.each(["Enter", "Escape"])("%s closes the slider and goes back to the book", async (key) => {
  await openPage(<BookScreen />, { bookId: "b" });
  await tapPercentage();
  const slider = screen.getByRole("slider");
  // Held down since it opened the slider, Enter says nothing about it.
  if (key === "Enter") {
    fireEvent.keyDown(slider, { key, repeat: true });
    expect(screen.queryByRole("slider")).toBe(slider);
  }
  // The browser would give the rest of the key to the button in the book that opens the slider.
  expect(fireEvent.keyDown(slider, { key })).toBe(false);
  await settle();
  expect(screen.queryByRole("slider")).toBeNull();
  expect(document.activeElement).toBe(document.querySelector("article"));
});

it("the progress of a list is told", async () => {
  await openPage(<StudyProgressBar learned={12} learning={30} total={100} />);
  expect(screen.getByRole("img", { name: "12 learned, 30 learning, 58 new" })).toBeTruthy();
});

it("a lookup without a result is told", async () => {
  await openPage(<DictionaryPopup visible onClose={() => {}} results={[]} query="ぬぬ" />);
  expect(document.querySelector("[aria-live]")!.textContent).toBe("No results for 「ぬぬ」");
});

it("the page of a book is not read out behind its settings", async () => {
  await openPage(<BookScreen />, { bookId: "b" });
  const isHidden = () => !!document.querySelector("article")!.closest("[aria-hidden=true]");
  expect(isHidden()).toBe(false);
  fireEvent.click(button("Reader settings"));
  await settle();
  expect(isHidden()).toBe(true);
});

it("the settings of a book take the focus and give it back, and the book keeps its size", async () => {
  await openPage(<BookScreen />, { bookId: "b" });
  const room = () => screen.getByTestId("header-room").outerHTML;
  const withBook = room();
  // A usual space has no height in a browser, and large text would be higher than this.
  expect(screen.getByTestId("header-room").textContent).toBe("\u00A0");
  for (const close of ["Cancel", "Save"]) {
    fireEvent.click(button("Reader settings"));
    await settle();
    expect(document.activeElement!.textContent).toBe("Reader Settings");
    // No browser lays this out here: both headers have the same thing that says how high they are.
    expect(room()).toBe(withBook);
    fireEvent.click(button(close));
    await settle();
    expect(document.activeElement).toBe(document.querySelector("article"));
  }
});

it("the button for the search mode names the mode", async () => {
  await openPage(<Header />);
  await pressKey(button("Search mode: words"), " ");
  expect(button("Search mode: kanji")).toBeTruthy();
});

it("the bookmark says whether it is set", async () => {
  await openPage(<WordDetail entryId={1} />);
  for (const [ids, isSet] of [
    [[], "false"],
    [["e:1"], "true"],
  ] as const) {
    act(() => useBookmarkStore.setState({ bookmarkedIds: new Set<string>(ids) }));
    expect(button("Bookmark").ariaPressed).toBe(isSet);
  }
});

it("a switch has the text beside it for its name, and Space turns it once", async () => {
  await openPage(<SettingsScreen />);
  const romaji = screen.getByRole<HTMLInputElement>("switch", { name: "Show Romaji" });
  const wasOn = romaji.checked;
  await pressKey(romaji, " ");
  expect(romaji.checked).toBe(!wasOn);
});

it("an answer of a day says whether it was right", async () => {
  const answer = (kanjiLiteral: string, correct: boolean, assisted: boolean) => ({
    entryId: 0,
    kanjiLiteral,
    correct,
    assisted,
    avgResponseMs: null,
    lastTypedAnswer: null,
  });
  const session = {
    sessionId: "s",
    practiceMode: "typing",
    startedAt: null,
    durationMs: null,
    totalItems: 3,
    correctCount: 2,
    entries: [answer("猫", true, false), answer("犬", true, true), answer("魚", false, false)],
  };
  const props = { day: "2026-01-01", today: "2026-01-02", sessions: [session] };
  await openPage(
    <DayReviewDetail
      {...(props as unknown as React.ComponentProps<typeof DayReviewDetail>)}
      entries={new Map()}
    />,
  );
  for (const name of ["Right 猫", "Right with help 犬", "Wrong 魚"])
    expect(button(name)).toBeTruthy();
});

it("the rating that Enter gives keeps its name, and the typed answer is told", async () => {
  await db.runAsync("UPDATE lists SET typing_mode = 1, configured = 1");
  await db.runAsync("DELETE FROM list_entries WHERE entry_id <> 1");
  await useListsStore.getState().load(db);
  await openPage(<StudyScreen />, LIST);
  await settle(100);
  const reading = screen.getByRole("textbox", { name: "Reading" });
  fireEvent.change(reading, { target: { value: "neko" } });
  await settle(100);
  expect(button("Pass").textContent).toBe("Pass \u21B5");
  expect(document.querySelector("[aria-live]")!.textContent).toBe("Right. 猫, ねこ, cat.");
  expect(button("Fail")).toBeTruthy();
});

it("the answer of a card is told as it turns, and not before or on the way back", async () => {
  await db.runAsync("UPDATE lists SET configured = 1");
  await db.runAsync("DELETE FROM list_entries WHERE entry_id <> 1");
  await useListsStore.getState().load(db);
  await openPage(<StudyScreen />, LIST);
  await settle(100);
  const region = document.querySelector("[aria-live]")!;
  region.replaceChildren();
  await pressKey(button("Show answer"), " ");
  expect(region.textContent).toBe("猫, ねこ, cat");
  await pressKey(button("Show question"), " ");
  expect(region.textContent).toBe("");
});

it("an answer that is said aloud is told, and is gone with another card", async () => {
  await db.runAsync("UPDATE lists SET configured = 1, voice_mode = 1");
  await useListsStore.getState().load(db);
  await openPage(<StudyScreen />, LIST);
  await settle(100);
  const region = document.querySelector("[aria-live]")!;
  region.replaceChildren();
  act(() => heardAloud("ねこ"));
  await settle(100);
  expect(region.textContent).toBe("Right. 猫, ねこ, cat.");
  fireEvent.click(button("Pass"));
  await settle(400);
  expect(region.textContent).toBe("");
  // Turned, and left for the one before without a rating.
  await pressKey(button("Show answer"), " ");
  expect(region.textContent).toContain(", ");
  fireEvent.click(button("Previous card"));
  await settle(400);
  expect(region.textContent).toBe("");
});

describe("a game does not tell the reading before it shows", () => {
  const told = () =>
    screen.getAllByRole("button").map((each) => each.ariaLabel ?? each.textContent);

  it("of a word to type", async () => {
    await openPage(<TypingGameScreen />, LIST);
    fireEvent.click(button("Start"));
    await settle();
    expect(told()).toContain("猫");
    expect(told().join()).not.toContain("ねこ");
    fireEvent.click(button("Settings"));
    await settle();
    fireEvent.click(button("On"));
    await settle();
    expect(told()).toContain("猫, ねこ");
  });

  it("of a word in a sentence, also not of the next one", async () => {
    await openPage(<ContextGameScreen />, LIST);
    fireEvent.click(button("Start"));
    await settle();
    expect(told()).toContain("猫");
    expect(told().join()).not.toContain("ねこ");
    for (const reading of screen.getAllByText("ねこ"))
      expect(reading.parentElement!.ariaHidden).toBe("true");
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Reading" }), { key: "Enter" });
    await settle();
    expect(told()).toContain("猫, ねこ");
  });

  it("of a word to choose, of which it then tells whether it was right", async () => {
    await openPage(<FillBlankScreen />, LIST);
    fireEvent.click(button("Start"));
    await settle();
    expect(told()).toEqual(expect.arrayContaining(["猫", "犬"]));
    fireEvent.click(button("犬"));
    await settle();
    expect(told()).toEqual(expect.arrayContaining(["猫, ねこ, right", "犬, いぬ, wrong"]));
    expect(document.querySelector("[aria-live]")!.textContent).toBe(
      "Wrong. The answer is 猫, ねこ.",
    );
  });
});
