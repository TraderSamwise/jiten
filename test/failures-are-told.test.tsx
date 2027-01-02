// @vitest-environment jsdom

/** The dictionary fails, or the user's database refuses a change, and the page says so. */
import React from "react";
import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  closePage,
  databases,
  openDatabases,
  openPage,
  settle,
  tellFromBook,
  type UserDb,
} from "./real-pages";

vi.mock("expo-sqlite");
vi.mock("@/lib/env", () => ({ env: { API_BASE_URL: "http://localhost" } }));
const alert = vi.hoisted(() => vi.fn());
vi.mock("@/lib/confirm", () => ({ alert, confirm: async () => true }));

import BookScreen from "@/app/(tabs)/reader/[bookId]";
import TypingGameScreen from "@/app/(tabs)/lists/typing-game";
import { getDefaultStore } from "jotai";
import { readerNameFuriganaAtom } from "@/stores/settings";

let userDb: UserDb;
let mend: () => void;
function breakDictionary(afterMs = 0) {
  const { dictDb } = databases();
  const { getAllAsync, getFirstAsync } = dictDb;
  const fail = async () => {
    await new Promise((resolve) => setTimeout(resolve, afterMs));
    throw new Error("disk I/O error");
  };
  Object.assign(dictDb, { getAllAsync: fail, getFirstAsync: fail });
  mend = () => Object.assign(dictDb, { getAllAsync, getFirstAsync });
}
const tap = async (label: string) => {
  await act(async () => void fireEvent.click(screen.getByText(label)));
  await settle(100);
};

beforeEach(async () => {
  for (const level of ["log", "warn", "error"] as const)
    vi.spyOn(console, level).mockImplementation(() => {});
  alert.mockClear();
  userDb = await openDatabases();
});
afterEach(() => {
  closePage();
  vi.restoreAllMocks();
});

it("says that a game could not be started", async () => {
  await openPage(<TypingGameScreen />, { listId: "l" });
  breakDictionary();
  // Before the screen is drawn again.
  fireEvent.click(screen.getByText("Start"));
  await tap("Start");
  expect(alert).toHaveBeenCalledExactlyOnceWith("Game not started", expect.any(String));
});

it("says that a look-up in a book failed, and finds the word at the next tap", async () => {
  const message = { type: "tap", text: "猫である", tapOffset: 0, place: 0 };
  await openPage(<BookScreen />, { bookId: "b" });
  breakDictionary();
  await tellFromBook(message);
  await settle(100);
  expect(screen.getAllByText("The look-up failed. Please try again.")).toBeTruthy();
  mend();
  await tellFromBook(message);
  await settle(100);
  expect(screen.queryByText(/The look-up failed/)).toBeNull();
  expect(screen.getAllByText("猫").length).toBeGreaterThan(0);
});

it("says so if the readings for a long press cannot be looked up, also after a tap", async () => {
  await openPage(<BookScreen />, { bookId: "b" });
  breakDictionary(20);
  await tellFromBook({ type: "tap", text: "猫である", tapOffset: 0, place: 0 });
  await tellFromBook({ type: "furiganaPin", run: "猫", currentReading: "ねこ" });
  await settle(1500);
  expect(screen.queryByText("Reading for this book")).toBeNull();
  expect(screen.getAllByText(/could not be loaded|look-up failed/).length).toBeGreaterThan(0);
});

it("says that a reading was not pinned, and not removed", async () => {
  await openPage(<BookScreen />, { bookId: "b" });
  const write = userDb.runAsync;
  const refuse = async () => {
    throw new Error("Write refused");
  };
  const choose = async (label: string) => {
    await tellFromBook({ type: "furiganaPin", run: "猫", currentReading: "ねこ" });
    await settle(100);
    await tap(label);
  };
  userDb.runAsync = refuse;
  await choose("ねこ");
  expect(alert).toHaveBeenLastCalledWith("Reading not saved", expect.any(String));
  userDb.runAsync = write;
  await choose("ねこ");
  expect(alert).toHaveBeenCalledOnce();
});

it("says once why the page does not turn, if what comes after it cannot be read", async () => {
  getDefaultStore().set(readerNameFuriganaAtom, true);
  // Each line has a kanji of its own, as a reading that is known is not asked for again.
  const line = (_: unknown, i: number) => `${String.fromCharCode(0x4e00 + i)}が来た。\n`;
  const text = Array.from({ length: 2000 }, line).join("");
  await userDb.runAsync("UPDATE books SET raw_content = ?", [text]);
  await openPage(<BookScreen />, { bookId: "b" });
  const press = async () => {
    const edge = { sliceId: 1, lastCharOffset: 6000, localPage: 20, turnAwaited: "next" };
    await tellFromBook({ type: "pageRendered", ...edge });
    await settle(100);
  };
  breakDictionary();
  await press();
  await press();
  expect(alert).toHaveBeenCalledExactlyOnceWith(
    "Page not turned",
    "The next part of the book could not be loaded: disk I/O error\n\nTurn the page again to retry.",
  );
});
