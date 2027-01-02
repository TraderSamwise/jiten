// @vitest-environment jsdom

/** What the reader's setting for marked words says to somebody whose lists have none to mark. */
import React from "react";
import { act, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { closePage, openDatabases, openPage, pressKey, setUserDb, type UserDb } from "./real-pages";
import BookScreen from "@/app/(tabs)/reader/[bookId]";
import { hydrateUserStores } from "@/lib/hydrate-user-stores";
import { useListsStore } from "@/stores/lists";

const NOTHING_TO_MARK = /No words to mark yet/;
const LEAVE_OUT = /Tap a list to leave it out/;

let userDb: UserDb;

beforeEach(async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  userDb = await openDatabases();
  await setUserDb(userDb);
});
afterEach(() => {
  closePage();
  localStorage.clear();
  vi.restoreAllMocks();
});

async function openSettings({ areListsRead = true } = {}) {
  useListsStore.setState({ lists: [], listsLoaded: false });
  if (areListsRead) await act(() => hydrateUserStores(userDb));
  await openPage(<BookScreen />, { bookId: "b" });
  await pressKey(screen.getByRole("button", { name: "Reader settings" }), " ");
}
const marks = () => screen.getByRole("switch", { name: /^Bookmarked words/ }) as HTMLInputElement;
async function switchOn() {
  if (!marks().checked) await pressKey(marks(), " ");
  expect(marks().checked).toBe(true);
}

it("offers the lists to leave out where one has words", async () => {
  await openSettings();
  await switchOn();
  expect(screen.getByText(LEAVE_OUT)).toBeTruthy();
  expect(screen.getByText("Animals")).toBeTruthy();
  expect(screen.queryByText(NOTHING_TO_MARK)).toBeNull();
});

it.each([
  ["only a built-in list", "UPDATE lists SET is_default = 1"],
  ["an empty list", "DELETE FROM list_entries"],
  ["a list with a kanji alone", "UPDATE list_entries SET kanji_literal = '猫', entry_id = 0"],
  ["no list", "UPDATE lists SET deleted_at = '2026-01-01'"],
])("says that there is nothing to mark for %s, while it is on", async (_, change) => {
  await userDb.runAsync(change);
  await openSettings();
  await switchOn();
  expect(screen.getByText(NOTHING_TO_MARK)).toBeTruthy();
  expect(screen.queryByText(LEAVE_OUT)).toBeNull();
  await pressKey(marks(), " ");
  expect(screen.queryByText(NOTHING_TO_MARK)).toBeNull();
});

it("says nothing of it before the lists were read", async () => {
  await openSettings({ areListsRead: false });
  await switchOn();
  expect(screen.queryByText(NOTHING_TO_MARK)).toBeNull();
  expect(screen.queryByText(LEAVE_OUT)).toBeNull();
  await act(() => hydrateUserStores(userDb));
  expect(screen.getByText(LEAVE_OUT)).toBeTruthy();
});
