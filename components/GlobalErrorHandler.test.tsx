// @vitest-environment jsdom

import React from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { GlobalErrorHandler } from "@/components/GlobalErrorHandler";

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

it("offers recovery for an error of the database whose stack names no function", () => {
  const reject = start();
  // The client of expo-sqlite's worker makes an error of the error that it is sent.
  const error = new Error(String(new Error("Error code 11: database disk image is malformed")));
  error.stack = "@https://jiten.test/entry.js:1:2";
  reject(error);
  expect(screen.getByText("recovery")).toBeTruthy();
});
