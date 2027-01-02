// @vitest-environment jsdom

/** What lies over the first pages on the website until they are drawn. */
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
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
  const open = (os: string, rest: string | null) => {
    Object.assign(Platform, { OS: os });
    const downloadStatus = { state: "needs-download", manifest: {} };
    Object.assign(h, { rest, database: { isReady: true, downloadStatus } });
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
});

describe("a start that does not end", () => {
  const RELOAD = "Reload";
  const pass = (seconds: number) => act(() => vi.advanceTimersByTime(seconds * 1000));
  const show = (database: object) => {
    h.database = { isReady: true, isDownloaded: false, dictDb: null, ...database };
    return <DictDownloadGate>the pages</DictDownloadGate>;
  };
  const OPENING = { isReady: false, downloadStatus: { state: "checking" } };
  const PREPARING = { downloadStatus: { state: "preparing" } };
  const reload = vi.fn();

  beforeEach(() => {
    vi.useFakeTimers();
    reload.mockClear();
    vi.stubGlobal(
      "window",
      new Proxy(window, {
        get: (w, key) => (key === "location" ? { reload } : Reflect.get(w, key, w)),
      }),
    );
  });
  afterEach(() => {
    vi.useRealTimers();
    Object.assign(Platform, { OS: "web" });
  });

  it.each([
    ["Opening Jiten...", OPENING],
    ["Checking for dictionary data...", { downloadStatus: { state: "checking" } }],
    ["Preparing dictionary...", PREPARING],
    ["Reconnecting...", { isDownloaded: true, downloadStatus: { state: "ready" } }],
  ])("is told after 30 seconds of %s, beside it, with a way to reload", (says, database) => {
    render(show(database));
    pass(29);
    expect(screen.queryByText(RELOAD)).toBeNull();
    pass(1);
    expect(screen.getByText(says)).toBeTruthy();
    expect(screen.getByText(/A part of it may not have arrived yet/)).toBeTruthy();
    fireEvent.click(screen.getByText(RELOAD));
    expect(reload).toHaveBeenCalledOnce();
  });

  it("is not told anew for each step, and no more once it has ended after all", () => {
    const { rerender } = render(show(OPENING));
    pass(20);
    rerender(show(PREPARING));
    pass(10);
    expect(screen.getByText(RELOAD)).toBeTruthy();
    rerender(show({ isDownloaded: true, dictDb: {}, downloadStatus: { state: "ready" } }));
    expect(screen.getByText(/the pages/)).toBeTruthy();
    expect(screen.queryByText(RELOAD)).toBeNull();
  });

  it("is not told while a download comes in, nor while the user has to do something", () => {
    for (const downloadStatus of [
      { state: "downloading", progress: 0.1 },
      // A reload would lose what arrived.
      { state: "preparing", isStoring: true },
      { state: "needs-download", manifest: {} },
      { state: "error", message: "No" },
    ]) {
      render(show({ downloadStatus }));
      pass(60);
      expect(screen.queryByText(RELOAD)).toBeNull();
      cleanup();
    }
  });

  it("is not told on a phone, which has its files with it", () => {
    Object.assign(Platform, { OS: "ios" });
    render(show(OPENING));
    pass(60);
    expect(screen.queryByText(RELOAD)).toBeNull();
  });

  it("has Retry reload the page only where nothing else can help", () => {
    const retryManifest = vi.fn();
    const error = { state: "error", message: "No" };
    render(show({ retryManifest, downloadStatus: error }));
    fireEvent.click(screen.getByText("Retry"));
    expect([retryManifest.mock.calls.length, reload.mock.calls.length]).toEqual([1, 0]);
    cleanup();
    render(show({ retryManifest, downloadStatus: { ...error, mustReload: true } }));
    fireEvent.click(screen.getByText("Retry"));
    expect([retryManifest.mock.calls.length, reload.mock.calls.length]).toEqual([1, 1]);
    vi.spyOn(navigator, "onLine", "get").mockReturnValueOnce(false);
    fireEvent.click(screen.getByText("Retry"));
    expect([retryManifest.mock.calls.length, reload.mock.calls.length]).toEqual([2, 1]);
  });
});
