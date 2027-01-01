// @vitest-environment jsdom

/** What gives way in a low window. No test page here is laid out: these are the sizes asked for. */
import React from "react";
import { act, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { closePage, openDatabases, openPage } from "./real-pages";

// What the components get as "react-native".
const { Dimensions } = await vi.importActual<typeof import("react-native")>("react-native-web");
/** What the card's row was told about the keyboard. */
const h = vi.hoisted(() => ({ avoids: {} as { enabled?: boolean; behavior?: string } }));
const native = (await import("react-native")) as any;
const Row = native.KeyboardAvoidingView;
const WatchedRow = (props: object) => {
  h.avoids = props;
  return <Row {...props} />;
};
vi.mock("@/lib/env", () => ({ env: { API_BASE_URL: "http://localhost" } }));

import { GameSelectScreen } from "@/components/GameSelectScreen";
import StudyScreen from "@/app/(tabs)/lists/study";

const windowOf = (width: number) =>
  vi.spyOn(Dimensions, "get").mockReturnValue({ width, height: 800, scale: 2, fontScale: 1 });

beforeEach(async () => {
  vi.spyOn(native, "KeyboardAvoidingView", "get").mockReturnValue(WatchedRow);
  await openDatabases();
});
afterEach(() => {
  closePage();
  vi.restoreAllMocks();
});

describe("a flashcard", () => {
  type LaidOut = HTMLElement & { __reactLayoutHandler?: (event: object) => void };
  const card = () =>
    [...document.querySelectorAll<LaidOut>("div")].find((el) => el.style.height === "400px")!;
  /** What react-native-web calls once the browser has laid the card out. */
  const layOutCard = (height: number) =>
    act(async () => card().__reactLayoutHandler!({ nativeEvent: { layout: { height } } }));
  const linesOfMeaning = () =>
    screen.getAllByText(/cat/).map((el) => Number(el.style.getPropertyValue("-webkit-line-clamp")));

  it("is lower where there is less room, and its buttons are not", async () => {
    await openPage(<StudyScreen />, { listId: "l" });
    expect(card().style.flexShrink).toBe("1");
  });

  it.each([
    ["a phone", 375, 400, 4],
    ["a low window", 600, 190, 3],
    ["an iPad", 820, 400, 12],
    ["an iPad's keyboard", 1180, 220, 4],
  ])("has as many lines of a meaning as fit on %s", async (_, width, height, lines) => {
    windowOf(width);
    await openPage(<StudyScreen />, { listId: "l" });
    await layOutCard(height);
    expect(linesOfMeaning()).toContain(lines);
  });
});

it.each([
  [400, false],
  [678, false],
  [744, true],
])("a typed card makes room for the keyboard in a window of %i: %s", async (width, isAvoiding) => {
  windowOf(width);
  await openPage(<StudyScreen />, { listId: "l" });
  expect(h.avoids.enabled).toBe(isAvoiding);
});

it("the start page of a game scrolls where it does not fit", async () => {
  const filter = { reviewCount: 1, learnCount: 1, allCount: 1 };
  const none = () => {};
  await openPage(
    <GameSelectScreen
      {...{ title: "Game", wordFilter: filter, selectedFilter: "all" }}
      {...{ onFilterChange: none, onStart: none }}
    />,
  );
  let at: HTMLElement | null = screen.getByText("Start");
  while (at && getComputedStyle(at).overflowY !== "auto") at = at.parentElement;
  expect(at).not.toBeNull();
});
