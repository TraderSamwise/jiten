// @vitest-environment jsdom

/** How wide a page gets on a tablet. No test page here is laid out: these are the sizes asked for. */
import React from "react";
import { renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { closePage, openDatabases, openPage } from "./real-pages";

// What the components get as "react-native".
const { Dimensions, Platform } =
  await vi.importActual<typeof import("react-native")>("react-native-web");
vi.mock("@/lib/env", () => ({ env: { API_BASE_URL: "http://localhost" } }));

import { GamesModal } from "@/components/GamesModal";
import { GameSelectScreen } from "@/components/GameSelectScreen";
import { KanjiDetail } from "@/components/KanjiDetail";
import { StepPage } from "@/components/rtk/StepPage";
import StatsScreen from "@/app/(tabs)/lists/stats";
import { useSidePadding } from "@/lib/use-container-width";

const windowOf = (width: number) =>
  vi.spyOn(Dimensions, "get").mockReturnValue({ width, height: 1000, scale: 2, fontScale: 1 });
const runOn = (os: string) => Object.assign(Platform, { OS: os });

beforeEach(openDatabases);
afterEach(() => {
  closePage();
  runOn("web");
  vi.restoreAllMocks();
});

describe("the padding beside a column", () => {
  const paddings = (width: number) => {
    windowOf(width);
    return renderHook(() => [
      useSidePadding("form", "px-6"),
      useSidePadding("page", "px-4"),
      useSidePadding("list"),
    ]).result.current;
  };

  // The first two stand for classes, whose rem is 14 on phones.
  it.each([
    ["web", [24, 16, 16]],
    ["ios", [21, 14, 16]],
  ])("is on phones and in a split screen what it was (%s)", (os, before) => {
    runOn(os);
    for (const width of [320, 507, 678, 743]) expect(paddings(width)).toEqual(before);
  });

  it("leaves 500, 700 and 800 on an iPad", () => {
    runOn("ios");
    expect(paddings(744)).toEqual([122, 22, 16]);
    expect(paddings(820)).toEqual([160, 60, 16]);
    expect(paddings(1366)).toEqual([433, 333, 283]);
  });

  it("goes by the 960 that the website has of a wide window", () => {
    expect(paddings(1920)).toEqual([230, 130, 80]);
  });
});

/** The innermost padding around a text. */
function paddingAround(text: string | RegExp) {
  let at: HTMLElement | null = screen.getAllByText(text)[0];
  while (at && !(parseFloat(at.style.paddingLeft) >= 100)) at = at.parentElement;
  return at?.style.paddingLeft;
}

describe("on an iPad held sideways", () => {
  beforeEach(() => {
    runOn("ios");
    windowOf(1366);
  });

  it("the start page of a game is 500 wide", async () => {
    const filter = { reviewCount: 1, learnCount: 1, allCount: 1 };
    const none = () => {};
    await openPage(
      <GameSelectScreen
        {...{ title: "Game", wordFilter: filter, selectedFilter: "all" }}
        {...{ onFilterChange: none, onStart: none }}
      />,
    );
    expect(paddingAround("Game")).toBe("433px");
  });

  it("the statistics are 700 wide", async () => {
    await openPage(<StatsScreen />, { listId: "l" });
    expect(paddingAround("Today")).toBe("333px");
  });

  it("the page of a kanji is 800 wide", async () => {
    await openPage(<KanjiDetail literal="猫" />);
    expect(paddingAround("Midori")).toBe("283px");
  });
});

it("a step of a course is 800 wide as well", async () => {
  windowOf(1366);
  runOn("ios");
  await openPage(<StepPage>step</StepPage>);
  expect(paddingAround("step")).toBe("283px");
});

describe("a dialog", () => {
  const width = async (os: string, window: number) => {
    runOn(os);
    windowOf(window);
    await openPage(<GamesModal visible onClose={() => {}} listId="l" />);
    let at: HTMLElement | null = screen.getByText("Typing Game");
    while (at && !at.style.maxWidth) at = at.parentElement;
    return at?.style.maxWidth;
  };

  it("is 500 wide on an iPad, as on the website", async () => {
    expect(await width("ios", 744)).toBe("500px");
    closePage();
    expect(await width("web", 375)).toBe("500px");
  });

  it("keeps the margins of a phone in a split screen", async () => {
    expect(await width("ios", 678)).toBeUndefined();
  });
});
