// @vitest-environment jsdom

/** The Lists page of somebody who has just begun, and how it counts what a list holds. */
import React from "react";
import { fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { closePage, openDatabases, openPage, settle, type UserDb } from "./real-pages";
import { getUserDrizzle } from "@/db/drizzle";
import { useDatabase } from "@/db/provider";
import { useSync } from "@/db/sync-provider";
import { addEntryToList, addKanjiToList, removeKanjiFromList } from "@/lib/quick-bookmark";
import { forgetBuiltInLists } from "@/stores/built-in-lists";
import { useListsStore } from "@/stores/lists";
import ListScreen from "@/app/(tabs)/lists/[id]";
import ListsScreen from "@/app/(tabs)/lists/index";

let userDb: UserDb;
let areWordsRefused = false;
const text = () => document.body.textContent!;
const heading = () => screen.getByText(/^Default Lists/).closest("[aria-expanded]")!;
const isOpen = () => heading().getAttribute("aria-expanded") === "true";
/** The built-in lists on the page, from top to bottom. */
const names = () => text().match(/JLPT N\d (?:Words|Kanji)|Jouyou Grade \d/g) ?? [];
const addOwn = (id = "l", name = "Animals") =>
  userDb.runAsync("INSERT INTO lists (id, name, created_at, updated_at) VALUES (?, ?, '', '')", [
    id,
    name,
  ]);
async function openLists() {
  await openPage(<ListsScreen />);
  await settle(200);
}

beforeEach(async () => {
  userDb = await openDatabases();
  await userDb.runAsync("DELETE FROM lists");
  const { dictDb } = useDatabase() as any;
  const { getAllAsync } = dictDb;
  dictDb.getAllAsync = async (sql: string, params?: unknown[]) => {
    if (/SELECT literal FROM kanji_characters/.test(sql)) return [{ literal: "猫" }];
    if (/SELECT id FROM entries WHERE jlpt_level/.test(sql)) {
      if (areWordsRefused) throw new Error("disk I/O error");
      return [{ id: 1 }, { id: 2 }];
    }
    return getAllAsync(sql, params);
  };
  forgetBuiltInLists({ areGone: true });
  useListsStore.setState({ lists: [], listsLoaded: false, scrollCache: {} });
});
afterEach(() => {
  closePage();
  areWordsRefused = false;
  Object.assign(useSync(), { syncStatus: "idle" });
  vi.restoreAllMocks();
});

it("shows the built-in lists to who has no other, the easiest first", async () => {
  await openLists();
  expect(isOpen()).toBe(true);
  expect(names()).toEqual([
    ...[5, 4, 3, 2, 1].flatMap((level) => [`JLPT N${level} Words`, `JLPT N${level} Kanji`]),
    ...[1, 2, 3, 4, 5, 6].map((grade) => `Jouyou Grade ${grade}`),
  ]);
});

it("keeps them closed beside a list of the user's own, until they are opened", async () => {
  await addOwn();
  await openLists();
  expect(isOpen()).toBe(false);
  expect(names()).toEqual([]);
  fireEvent.click(heading());
  await settle();
  expect(isOpen()).toBe(true);
  expect(names()).toHaveLength(16);
});

it("leaves them as they are when the first own list is made", async () => {
  await openLists();
  const { lists, addList } = useListsStore.getState();
  addList({ ...lists[0], id: "l", name: "Animals", isDefault: false });
  await settle();
  expect(text()).toContain("Animals");
  expect(isOpen()).toBe(true);
});

it("leaves them closed once the user has closed them", async () => {
  await openLists();
  fireEvent.click(heading());
  await settle();
  expect(isOpen()).toBe(false);
  await useListsStore.getState().load(userDb);
  await settle();
  expect(isOpen()).toBe(false);
});

it("opens them when the last own list is deleted", async () => {
  await addOwn();
  await openLists();
  useListsStore.getState().removeList("l");
  await settle();
  expect(isOpen()).toBe(true);
});

it("opens those that could be made", async () => {
  areWordsRefused = true;
  vi.spyOn(console, "error").mockImplementation(() => {});
  await openLists();
  expect(text()).toContain("could not be prepared");
  expect(isOpen()).toBe(true);
  expect(names()).toHaveLength(11);
});

it("waits for a sync, which may bring the user's own lists", async () => {
  Object.assign(useSync(), { syncStatus: "syncing" });
  await openLists();
  expect(isOpen()).toBe(false);
  await addOwn();
  Object.assign(useSync(), { syncStatus: "idle" });
  await useListsStore.getState().load(userDb);
  await settle();
  expect(text()).toContain("Animals");
  expect(isOpen()).toBe(false);
});

it("counts kanji as kanji and words as words", async () => {
  await addOwn();
  await addOwn("both", "Both");
  const db = getUserDrizzle(userDb);
  await addEntryToList(db, 1, "both");
  await addKanjiToList(db, "猫", "both");
  await addKanjiToList(db, "犬", "both");
  await openLists();
  fireEvent.click(heading());
  await settle();
  expect(text()).toMatch(/Animals0 words/);
  expect(text()).toMatch(/Both1 word, 2 kanji/);
  expect(text()).toMatch(/JLPT N5 Words2 words/);
  expect(text()).toMatch(/JLPT N5 Kanji1 kanji/);
  await removeKanjiFromList(db, "犬", "both");
  await settle();
  expect(text()).toMatch(/Both1 word, 1 kanji/);
});

it.each([
  ["default-jlpt-n5-words", "Search 2 words..."],
  ["default-jlpt-n5-kanji", "Search 1 kanji..."],
])("says in the search field of %s what is in it", async (id, said) => {
  await openPage(<ListScreen />, { id });
  await settle(200);
  expect(screen.getByLabelText("Search this list").getAttribute("placeholder")).toBe(said);
});

it("does not call a kanji a word while another is being removed", async () => {
  await addOwn();
  const db = getUserDrizzle(userDb);
  await addKanjiToList(db, "猫", "l");
  await addKanjiToList(db, "犬", "l");
  await openPage(<ListScreen />, { id: "l" });
  await settle(200);
  const field = () => screen.getByLabelText("Search this list").getAttribute("placeholder");
  expect(field()).toBe("Search 2 kanji...");
  const { runAsync } = userDb;
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  userDb.runAsync = (async (sql: string, params?: any) => {
    await held;
    return runAsync(sql, params);
  }) as typeof runAsync;
  const removal = removeKanjiFromList(getUserDrizzle(userDb), "犬", "l");
  await settle();
  expect(useListsStore.getState().lists.find((list) => list.id === "l")?.kanjiCount).toBe(1);
  expect(field()).toBe("Search 2 kanji...");
  release();
  await removal;
});
