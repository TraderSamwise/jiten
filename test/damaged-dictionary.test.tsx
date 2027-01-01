// @vitest-environment jsdom

/** What only asks the dictionary once it is tapped, and does not catch what then fails. */
import React from "react";
import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { closePage, databases, openDatabases, openPage, settle } from "./real-pages";
import { GlobalErrorHandler } from "@/components/GlobalErrorHandler";
import { knowErrorsOf, tellOfDamage } from "@/db/dictionary-errors";
import MarkedScreen from "@/app/(tabs)/lists/marked-for-review";
import TypingGameScreen from "@/app/(tabs)/lists/typing-game";

vi.mock("expo-sqlite");
vi.mock("@/lib/env", () => ({ env: { API_BASE_URL: "http://localhost" } }));

/** A browser tells the app of it, and a phone does not once the app is released. */
let isWeb: boolean;
const onRejection = (reason: unknown) =>
  void (isWeb && act(() => (globalThis as any).onunhandledrejection({ reason })));

beforeEach(async () => {
  process.on("unhandledRejection", onRejection);
  vi.stubGlobal("ErrorUtils", { setGlobalHandler() {} });
  const userDb = await openDatabases();
  await userDb.runAsync(
    "INSERT INTO review_marks (id, entry_id, marked_at, list_id) VALUES ('m', 1, datetime('now'), 'l')",
  );
  const fail = async () => {
    throw new Error("Error: Error code 11: database disk image is malformed");
  };
  const { dictDb } = databases();
  knowErrorsOf(Object.assign(dictDb, { getAllAsync: fail, getFirstAsync: fail }), tellOfDamage);
});
afterEach(() => {
  process.off("unhandledRejection", onRejection);
  closePage();
});

it.each([
  ["a game", "in a browser", <TypingGameScreen />],
  ["a game", "on a phone", <TypingGameScreen />],
  ["the marked words", "in a browser", <MarkedScreen />],
  ["the marked words", "on a phone", <MarkedScreen />],
])("says that the dictionary is damaged for %s %s", async (_, where, page) => {
  isWeb = where === "in a browser";
  await openPage(<GlobalErrorHandler>{page}</GlobalErrorHandler>, { listId: "l" });
  const start = screen.queryByText("Start");
  if (start) fireEvent.click(start);
  await settle();
  expect(screen.getByText("The dictionary is damaged")).toBeTruthy();
  expect(screen.getByText("Load the dictionary again")).toBeTruthy();
  expect(screen.queryByText("Reset Database")).toBeNull();
});
