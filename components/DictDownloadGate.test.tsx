// @vitest-environment jsdom

/** What lies over the first pages on the website until they are drawn. */
import React from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  database: {} as Record<string, unknown>,
  rest: null as string | null,
}));
vi.mock("react-native", async () => ({ ...(await vi.importActual<object>("react-native-web")) }));
vi.mock("@/db/provider", () => ({ useDatabase: () => h.database }));
vi.mock("@/db/dict-download", () => ({
  sizeToFetch: () => "31 MB",
  sizeOfRest: () => h.rest,
}));
vi.mock("@/lib/version", () => ({ getVersionString: () => "", getVersionCode: () => "" }));
vi.stubGlobal("React", React);

import { Platform } from "react-native";
import { DictDownloadGate } from "./DictDownloadGate";

let frames: (() => void)[];
const nextFrame = () => act(() => frames.splice(0).forEach((draw) => draw()));
const isCovered = () => screen.queryByText("Opening Jiten...") !== null;

beforeEach(() => {
  frames = [];
  vi.stubGlobal("requestAnimationFrame", (draw: () => void) => frames.push(draw));
  vi.stubGlobal("cancelAnimationFrame", (number: number) => (frames[number - 1] = () => {}));
  h.database = {
    isReady: true,
    isDownloaded: true,
    dictDb: {},
    downloadStatus: { state: "ready" },
  };
});
afterEach(cleanup);

it("covers the pages for their first frame", () => {
  render(<DictDownloadGate>the pages</DictDownloadGate>);
  expect(screen.getByText(/the pages/)).toBeTruthy();
  expect(isCovered()).toBe(true);
  nextFrame();
  expect(isCovered()).toBe(false);
});

it("does so too if the dictionary was open long before them", () => {
  const { rerender } = render(<DictDownloadGate arePagesReady={false}>a while</DictDownloadGate>);
  for (let i = 0; i < 3; i++) nextFrame();
  expect(isCovered()).toBe(true);
  rerender(<DictDownloadGate>the pages</DictDownloadGate>);
  expect(screen.getByText(/the pages/)).toBeTruthy();
  expect(isCovered()).toBe(true);
  nextFrame();
  expect(isCovered()).toBe(false);
});

describe("the first download", () => {
  const open = (os: string, rest: string | null, isDictOutdated = false) => {
    Object.assign(Platform, { OS: os });
    const downloadStatus = { state: "needs-download", manifest: {} };
    Object.assign(h, { rest, database: { isReady: true, downloadStatus, isDictOutdated } });
    render(<DictDownloadGate>the pages</DictDownloadGate>);
  };
  afterEach(() => Object.assign(Platform, { OS: "web" }));

  it("says beforehand how much follows, and on phones that it waits for Wi-Fi", () => {
    open("web", "248 MB");
    expect(screen.getByText("Another 248 MB follows while you use Jiten.")).toBeTruthy();
    cleanup();
    open("ios", "437 MB");
    expect(screen.getByText("Another 437 MB follows once you are on Wi-Fi.")).toBeTruthy();
  });

  it("does not speak of more where none follows", () => {
    open("ios", null);
    expect(screen.getByText("Download Dictionary (31 MB)")).toBeTruthy();
    expect(screen.queryByText(/^Another/)).toBeNull();
  });

  it("names no size to who only needs a newer dictionary, and has the rest", () => {
    open("ios", "437 MB", true);
    expect(screen.getByText(/needs a newer dictionary/)).toBeTruthy();
    expect(screen.queryByText(/^Another/)).toBeNull();
  });
});
