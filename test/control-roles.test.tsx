// @vitest-environment jsdom

/** What the shared controls and the option rows say they are, and what Enter and Space do on them. */
import React from "react";
import { getDefaultStore } from "jotai";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  closePage,
  openDatabases,
  openPage,
  pressKey,
  settle,
  tapPercentage,
  visited,
  type UserDb,
} from "./real-pages";
import DictionaryScreen from "@/app/(tabs)/dictionary/index";
import ConnectGameScreen from "@/app/(tabs)/lists/connect-game";
import ListScreen from "@/app/(tabs)/lists/[id]";
import ListsScreen from "@/app/(tabs)/lists/index";
import MarkedForReviewScreen from "@/app/(tabs)/lists/marked-for-review";
import StatsScreen from "@/app/(tabs)/lists/stats";
import BookScreen from "@/app/(tabs)/reader/[bookId]";
import LibraryScreen from "@/app/(tabs)/reader/index";
import SettingsScreen from "@/app/(tabs)/settings";
import { CollapsibleSection } from "@/components/CollapsibleSection";
import { DictionaryPopup } from "@/components/DictionaryPopup";
import { FlashcardSettingsModal } from "@/components/FlashcardSettingsModal";
import { GlossGroupCard } from "@/components/GlossGroupCard";
import { Button } from "@/components/ui/button";
import { PressableCard } from "@/components/ui/card";
import { Pressable } from "@/components/ui/pressable";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Text } from "@/components/ui/text";
import type { LookupResult } from "@tradersamwise/jiten-reader-react-native";
import type { DictEntry } from "@/db/types";
import { useFlagsStore } from "@/stores/flags";
import { useListsStore } from "@/stores/lists";
import { useSearchStore } from "@/stores/search";
import { readerBookmarkHighlightsAtom } from "@/stores/settings";

let db: UserDb;
beforeEach(async () => {
  db = await openDatabases();
  await useListsStore.getState().load(db);
});
afterEach(() => {
  closePage();
  vi.restoreAllMocks();
});

const cat: DictEntry = {
  id: 1,
  common: true,
  jlptLevel: null,
  kanji: [{ text: "猫", common: true, tags: [] }],
  kana: [{ text: "ねこ", romaji: null, common: true, tags: [] }],
  senses: [],
  pitchAccents: [],
};
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const chosen = () =>
  screen.getAllByRole("button", { pressed: true }).map((each) => each.textContent);

describe("a shared control", () => {
  const press = vi.fn();
  beforeEach(() => press.mockClear());

  it.each([
    ["Button", <Button key="" label="Go" onPress={press} />],
    ["PressableCard", <PressableCard key="" onPress={press} children={<Text>Go</Text>} />],
    ["Pressable", <Pressable key="" onPress={press} children={<Text>Go</Text>} />],
  ])("%s is a button, which a click, Enter and Space each press once", async (_, control) => {
    render(control);
    fireEvent.click(button("Go"));
    expect(press).toHaveBeenCalledTimes(1);
    await pressKey(button("Go"), "Enter");
    expect(press).toHaveBeenCalledTimes(2);
    await pressKey(button("Go"), " ");
    expect(press).toHaveBeenCalledTimes(3);
  });

  it("says that it is disabled, and then does nothing", () => {
    render(<Button label="Go" onPress={press} disabled />);
    expect(button("Go")).toHaveProperty("disabled", true);
    fireEvent.click(button("Go"));
    expect(press).not.toHaveBeenCalled();
  });

  it("does not press the card that it lies on", () => {
    const open = vi.fn();
    render(
      <PressableCard pressedBy="pointer" onPress={open}>
        <Button label="Go" onPress={press} />
      </PressableCard>,
    );
    fireEvent.click(button("Go"));
    expect(press).toHaveBeenCalledTimes(1);
    expect(open).not.toHaveBeenCalled();
  });

  it("keeps the style of a part that is pressed by keys, and lets the mouse through", () => {
    render(<Pressable pressedBy="keys" style={{ marginTop: 3 }} children={<Text>Go</Text>} />);
    const { marginTop, pointerEvents } = getComputedStyle(button("Go"));
    expect([marginTop, pointerEvents]).toEqual(["3px", "none"]);
  });

  it("says which of several options is chosen", async () => {
    const options = ["Easy", "Hard"].map((label) => ({ value: label, label }));
    const Speed = () => {
      const [value, setValue] = React.useState("Easy");
      return <SegmentedControl label="Speed" options={options} value={value} onChange={setValue} />;
    };
    render(<Speed />);
    expect(screen.getByRole("group", { name: "Speed" })).toBeTruthy();
    expect(chosen()).toEqual(["Easy"]);
    await pressKey(button("Hard"), " ");
    expect(chosen()).toEqual(["Hard"]);
    await pressKey(button("Easy"), "Enter");
    expect(chosen()).toEqual(["Easy"]);
  });

  it("says no such thing of a button that is no option", () => {
    render(<Button label="Go" />);
    expect(button("Go").hasAttribute("aria-pressed")).toBe(false);
  });
});

it("the flashcard settings say what is chosen, and name their switches", async () => {
  useFlagsStore.setState({ account: ["rtk"] });
  await openPage(<FlashcardSettingsModal visible onClose={() => {}} listId="l" />);
  expect(chosen()).toEqual(["Sequential", "Kanji", "Meaning", "Normal"]);
  expect(screen.queryByText(/^Hold "Pass"/)).toBeNull();
  expect(screen.queryByText(/^Every card once, in the order of the list/)).not.toBeNull();
  await pressKey(button("FSRS"), " ");
  expect(screen.queryByText(/when you would begin to forget it\.$/)).not.toBeNull();
  expect(screen.queryByText(/^Hold "Pass".* Learned cards have a button for it\.$/)).not.toBeNull();
  await pressKey(button("Simple SRS"), " ");
  expect(screen.queryByText(/^Cards you know come back later and later/)).not.toBeNull();
  expect(screen.queryByText(/^Every card once/)).toBeNull();
  expect(screen.queryByText(/^Hold "Pass" to rate a card as Easy/)).not.toBeNull();
  await pressKey(
    within(screen.getByRole("group", { name: "Front" }))
      .getByText("Reading")
      .closest("button")!,
    "Enter",
  );
  await pressKey(button("Typing"), " ");
  expect(chosen()).toEqual(["Simple SRS", "Kanji", "Reading", "Meaning", "Typing"]);
  // The list has no kanji that a story could be asked of.
  expect(button("Cloze")).toHaveProperty("disabled", true);
  const audio = screen.getByRole<HTMLInputElement>("switch", { name: "Play audio on reveal" });
  await pressKey(audio, " ");
  expect(audio.checked).toBe(true);
  expect(screen.getAllByRole("switch").map((each) => each.ariaLabel)).toEqual([
    "Play audio on reveal",
    "Similar word detection",
    "Flip animation",
    "Swipe animation",
    "Button animation",
  ]);
});

it("a section says whether it is open, and has no buttons inside a button", async () => {
  render(
    <CollapsibleSection collapsedHeight={10} header={<Text>Components</Text>}>
      <Button label="田" />
    </CollapsibleSection>,
  );
  const isOpen = () => button("Components").getAttribute("aria-expanded");
  expect(isOpen()).toBe("false");
  await pressKey(button("Components"), " ");
  expect(isOpen()).toBe("true");
  await pressKey(button("Components"), "Enter");
  expect(isOpen()).toBe("false");
  fireEvent.click(screen.getByText("Components").parentElement!.parentElement!);
  expect(isOpen()).toBe("true");
  expect(document.querySelector("button button")).toBeNull();
  cleanup();
});

describe("a card in My Lists", () => {
  beforeEach(() => openPage(<ListsScreen />));

  it.each(["Enter", " "] as const)("is opened by %j, as its statistics are", async (key) => {
    await pressKey(button("Animals"), key);
    expect(visited()).toEqual(["/lists/l"]);
    await pressKey(button("Statistics of Animals"), key);
    expect(visited()).toEqual(["/lists/stats?listId=l"]);
  });

  it("is opened by a tap anywhere on it but on its statistics", () => {
    fireEvent.click(screen.getByText(/words/));
    expect(visited()).toEqual(["/lists/l"]);
    fireEvent.click(button("Statistics of Animals"));
    expect(visited()).toEqual(["/lists/stats?listId=l"]);
  });

  it("holds the field for its new name in no button, where Space would press it", async () => {
    fireEvent.mouseEnter(button("Animals").parentElement!.parentElement!);
    fireEvent.click(button("Rename"));
    await settle();
    const field = screen.getByDisplayValue("Animals");
    expect(field.closest("button")).toBeNull();
    await pressKey(field, " ");
    expect(visited()).toEqual([]);
  });

  it("has no control inside a button", () => {
    expect(document.querySelector("[tabindex='0'] :is(button, input, [tabindex='0'])")).toBeNull();
  });
});

it("a search result is opened, and its word is spoken, each by its own button", async () => {
  await openPage(<GlossGroupCard group={{ gloss: "cat", entries: [cat] }} />);
  const [open, speak] = screen.getAllByRole("button");
  expect(open.contains(speak)).toBe(false);
  await pressKey(speak, " ");
  await pressKey(speak, "Enter");
  expect(visited()).toEqual([]);
  await pressKey(button("cat, 猫"), " ");
  expect(visited()).toEqual(["/dictionary/word/1"]);
});

it("the slider of a book can be closed without a finger", async () => {
  await openPage(<BookScreen />, { bookId: "b" });
  await tapPercentage();
  expect(screen.getByText("0%")).toBeTruthy();
  await pressKey(button("Close"), " ");
  expect(screen.queryByText("0%")).toBeNull();
});

describe("a day of the flags", () => {
  beforeEach(async () => {
    await db.runAsync(
      "INSERT INTO review_marks (id, entry_id, list_id, marked_at) VALUES ('m', 1, 'l', ?)",
      [new Date().toISOString()],
    );
    await openPage(<MarkedForReviewScreen />, { listId: "l" });
  });

  it.each(["Enter", " "] as const)(
    "is opened by %j, beside the button to study it",
    async (key) => {
      const day = screen
        .getAllByRole("button", { expanded: false })
        .find((each) => /1$/.test(each.textContent!))!;
      const { textContent } = day;
      const study = button(`Study ${textContent!.slice(0, -1)}`);
      expect(study.closest("button button")).toBeNull();
      await pressKey(day, key);
      expect(day.getAttribute("aria-expanded")).toBe("true");
      expect(button(/猫/)).toBeTruthy();
    },
  );
});

describe("the chosen one is told, not only coloured", () => {
  it("of the lists that statistics and flags are for", async () => {
    for (const page of [<StatsScreen key="" />, <MarkedForReviewScreen key="" />]) {
      await openPage(page, { listId: "l" });
      expect(chosen()).toEqual(["Animals"]);
      await pressKey(button("All Lists"), " ");
      expect(chosen()).toEqual(["All Lists"]);
      closePage();
    }
  });

  it("of the themes", async () => {
    await openPage(<SettingsScreen />);
    await pressKey(button("Dark"), " ");
    expect(chosen()).toEqual(["Dark"]);
  });

  it("of the ways to sort a list", async () => {
    await openPage(<ListScreen />, { id: "l" });
    expect(button("List menu").ariaExpanded).toBe("false");
    fireEvent.click(button("List menu"));
    await settle();
    expect(button("List menu").ariaExpanded).toBe("true");
    const [before] = chosen();
    const [other] = screen.getAllByRole("button", { pressed: false });
    expect(other.textContent).not.toBe(before);
    await pressKey(other, " ");
    fireEvent.click(button("List menu"));
    await settle();
    expect(chosen()).toEqual([other.textContent]);
  });

  it("of the radicals, and of the kinds of names", async () => {
    useSearchStore.setState({ searchMode: "radical", query: "" });
    await openPage(<DictionaryScreen />);
    await pressKey(button("田"), " ");
    await pressKey(button("艹"), "Enter");
    expect(chosen().sort()).toEqual(["田", "艹"]);
    await pressKey(button("田"), " ");
    expect(chosen()).toEqual(["艹"]);
    closePage();

    useSearchStore.setState({ searchMode: "names", query: "たなか" });
    await openPage(<DictionaryScreen />);
    await pressKey(button("Places"), " ");
    expect(chosen()).toEqual(["Places"]);
    useSearchStore.setState({ searchMode: "normal", query: "" });
  });

  it("of the kinds of bubbles", async () => {
    await openPage(<ConnectGameScreen />, { listId: "l" });
    const kinds = within(screen.getByText("Show").parentElement!);
    const isShown = () => kinds.getAllByRole("button").map((each) => each.ariaPressed);
    const before = isShown();
    const other = before.indexOf("false");
    await pressKey(kinds.getAllByRole("button")[other], " ");
    expect(isShown()).toEqual(before.with(other, "true"));
  });
  it("of books and articles", async () => {
    await db.runAsync(
      `INSERT INTO books (id, title, source, created_at, updated_at)
       VALUES ('a', 'News', 'article', '', '')`,
    );
    await openPage(<LibraryScreen />);
    await pressKey(button("Articles"), " ");
    expect(chosen()).toEqual(["Articles"]);
  });

  it("of the levels that have furigana, and the lists that are marked, in a book", async () => {
    getDefaultStore().set(readerBookmarkHighlightsAtom, true);
    await openPage(<BookScreen />, { bookId: "b" });
    fireEvent.click(button("Reader settings"));
    await settle();
    const wasShown = button("By kanji, N5").ariaPressed;
    await pressKey(button("By kanji, N5"), " ");
    expect(button("By kanji, N5").ariaPressed).not.toBe(wasShown);
    for (const rule of ["By word", "Special readings"]) button(`${rule}, N5`);
    screen.getByText("A word gets furigana if one of these fits.");
    expect(screen.queryByRole("button", { name: "Mostly kunyomi, N5" })).toBeNull();

    expect(button("Animals").ariaPressed).toBe("true");
    await pressKey(button("Animals"), " ");
    expect(button("Animals").ariaPressed).toBe("false");

    fireEvent.click(button("Advanced furigana"));
    await settle();
    expect(button("Advanced furigana").ariaExpanded).toBe("true");
    await pressKey(button("Mostly kunyomi, N5"), " ");
  });

  it("of the words that were looked up, the one of which is opened by its own button", async () => {
    const word = (id: number, text: string): LookupResult => ({
      entries: [{ ...cat, id, kanji: [{ text, common: true, tags: [] }] }],
      matchedText: text,
      deinflectReasons: [],
    });
    const results = [word(1, "猫"), word(2, "犬")];
    await openPage(<DictionaryPopup visible onClose={() => {}} results={results} />);
    const areChosen = () => ["猫", "犬"].map((name) => button(name).ariaPressed);
    expect(areChosen()).toEqual(["true", "false"]);
    await pressKey(button("Open 猫"), " ");
    expect(visited()).toEqual(["/reader/word/1"]);
    await pressKey(button("犬"), "Enter");
    expect(areChosen()).toEqual(["false", "true"]);
    expect(document.querySelector("button button")).toBeNull();
  });
});
