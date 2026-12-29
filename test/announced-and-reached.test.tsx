// @vitest-environment jsdom

/** What a screen reader is told of by itself, in which language, and what Tab reaches. */
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  closeExtendedDb,
  closePage,
  openDatabases,
  openPage,
  pressKey,
  setFocused,
  settle,
  visited,
  type UserDb,
} from "./real-pages";
import DictionaryScreen from "@/app/(tabs)/dictionary/index";
import ListScreen from "@/app/(tabs)/lists/[id]";
import ListsScreen from "@/app/(tabs)/lists/index";
import TypingGameScreen from "@/app/(tabs)/lists/typing-game";
import { LoadFailed } from "@/components/LoadFailed";
import { MnemonicText } from "@/components/MnemonicText";
import { AssembleDrill } from "@/components/rtk/AssembleDrill";
import { SwipeableRow } from "@/components/SwipeableRow";
import { WordDetail } from "@/components/WordDetail";
import { AnnouncedText } from "@/components/ui/announced-text";
import { PressableCard } from "@/components/ui/card";
import { Text } from "@/components/ui/text";
import { announce } from "@/lib/announce";
import { useListsStore } from "@/stores/lists";
import { useSearchStore } from "@/stores/search";

let db: UserDb;
beforeEach(async () => {
  db = await openDatabases();
  await useListsStore.getState().load(db);
  announce("");
});
afterEach(() => {
  closePage();
  act(() => useSearchStore.getState().clear());
});

const region = () => document.querySelector("[aria-live=polite]")!;
const told = () => region().textContent;
/** Waits for it, as a search and the pause after it take longer on a busy machine. */
const hear = (message: string) => waitFor(() => expect(told()).toBe(message), { timeout: 5_000 });
const field = (name: string) => screen.getByRole("textbox", { name });
const button = (name: string) => screen.getByRole("button", { name });

describe("announced", () => {
  it("is the same message twice, each as something new in a region that was there before", () => {
    const before = region();
    announce("Right");
    const first = region().firstChild;
    announce("Right");
    expect(region()).toBe(before);
    expect(region().firstChild).not.toBe(first);
    expect(told()).toBe("Right");
  });

  it("is a message with the Japanese in it marked", () => {
    announce("Wrong. The answer is 食べる.");
    const marked = [...region().querySelectorAll("[lang=ja]")].map((each) => each.textContent);
    expect(marked).toEqual(["食べる"]);
    expect(told()).toBe("Wrong. The answer is 食べる.");
  });

  it("is an error that comes up, and one that takes its place", () => {
    const view = render(<LoadFailed message="No network" onRetry={() => {}} />);
    expect(told()).toBe("No network");
    view.rerender(<AnnouncedText>Error: {404}</AnnouncedText>);
    expect(told()).toBe("Error: 404");
  });

  it("is how much a search in the dictionary found, once the typing stops", async () => {
    await openPage(<DictionaryScreen />);
    act(() => useSearchStore.getState().setSearchMode("kanji"));
    act(() => useSearchStore.getState().setQuery("cat"));
    await settle(100);
    expect(told()).toBe("");
    await hear("1 result");
    act(() => useSearchStore.getState().setQuery("cathedral"));
    await hear("No results");
  });

  it("is a result of a page that lies under another once that has gone", async () => {
    await openPage(<DictionaryScreen />);
    act(() => useSearchStore.getState().setSearchMode("kanji"));
    setFocused(false);
    act(() => useSearchStore.getState().setQuery("cat"));
    await settle(900);
    expect(told()).toBe("");
    act(() => setFocused(true));
    await hear("1 result");
    announce("");
    act(() => setFocused(true));
    expect(told()).toBe("");
  });

  it("is no result of names while there is nothing to search them in", async () => {
    closeExtendedDb();
    await openPage(<DictionaryScreen />);
    act(() => useSearchStore.getState().setSearchMode("names"));
    act(() => useSearchStore.getState().setQuery("たなか"));
    await settle(900);
    expect(told()).toBe("");
  });

  it("is how much a search in a list found", async () => {
    await openPage(<ListScreen />, { id: "l", q: "zebra" });
    await hear("No results");
  });

  it.each([
    ["right", "Right"],
    ["given up", "Wrong. The answer is ねこ."],
  ])("is that a typed word was %s", async (how, message) => {
    await db.runAsync("DELETE FROM list_entries WHERE entry_id <> 1");
    await openPage(<TypingGameScreen />, { listId: "l" });
    fireEvent.click(button("Start"));
    await settle();
    const input = field("Reading in romaji");
    if (how === "right") fireEvent.change(input, { target: { value: "neko" } });
    // The first Enter shows the reading, the second gives up.
    else for (let i = 0; i < 2; i++) fireEvent.keyDown(input, { key: "Enter" });
    await settle();
    expect(told()).toBe(message);
  });

  it("is the order of the parts after a wrong one", () => {
    const part = (glyph: string, keyword: string) => ({ glyph, keyword, displayGlyph: null });
    render(
      <AssembleDrill
        frame={{ literal: "明", keyword: "bright", index: 1 } as never}
        keyword={null}
        primitives={[part("日", "sun"), part("月", "moon")] as never}
        pool={[]}
        onAnswer={() => {}}
        onDone={() => {}}
        onUnaskable={() => {}}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /moon/ }));
    expect(told()).toBe("Wrong. The answer is sun, moon.");
  });
});

describe("marked as Japanese", () => {
  const lang = (text: string) => screen.getByText(text).getAttribute("lang");

  it("is a text in Japanese alone", () => {
    render(
      <>
        <Text>食べる</Text>
        <Text>{["ね", "こ"]}</Text>
        <Text>3匹</Text>
        <Text>to eat</Text>
        <Text>JLPT 3</Text>
        <Text>食べる: to eat</Text>
      </>,
    );
    const texts = ["食べる", "ねこ", "3匹", "to eat", "JLPT 3", "食べる: to eat"];
    expect(texts.map(lang)).toEqual(["ja", "ja", "ja", null, null, null]);
  });

  it("is a button with a name in Japanese", () => {
    render(<PressableCard accessibilityLabel="猫, ねこ" />);
    expect(button("猫, ねこ").lang).toBe("ja");
  });

  it("is the heading of a word", async () => {
    await openPage(<WordDetail entryId={1} />);
    expect(screen.getByRole("link", { name: "猫" }).parentElement!.lang).toBe("ja");
  });
});

describe("a link inside a text", () => {
  it("in the heading of a word opens the kanji with Enter", async () => {
    await openPage(<WordDetail entryId={1} />);
    const link = screen.getByRole("link", { name: "猫" });
    link.focus();
    expect(document.activeElement).toBe(link);
    fireEvent.keyDown(link, { key: "Enter" });
    expect(visited()).toHaveLength(1);
    fireEvent.click(link);
    expect(visited()).toHaveLength(1);
  });

  it("in a story opens the part with Enter, and is no link where it leads nowhere", () => {
    const open = vi.fn();
    const story = {
      mnemonic: "A [cat](猫) sleeps",
      selfKeyword: null,
      primitives: [],
    };
    render(<MnemonicText {...story} onNavigate={open} />);
    fireEvent.keyDown(screen.getByRole("link", { name: /cat/ }), { key: "Enter" });
    expect(open.mock.calls).toEqual([["猫"]]);
    cleanup();
    render(<MnemonicText {...story} />);
    expect(screen.queryByRole("link")).toBeNull();
  });
});

describe("the actions of a row on the web", () => {
  const remove = vi.fn();
  const shown = () => getComputedStyle(button("Remove").parentElement!);
  beforeEach(() => {
    remove.mockClear();
    render(
      <SwipeableRow actions={[{ label: "Remove", color: "#ef4444", onPress: remove }]}>
        <PressableCard children={<Text>Cats</Text>} />
      </SwipeableRow>,
    );
  });

  it("are reached and pressed by keys, and show while they have the focus", async () => {
    expect([shown().opacity, shown().pointerEvents]).toEqual(["0", "none"]);
    fireEvent.keyDown(document.body, { key: "Tab" });
    await pressKey(button("Remove"), "Enter");
    expect(remove).toHaveBeenCalledTimes(1);
    expect([shown().opacity, shown().pointerEvents]).toEqual(["1", "auto"]);
    act(() => button("Remove").blur());
    expect(shown().opacity).toBe("0");
  });

  it("keep the focus on a button that becomes another", async () => {
    cleanup();
    const Book = () => {
      const [isSaved, setIsSaved] = React.useState(false);
      const label = isSaved ? "Remove" : "Import";
      const onPress = () => setIsSaved(!isSaved);
      return <SwipeableRow actions={[{ label, color: "", onPress }]} children={null} />;
    };
    render(<Book />);
    await pressKey(button("Import"), "Enter");
    expect(document.activeElement).toBe(button("Remove"));
  });

  it("stay as their number changes while the card has the focus, and not once theirs is gone", () => {
    cleanup();
    const row = (...labels: string[]) => (
      <SwipeableRow actions={labels.map((label) => ({ label, color: "", onPress() {} }))}>
        <PressableCard children={<Text>Cats</Text>} />
      </SwipeableRow>
    );
    const view = render(row("Save", "Remove"));
    fireEvent.keyDown(document.body, { key: "Tab" });
    act(() => button("Cats").focus());
    view.rerender(row("Remove"));
    expect(shown().opacity).toBe("1");
    view.rerender(row("Save", "Remove"));
    act(() => button("Save").focus());
    view.rerender(row("Remove"));
    expect(shown().opacity).toBe("0");
  });

  it("show under the mouse as before, and do not stay after a click", () => {
    const row = button("Remove").parentElement!.parentElement!;
    fireEvent.mouseEnter(row);
    expect(shown().opacity).toBe("1");
    fireEvent.mouseDown(button("Remove"));
    act(() => button("Remove").focus());
    fireEvent.mouseLeave(row);
    expect(shown().opacity).toBe("0");
  });
});

it("a list is renamed and deleted without a mouse", async () => {
  await openPage(<ListsScreen />);
  await pressKey(button("Rename"), " ");
  expect(field("List name")).toHaveProperty("value", "Animals");
  expect(button("Delete")).toBeTruthy();
});
