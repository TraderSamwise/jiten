// @vitest-environment jsdom

/** The Lists page of somebody who has just begun, and how it counts what a list holds. */
import React from "react";
import { fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  databases,
  closePage,
  openDatabases,
  openPage,
  setUserDb,
  settle,
  type UserDb,
} from "./real-pages";
import { getUserDrizzle } from "@/db/drizzle";
import { useSync } from "@/db/sync-provider";
import { addEntryToList, addKanjiToList, removeKanjiFromList } from "@/lib/quick-bookmark";
import { hydrateUserStores } from "@/lib/hydrate-user-stores";
import { forgetBuiltInLists } from "@/stores/built-in-lists";
import { useListsStore } from "@/stores/lists";
import ListScreen from "@/app/(tabs)/lists/[id]";
import ListsScreen from "@/app/(tabs)/lists/index";
import StudyScreen from "@/app/(tabs)/lists/study";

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
  const { dictDb } = databases();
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

it("draws no card of closed lists, and all of them when they are opened again", async () => {
  await openLists();
  fireEvent.click(heading());
  await settle(400);
  expect(names()).toEqual([]);
  expect(screen.queryByLabelText(/^Statistics of/)).toBeNull();
  fireEvent.click(heading());
  await settle(400);
  expect(names()).toHaveLength(16);
  // Closed by mistake and opened at once.
  fireEvent.click(heading());
  fireEvent.click(heading());
  await settle(400);
  expect(isOpen()).toBe(true);
  expect(names()).toHaveLength(16);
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

it.each([
  ["default-jlpt-n5-words", 1],
  ["default-jlpt-n1-kanji", 1],
  ["default-jouyou-grade-1", 0],
  ["l", 0],
])("says in %s that its level can change: %i", async (id, times) => {
  await addOwn();
  await addEntryToList(getUserDrizzle(userDb), 1, "l");
  await openPage(<ListScreen />, { id });
  await settle(200);
  expect(screen.getByLabelText("Search this list")).toBeTruthy();
  const line = "Levels are a guide and can change with the dictionary. Your list keeps its words.";
  expect(screen.queryAllByText(line)).toHaveLength(times);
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

it("never says that a list has no words after a link to its study session", async () => {
  await addOwn();
  await addEntryToList(getUserDrizzle(userDb), 1, "l");
  useListsStore.setState({ lists: [] });
  // As at a start with much to do, where the lists take longer than the session.
  const { getAllAsync } = userDb;
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  userDb.getAllAsync = (async (sql: string, params?: any) => {
    if (/FROM lists l LEFT JOIN/.test(sql)) await held;
    return getAllAsync(sql, params);
  }) as typeof getAllAsync;
  const loading = hydrateUserStores(userDb); // by the layout of the tabs, which is not here
  await openPage(<StudyScreen />, { listId: "l" });
  await settle(300);
  closePage();
  await openLists();
  expect(text()).toMatch(/Animals1 word/);
  release();
  await loading;
  await settle(100);
  expect(text()).toMatch(/Animals1 word/);
});

it("offers to create a list once the library is open, and not in vain before", async () => {
  await setUserDb(null);
  await openLists();
  fireEvent.click(screen.getByRole("button", { name: "New List" }));
  fireEvent.change(screen.getByRole("textbox", { name: "List name" }), {
    target: { value: "My first list" },
  });
  const create = () => screen.getByRole<HTMLButtonElement>("button", { name: "Create" });
  expect(create().disabled).toBe(true);
  await setUserDb(userDb);
  await settle(200);
  expect(create().disabled).toBe(false);
  fireEvent.click(create());
  await settle(200);
  expect(useListsStore.getState().lists.map(({ name }) => name)).toContain("My first list");
});
