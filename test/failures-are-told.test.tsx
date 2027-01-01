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

let userDb: UserDb;
let mend: () => void;
function breakDictionary() {
  const { dictDb } = databases();
  const { getAllAsync, getFirstAsync } = dictDb;
  const fail = async () => {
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
