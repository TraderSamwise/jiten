// @vitest-environment jsdom

import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { GlobalErrorHandler, notifyDbError } from "@/components/GlobalErrorHandler";
import type { SQLiteDatabase } from "expo-sqlite";
import { noteUserDbError } from "@/db/db-errors";
import { knowErrorsOf, noteFileWork } from "@/db/dictionary-errors";

vi.mock("@/components/ErrorScreen", () => ({
  ErrorScreen: ({ message, primaryAction, secondaryAction }: any) => (
    <p>
      {message}
      {[primaryAction, secondaryAction].map(
        (action, i) =>
          action && (
            <button key={i} onClick={action.onPress}>
              {action.label}
            </button>
          ),
      )}
    </p>
  ),
  checkForUpdates: () => {},
}));
vi.mock("@/components/DbRecoveryScreen", () => ({
  DbRecoveryScreen: ({ onDismiss }: any) => (
    <p>
      recovery <button onClick={onDismiss}>Dismiss</button>
    </p>
  ),
}));
const resetDictionary = vi.hoisted(() => vi.fn());
vi.mock("@/lib/reset-dictionary", () => ({ resetDictionary }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function start() {
  vi.stubGlobal("ErrorUtils", { setGlobalHandler: () => {} });
  vi.stubGlobal("onunhandledrejection", undefined);
  render(<GlobalErrorHandler>the app</GlobalErrorHandler>);
  return (reason: Error) => act(() => void (globalThis as any).onunhandledrejection({ reason }));
}

it("shows an unhandled rejection, but not of a query whose account has left", () => {
  const reject = start();
  reject(new Error("Failed query", { cause: new Error("Null connection") }));
  expect(screen.getByText("the app")).toBeTruthy();
  reject(new Error("something else"));
  expect(screen.getByText("something else")).toBeTruthy();
});

it("offers recovery for an error of the user's database whose stack names no function", () => {
  const reject = start();
  // The client of expo-sqlite's worker makes an error of the error that it is sent.
  const error = new Error(String(new Error("Error code 11: database disk image is malformed")));
  error.stack = "@https://jiten.test/entry.js:1:2";
  noteUserDbError(error);
  reject(error);
  expect(screen.getByText(/recovery/)).toBeTruthy();
});

it.each([
  ["a downloaded file on web", "Error: Error code 1: no such table: entries"],
  ["the server of the cloud", "SQLITE_UNKNOWN: SQLite error: database is locked"],
])("offers no reset of the user's database for an error of %s", (_, message) => {
  const reject = start();
  reject(new Error(message));
  expect(screen.queryByText(/recovery/)).toBeNull();
  expect(screen.getByText(message)).toBeTruthy();
});

const damage = async (file = "dictionary") => {
  const error = new Error("Error code 11: database disk image is malformed");
  const db = knowErrorsOf(
    { getAllAsync: () => Promise.reject(error) } as unknown as SQLiteDatabase,
    file,
  );
  await act(async () => void (await db.getAllAsync("SELECT 1").catch(() => {})));
  return error;
};

it("tells of a damaged dictionary once, also if the page that asked does not catch the error", async () => {
  const reject = start();
  reject(await damage());
  expect(screen.getByText(/Your lists, cards and books/)).toBeTruthy();
  fireEvent.click(screen.getByText("Not now"));
  reject(await damage());
  expect(screen.getByText("the app")).toBeTruthy();
});

it("does not tell of another file that is damaged", async () => {
  start();
  await damage("extended");
  expect(screen.getByText("the app")).toBeTruthy();
  expect(screen.queryByText(/Your lists, cards and books/)).toBeNull();
});

it("logs once which file is damaged, and what was done with the files before", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  noteFileWork("storing dictionary-extended, 5 bytes");
  const ofFiles = () => log.mock.calls.filter(([message]) => /The file/.test(message));
  const fail = () => Promise.reject(new Error("Error code 11: database disk image is malformed"));
  const db = knowErrorsOf({ getAllAsync: fail } as unknown as SQLiteDatabase, "extended");
  for (let i = 0; i < 2; i++) await db.getAllAsync("SELECT 1").catch(() => {});
  expect(ofFiles()).toEqual([
    [
      '[DB] The file "extended" is damaged.',
      expect.arrayContaining([expect.stringMatching(/Z storing dictionary-extended, 5 bytes$/)]),
    ],
  ]);
  log.mockRestore();
});

it("keeps the page that matters more if other errors follow", async () => {
  const reject = start();
  reject(await damage("extended"));
  reject(new Error("something else"));
  expect(screen.getByText(/Your lists, cards and books/)).toBeTruthy();
  const error = new Error("no such table: lists");
  noteUserDbError(error);
  reject(error);
  reject(new Error("something else"));
  expect(screen.getByText(/recovery/)).toBeTruthy();
});

it("offers no way back while the files may go at any moment, and does if they stay", async () => {
  let end = () => {};
  resetDictionary.mockReturnValue(new Promise<void>((resolve) => (end = resolve)));
  start()(await damage());
  fireEvent.click(screen.getByText("Load the dictionary again"));
  expect(screen.queryByText("Not now")).toBeNull();
  fireEvent.click(screen.getByText("Please wait..."));
  expect(resetDictionary).toHaveBeenCalledOnce();
  await act(async () => end());
  expect(screen.getByText("Load the dictionary again")).toBeTruthy();
  expect(screen.getByText("Not now")).toBeTruthy();
});

it("still tells of a damaged dictionary after the recovery screen stood in front of it", async () => {
  const reject = start();
  const error = new Error("no such table: lists");
  noteUserDbError(error);
  reject(error);
  reject(await damage());
  fireEvent.click(screen.getByText("Dismiss"));
  reject(await damage());
  expect(screen.getByText(/Your lists, cards and books/)).toBeTruthy();
});

it("tells of a full device, and offers no reset for it", () => {
  const told = vi.spyOn(window, "alert").mockImplementation(() => {});
  start();
  act(() => notifyDbError(new Error("database or disk is full")));
  expect(told).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/no storage left/));
  expect(screen.getByText("the app")).toBeTruthy();
  told.mockRestore();
});
