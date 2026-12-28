// @vitest-environment jsdom

import React from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { GlobalErrorHandler } from "@/components/GlobalErrorHandler";

vi.mock("@/components/ErrorScreen", () => ({
  ErrorScreen: ({ message }: { message: string }) => <p>{message}</p>,
  checkForUpdates: () => {},
}));
vi.mock("@/components/DbRecoveryScreen", () => ({ DbRecoveryScreen: () => null }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("shows an unhandled rejection, but not of a query whose account has left", () => {
  vi.stubGlobal("ErrorUtils", { setGlobalHandler: () => {} });
  vi.stubGlobal("onunhandledrejection", undefined);
  render(<GlobalErrorHandler>the app</GlobalErrorHandler>);
  const reject = (reason: Error) =>
    act(() => void (globalThis as any).onunhandledrejection({ reason }));

  reject(new Error("Failed query", { cause: new Error("Null connection") }));
  expect(screen.getByText("the app")).toBeTruthy();
  reject(new Error("something else"));
  expect(screen.getByText("something else")).toBeTruthy();
});
