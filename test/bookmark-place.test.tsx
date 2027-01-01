// @vitest-environment jsdom

/** Where the bookmark menu opens, also below Android's status bar. */
import React from "react";
import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { closePage, openDatabases, openPage, settle } from "./real-pages";
import { DictionaryPopup } from "@/components/DictionaryPopup";
import { KanjiDetail } from "@/components/KanjiDetail";
import { WordDetail } from "@/components/WordDetail";
import { setLastUsedListId } from "@/lib/quick-bookmark";
import type { LookupResult } from "@tradersamwise/jiten-reader-react-native";

// What the components get as "react-native".
const { Dimensions, Platform } =
  await vi.importActual<typeof import("react-native")>("react-native-web");

const STATUS_BAR = 24;

beforeEach(async () => {
  await openDatabases();
  const phone = { width: 375, height: 667, scale: 1, fontScale: 1 };
  vi.spyOn(Dimensions, "get").mockReturnValue(phone);
});
afterEach(() => {
  closePage();
  Object.assign(Platform, { OS: "web" });
  vi.restoreAllMocks();
});

const cat: LookupResult = {
  entries: [
    {
      id: 1,
      common: true,
      jlptLevel: null,
      kanji: [{ text: "猫", common: true, tags: [] }],
      kana: [{ text: "ねこ", romaji: null, common: true, tags: [] }],
      senses: [],
      pitchAccents: [],
    },
  ],
  matchedText: "猫",
  deinflectReasons: [],
};

const PLACES = [
  ["a word", <WordDetail key="" entryId={1} />],
  ["a kanji", <KanjiDetail key="" literal="猫" />],
  ["a word in a book", <DictionaryPopup key="" visible onClose={() => {}} results={[cat]} />],
] as const;

/** Opens the menu of a button 30 high. */
async function openMenu(page: React.ReactElement, os: string, top: number) {
  await openPage(page);
  const button = screen.getByRole("button", { name: "Bookmark" });
  // `measureInWindow` goes by the first and `measure` by the others. Android's first one leaves
  // out the status bar.
  const seen = { left: 300, top: os === "android" ? top - STATUS_BAR : top, width: 30, height: 30 };
  vi.spyOn(button, "getBoundingClientRect").mockReturnValue(seen as DOMRect);
  const edges = { offsetLeft: 300, offsetTop: top, offsetWidth: 30, offsetHeight: 30 };
  for (const [edge, value] of Object.entries(edges))
    Object.defineProperty(button, edge, { value, configurable: true });
  // So that where it is in its parent is another place.
  for (const edge of ["offsetLeft", "offsetTop"])
    Object.defineProperty(button.parentElement, edge, { value: 20, configurable: true });
  Object.assign(Platform, { OS: os });
  fireEvent.click(button);
  await settle();
  let menu: HTMLElement | null = screen.getByText("New List...");
  while (menu && !menu.style.maxHeight) menu = menu.parentElement;
  return menu!;
}

describe.each(PLACES)("the bookmark menu of %s", (_name, page) => {
  it.each(["web", "ios", "android"])("opens right below its button (%s)", async (os) => {
    const { top, right } = (await openMenu(page, os, 100)).style;
    expect([top, right]).toEqual(["134px", "45px"]);
  });

  it.each(["web", "ios", "android"])("or right above it at the bottom (%s)", async (os) => {
    const { bottom } = (await openMenu(page, os, 630)).style;
    expect(bottom).toBe(`${667 - 630 + 4}px`);
  });

  it("also where the dialog is higher than what Android gives as the window", async () => {
    const menu = await openMenu(page, "android", 680);
    // What react-native-web calls once the browser has laid the dialog out.
    const dialog = menu.parentElement as unknown as { __reactLayoutHandler: (e: object) => void };
    act(() => dialog.__reactLayoutHandler({ nativeEvent: { layout: { height: 667 + 48 } } }));
    expect(menu.style.bottom).toBe(`${667 + 48 - 680 + 4}px`);
  });
});

it.each(PLACES)("a list made in the bookmark menu of %s has it at once", async (_name, page) => {
  const db = await openDatabases();
  setLastUsedListId(null); // else one tap saves it there, without the menu
  await openPage(page);
  fireEvent.click(screen.getByRole("button", { name: "Bookmark" }));
  await settle();
  fireEvent.click(screen.getByText("New List..."));
  const name = screen.getByRole("textbox", { name: "List name" });
  fireEvent.change(name, { target: { value: "Cats" } });
  fireEvent.click(screen.getByText("Create"));
  await settle();
  const row = screen.getByRole("button", { name: "Cats" });
  expect(row.getAttribute("aria-pressed")).toBe("true");
  const saved = await db.getAllAsync(
    `SELECT COALESCE(kanji_literal, entry_id) AS what FROM list_entries
     WHERE list_id = (SELECT id FROM lists WHERE name = 'Cats') AND deleted_at IS NULL`,
  );
  expect(saved).toEqual([{ what: _name === "a kanji" ? "猫" : 1 }]);
});
