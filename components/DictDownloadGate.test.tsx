// @vitest-environment jsdom

/** What lies over the first pages on the website until they are drawn. */
import React from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ database: {} as Record<string, unknown> }));
vi.mock("react-native", async () => ({ ...(await vi.importActual<object>("react-native-web")) }));
vi.mock("@/db/provider", () => ({ useDatabase: () => h.database }));
vi.mock("@/db/dict-download", () => ({ sizeToFetch: () => "31 MB" }));
vi.mock("@/lib/version", () => ({ getVersionString: () => "", getVersionCode: () => "" }));
vi.stubGlobal("React", React);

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
