// @vitest-environment jsdom

/** Where the connect game shows what was missing from a match. */
import React from "react";
import { act, fireEvent, screen } from "@testing-library/react";
import { getDefaultStore } from "jotai";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { closePage, openDatabases, openPage, settle, swipe } from "./real-pages";
import * as engine from "@/lib/connect-game/engine";
import type { Bubble } from "@/lib/connect-game/types";
import { connectBubbleKindsAtom } from "@/stores/settings";
import ConnectGameScreen from "@/app/(tabs)/lists/connect-game";

vi.mock("@/components/connect-game/SwipeTrail", () => ({ SwipeTrail: () => null }));

// What the page gets as "react-native".
const { Dimensions, Platform } =
  await vi.importActual<typeof import("react-native")>("react-native-web");

const STATUS_BAR = 24;
const HEADER = { y: 40, height: 56 };
/** In a window wider than the app. */
const FIELD = { left: 203, top: 130, width: 960, height: 500 };

const bubble = (kind: Bubble["kind"], x: number): Bubble => ({
  ...{ id: kind, entryId: 1, kind, text: kind, x, y: 0.5, vx: 0, vy: 0, width: 60, height: 40 },
  ...{ spawnedAt: 0, lifetime: Infinity, collected: false, matched: false, expired: false },
});

type LaidOut = { __reactLayoutHandler?: (event: object) => void };
/** What react-native-web calls once the browser has laid a view out. */
const onLayout = (el: Element) => (el as LaidOut).__reactLayoutHandler;
const layOut = (el: Element, layout: object) =>
  act(async () => onLayout(el)?.({ nativeEvent: { layout } }));

beforeEach(async () => {
  await openDatabases();
  const window = { width: 1366, height: 700, scale: 1, fontScale: 1 };
  vi.spyOn(Dimensions, "get").mockReturnValue(window);
  vi.spyOn(engine, "spawnWave")
    .mockReturnValue([])
    .mockReturnValueOnce([bubble("kanji", 0.2), bubble("reading", 0.6)]);
  getDefaultStore().set(connectBubbleKindsAtom, { kanji: true, reading: true, meaning: false });
});
afterEach(() => {
  closePage();
  Object.assign(Platform, { OS: "web" });
  vi.restoreAllMocks();
});

const header = () => screen.getByText("Connect Game").parentElement!;

/** Swipes from the one bubble to the other, and returns the label. */
async function match(os: string) {
  await openPage(<ConnectGameScreen />, { listId: "l" });
  fireEvent.click(screen.getByText("Start"));
  await settle();
  await layOut(header(), { x: 0, width: FIELD.width, ...HEADER });
  const views = [...document.querySelectorAll<HTMLElement>("div")];
  const field = views.filter((el) => onLayout(el) && el !== header()).at(-1)!;
  await layOut(field, { x: 0, y: 0, width: FIELD.width, height: FIELD.height });
  // `measureInWindow` goes by the first and `measure` by the others. Android's first one leaves
  // out the status bar.
  const seen = { ...FIELD, top: os === "android" ? FIELD.top - STATUS_BAR : FIELD.top };
  vi.spyOn(field, "getBoundingClientRect").mockReturnValue(seen as DOMRect);
  const edges = { offsetLeft: 203, offsetTop: 130, offsetWidth: 960, offsetHeight: 500 };
  for (const [edge, value] of Object.entries(edges))
    Object.defineProperty(field, edge, { value, configurable: true });
  Object.assign(Platform, { OS: os });
  await swipe([0.2, 0.4, 0.6].map((x) => ({ x: x * FIELD.width, y: 250 })));
  return screen.getByText("cat").parentElement!;
}

it.each(["web", "ios", "android"])("is where the swipe ended (%s)", async (os) => {
  const label = await match(os);
  // Its middle, at first by the most it can be wide, which is 200.
  expect([label.style.left, label.style.top]).toEqual(["679px", "368px"]);
  // Phones place it from the edges of what it is in, which has to be the whole page.
  expect(label.parentElement).toBe(header().parentElement);
});

it("goes under what covers a paused game, which leaves the header free", async () => {
  const label = await match("web");
  fireEvent.click(screen.getByText("Pause"));
  await settle();
  let cover = screen.getByText("Paused");
  while (cover.parentElement && cover.parentElement !== label.parentElement)
    cover = cover.parentElement;
  expect(cover.parentElement).toBe(label.parentElement);
  expect(label.compareDocumentPosition(cover)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  expect(Number(cover.style.zIndex)).toBeGreaterThanOrEqual(Number(label.style.zIndex));
  expect(cover.style.top).toBe(`${HEADER.y + HEADER.height}px`);
});
