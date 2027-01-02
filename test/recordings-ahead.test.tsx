// @vitest-environment jsdom

/** Recordings that play by themselves as a card is turned are here before that. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  leaveStudy,
  openBench,
  openStudy,
  press,
  useStudyClock,
  wordsPrepared,
} from "./study-screen";

beforeEach(() => useStudyClock("2026-05-14T09:00:00"));
afterEach(async () => {
  await leaveStudy();
  vi.useRealTimers();
});

it("prepares the card in view and the next one", async () => {
  await openBench({ mode: "srs", words: 4, list: { auto_play_audio: 1 } });
  await openStudy();
  expect(new Set(wordsPrepared())).toEqual(new Set([1, 2]));
  await press(/^Pass/);
  expect(new Set(wordsPrepared())).toEqual(new Set([2, 3]));
});

it("prepares none if they do not play by themselves", async () => {
  await openBench({ mode: "srs", words: 4 });
  await openStudy();
  await press(/^Pass/);
  expect(wordsPrepared()).toEqual([]);
});
