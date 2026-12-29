// @vitest-environment jsdom

/** Where the bookmark menu opens, on the web and below Android's status bar. */
import React from "react";
import { fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { closePage, openDatabases, openPage, settle } from "./real-pages";
import { DictionaryPopup } from "@/components/DictionaryPopup";
import { KanjiDetail } from "@/components/KanjiDetail";
import { WordDetail } from "@/components/WordDetail";
import type { LookupResult } from "@tradersamwise/jiten-reader-react-native";

// What the components get as "react-native".
const { Dimensions, Platform } =
  await vi.importActual<typeof import("react-native")>("react-native-web");

const STATUS_BAR = 24;
const BUTTON = { left: 300, top: 100, width: 30, height: 30 };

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

it.each(
  PLACES.flatMap(([name, page]) => ["web", "android"].map((os) => [name, os, page] as const)),
)("the bookmark menu of %s opens right below its button (%s)", async (_name, os, page) => {
  await openPage(page);
  const button = screen.getByRole("button", { name: "Bookmark" });
  // `measureInWindow` goes by the first and `measure` by the others. Android's first one leaves
  // out the status bar.
  const seen = { ...BUTTON, top: BUTTON.top - (os === "android" ? STATUS_BAR : 0) };
  vi.spyOn(button, "getBoundingClientRect").mockReturnValue(seen as DOMRect);
  const edges = { offsetLeft: 300, offsetTop: 100, offsetWidth: 30, offsetHeight: 30 };
  for (const [edge, value] of Object.entries(edges))
    Object.defineProperty(button, edge, { value, configurable: true });
  Object.assign(Platform, { OS: os });
  fireEvent.click(button);
  await settle();
  const entry = screen.getByText("New List...");
  let menu: HTMLElement | null = entry;
  while (menu && !menu.style.top) menu = menu.parentElement;
  expect(menu?.style.top).toBe(`${BUTTON.top + BUTTON.height + 4}px`);
});
