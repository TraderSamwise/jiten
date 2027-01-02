// @vitest-environment jsdom

/** What gives way in a low window. No test page here is laid out: these are the sizes asked for. */
import React from "react";
import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { closePage, openDatabases, openPage, type UserDb } from "./real-pages";

// What the components get as "react-native".
const { Dimensions, Platform } =
  await vi.importActual<typeof import("react-native")>("react-native-web");
/** What the card's row was told about the keyboard. */
const h = vi.hoisted(() => ({ avoids: {} as { enabled?: boolean; behavior?: string } }));
const native = (await import("react-native")) as any;
const Row = native.KeyboardAvoidingView;
const WatchedRow = (props: object) => {
  h.avoids = props;
  return <Row {...props} />;
};
vi.mock("@/lib/env", () => ({ env: { API_BASE_URL: "http://localhost" } }));

import { GameOverScreen } from "@/components/connect-game/GameOverScreen";
import { GameSelectScreen } from "@/components/GameSelectScreen";
import StudyScreen from "@/app/(tabs)/lists/study";
import { useListsStore } from "@/stores/lists";
import { createInitialState } from "@/lib/connect-game/engine";

const windowOf = (width: number, fontScale = 1) =>
  vi.spyOn(Dimensions, "get").mockReturnValue({ width, height: 800, scale: 2, fontScale });

let userDb: UserDb;
beforeEach(async () => {
  vi.spyOn(native, "KeyboardAvoidingView", "get").mockReturnValue(WatchedRow);
  userDb = await openDatabases();
});
afterEach(() => {
  closePage();
  Object.assign(Platform, { OS: "web", isPad: undefined });
  useListsStore.setState(useListsStore.getInitialState());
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

  it("is lower where there is less room", async () => {
    await openPage(<StudyScreen />, { listId: "l" });
    expect(card().style.flexShrink).toBe("1");
  });

  it("keeps the answer in view below a long meaning that was asked", async () => {
    await userDb.runAsync(
      `UPDATE lists SET front_faces = '["english"]', back_faces = '["kana"]' WHERE id = 'l'`,
    );
    await useListsStore.getState().load(userDb);
    await openPage(<StudyScreen />, { listId: "l" });
    await layOutCard(223);
    // On its front three, and on its back what fits above the answer.
    expect(linesOfMeaning()).toEqual(expect.arrayContaining([3, 6]));
  });

  it.each([
    ["a phone", 375, 400, 4],
    ["a low window", 600, 190, 4],
    ["a phone with the largest text", 375, 325, 13, 3.1],
    ["an iPad", 820, 400, 12],
    ["an iPad with larger text", 820, 400, 8, 1.35],
    ["an iPad's keyboard", 1180, 220, 4],
  ])(
    "has the lines of a meaning that it can on %s",
    async (_, width, height, lines, fontScale = 1) => {
      windowOf(width, fontScale);
      await openPage(<StudyScreen />, { listId: "l" });
      await layOutCard(height);
      expect(linesOfMeaning()).toContain(lines);
    },
  );
});

describe("the back of a flashcard", () => {
  const back = () => {
    let at: HTMLElement | null = screen.getAllByText(/cat/).at(-1)!;
    while (at && !/auto|hidden|scroll/.test(at.style.overflowY + getComputedStyle(at).overflowY))
      at = at.parentElement;
    return at!;
  };
  type LaidOut = HTMLElement & { __reactLayoutHandler?: (event: object) => void };
  const content = () => back().firstElementChild as LaidOut;
  const layOut = (height: number) =>
    act(async () =>
      content().__reactLayoutHandler!({ nativeEvent: { layout: { width: 300, height } } }),
    );

  it.each(["simple_srs", "srs", "add_order"])(
    "scrolls from its top where it is higher than the card, once it is turned up: %s",
    async (mode) => {
      await userDb.runAsync(`UPDATE lists SET flashcard_mode = ? WHERE id = 'l'`, [mode]);
      await useListsStore.getState().load(userDb);
      await openPage(<StudyScreen />, { listId: "l" });
      await layOut(430);
      expect(getComputedStyle(back()).overflowY).toBe("hidden");
      back().scrollTop = 20;
      await act(async () => void fireEvent.click(screen.getByLabelText("Show answer")));
      expect(getComputedStyle(back()).overflowY).toBe("auto");
      expect(back().scrollTop).toBe(0);
    },
  );

  it("does not scroll where it fits", async () => {
    await openPage(<StudyScreen />, { listId: "l" });
    await layOut(398);
    await act(async () => void fireEvent.click(screen.getByLabelText("Show answer")));
    expect(getComputedStyle(back()).overflowY).toBe("hidden");
  });
});

describe("a typed card makes room for the keyboard", () => {
  it.each([
    ["not on a phone", "ios", false, 400, false],
    ["on an iPad", "ios", true, 1180, true],
    ["on an iPad in a narrow part of a split screen", "ios", true, 400, true],
    ["on an Android tablet", "android", undefined, 744, true],
    ["not on an Android phone", "android", undefined, 678, false],
  ])("%s", async (_, OS, isPad, width, isAvoiding) => {
    Object.assign(Platform, { OS, isPad });
    windowOf(width);
    await openPage(<StudyScreen />, { listId: "l" });
    // The other behavior does not settle on Android once the window was turned.
    expect(h.avoids).toMatchObject({ enabled: isAvoiding, behavior: "padding" });
  });
});

/** The view around a text that scrolls where it does not fit. */
function scrollerOf(text: string) {
  let at: HTMLElement | null = screen.getByText(text);
  while (at && getComputedStyle(at).overflowY !== "auto") at = at.parentElement;
  return at;
}

it("the start page of a game scrolls where it does not fit", async () => {
  const filter = { reviewCount: 1, learnCount: 1, allCount: 1 };
  const none = () => {};
  await openPage(
    <GameSelectScreen
      {...{ title: "Game", wordFilter: filter, selectedFilter: "all" }}
      {...{ onFilterChange: none, onStart: none }}
    />,
  );
  expect(scrollerOf("Start")).not.toBeNull();
});

it("the end of the connect game scrolls where it does not fit", async () => {
  const none = () => {};
  const state = createInitialState("zen", 60, [], 300, 300);
  await openPage(
    <GameOverScreen state={state} endedAt={Date.now()} onPlayAgain={none} onReturn={none} />,
  );
  expect(scrollerOf("Play Again")).not.toBeNull();
});
