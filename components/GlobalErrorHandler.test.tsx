// @vitest-environment jsdom

import React from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { GlobalErrorHandler } from "@/components/GlobalErrorHandler";
import { noteUserDbError } from "@/db/db-errors";

vi.mock("@/components/ErrorScreen", () => ({
  ErrorScreen: ({ message }: { message: string }) => <p>{message}</p>,
  checkForUpdates: () => {},
}));
vi.mock("@/components/DbRecoveryScreen", () => ({ DbRecoveryScreen: () => <p>recovery</p> }));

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
  expect(screen.getByText("recovery")).toBeTruthy();
});

it.each([
  ["a downloaded file on web", "Error: Error code 1: no such table: entries"],
  ["the server of the cloud", "SQLITE_UNKNOWN: SQLite error: database is locked"],
])("offers no reset of the user's database for an error of %s", (_, message) => {
  const reject = start();
  reject(new Error(message));
  expect(screen.queryByText("recovery")).toBeNull();
  expect(screen.getByText(message)).toBeTruthy();
});
