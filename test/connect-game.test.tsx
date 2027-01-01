// @vitest-environment jsdom

/** The connect game's screen: what it says when it cannot start, and its pause. */
import React from "react";
import { act, cleanup, screen } from "@testing-library/react";
import { AppState } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getDefaultStore } from "jotai";
import {
  has,
  leaveStudy,
  openBench,
  openScreen,
  press,
  settle,
  wait,
  useStudyClock,
} from "./study-screen";
import { connectBubbleKindsAtom, connectGameModeAtom } from "@/stores/settings";
import type { GameState } from "@/lib/connect-game/types";

const field = vi.hoisted(() => ({ state: null as GameState | null }));
vi.mock("@/components/connect-game/PlayField", () => ({
  PlayField: ({ state }: { state: GameState }) => {
    field.state = state;
    return <span>field</span>;
  },
}));

import * as search from "@/db/search";
import * as scores from "@/lib/game-scores";
import ConnectGameScreen from "@/app/(tabs)/lists/connect-game";

beforeEach(() => {
  useStudyClock("2026-03-10T10:00:00Z");
  vi.stubGlobal("requestAnimationFrame", (run: () => void) => setTimeout(run, 16));
  vi.stubGlobal("cancelAnimationFrame", clearTimeout);
  getDefaultStore().set(connectGameModeAtom, "timed");
});
afterEach(async () => {
  await leaveStudy();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

async function appIs(state: string) {
  await wait(50);
  await act(async () => {
    (AppState as unknown as { _simulateChange: (s: string) => void })._simulateChange(state);
  });
}

it("says why a list without kanji cannot be played by kanji and kana", async () => {
  await openBench({ mode: "srs", words: 4 });
  const getEntries = search.getEntries;
  vi.spyOn(search, "getEntries").mockImplementation(async (...args) =>
    (await getEntries(...args)).map((entry) => (entry.id < 3 ? entry : { ...entry, kanji: [] })),
  );
  getDefaultStore().set(connectBubbleKindsAtom, { kanji: true, reading: true, meaning: false });
  await openScreen(ConnectGameScreen);
  await press("Start");
  expect(has(/Only 2 of these words can be matched by kanji and kana\./)).toBe(true);
  expect(has("field")).toBe(false);

  await press("Definition");
  expect(has(/Only 2/)).toBe(false);
  await press("Start");
  expect(has("field")).toBe(true);
});

it("does not count a pause as time played when the game is ended from it", async () => {
  getDefaultStore().set(connectGameModeAtom, "zen");
  vi.spyOn(window, "confirm").mockReturnValue(true);
  const { db } = await openBench({ mode: "srs", words: 4 });
  await openScreen(ConnectGameScreen);
  await press("Start");
  await wait(3000);
  field.state!.matchesMade = 1; // or nothing would be stored
  await press("Pause");
  await wait(20_000);
  await press("X");
  const [{ duration_ms }] = await db.getAllAsync<{ duration_ms: number }>(
    "SELECT duration_ms FROM game_scores",
  );
  expect(duration_ms).toBeGreaterThanOrEqual(3000);
  expect(duration_ms).toBeLessThan(4000);
});

it("shows and stores no time below zero when the clock is set back", async () => {
  getDefaultStore().set(connectGameModeAtom, "zen");
  vi.spyOn(window, "confirm").mockReturnValue(true);
  const { db } = await openBench({ mode: "srs", words: 4 });
  await openScreen(ConnectGameScreen);
  await press("Start");
  await wait(3000);
  field.state!.matchesMade = 1;
  vi.setSystemTime(Date.now() - 2 * 3_600_000);
  await press("X");
  expect(has("Game Over")).toBe(true);
  expect(has(/-\d/)).toBe(false);
  expect(await db.getAllAsync("SELECT duration_ms FROM game_scores")).toEqual([{ duration_ms: 0 }]);
});

it("keeps the player's pause when the app comes back, and lifts its own", async () => {
  await openBench({ mode: "srs", words: 4 });
  await openScreen(ConnectGameScreen);
  await press("Start");
  await appIs("background");
  expect(has("Paused")).toBe(true);
  await appIs("active");
  expect(has("Paused")).toBe(false);

  await press("Pause");
  await appIs("background");
  await appIs("active");
  expect(has("Paused")).toBe(true);
  await press("Resume");
  expect(has("Paused")).toBe(false);
  expect(field.state!.pausedFor.size).toBe(0);
  expect(screen.queryByText("Pause")).not.toBeNull();
});

describe("what the end says", () => {
  /** Ends a game that went like this, and gives what is then on the page. */
  async function endWith(mode: "timed" | "survival", went: Partial<GameState>) {
    getDefaultStore().set(connectGameModeAtom, mode);
    vi.spyOn(window, "confirm").mockReturnValue(true);
    await openScreen(ConnectGameScreen);
    await press("Start");
    Object.assign(field.state!, went);
    // At once, before words run out and take points away.
    field.state!.startedAt -= 120_000;
    if (mode === "timed") await wait(100);
    else await press("X");
    expect(has("Game Over")).toBe(true);
    return document.body.textContent!;
  }

  it("does not call a game that the player ended out of lives", async () => {
    await openBench({ mode: "srs", words: 4 });
    expect(await endWith("survival", { lives: 3 })).toContain("Game ended");
    await leaveStudy();
    await openBench({ mode: "srs", words: 4 });
    getDefaultStore().set(connectGameModeAtom, "survival");
    await openScreen(ConnectGameScreen);
    await press("Start");
    await wait(120_000); // no word is matched
    expect(has("Out of lives")).toBe(true);
  });

  it("gives the longest run, and an accuracy only to who swiped", async () => {
    const { db } = await openBench({ mode: "srs", words: 4 });
    const played = { matchesMade: 26, invalidSwipes: 2, maxCombo: 26, score: 900 };
    const text = await endWith("timed", played);
    expect(text).toContain("Best combo26Accuracy93%");
    expect(text).toContain("New High Score!");
    await press("Play Again");
    expect(has("Best: 900")).toBe(true);
    await leaveStudy();

    const idle = await openBench({ mode: "srs", words: 4 });
    const none = await endWith("timed", {});
    expect(none).toContain("Best combo0Accuracy—");
    expect(none).not.toMatch(/High Score|Best:/);
    await press("Play Again");
    expect(has(/Best:/)).toBe(false);
    expect(await idle.db.getAllAsync("SELECT * FROM game_scores")).toEqual([]);
    expect(await db.getAllAsync("SELECT accuracy, max_combo FROM game_scores")).toEqual([
      { accuracy: 93, max_combo: 26 },
    ]);
  });

  it("compares a game with those before it", async () => {
    const { db } = await openBench({ mode: "srs", words: 4 });
    await endWith("timed", { matchesMade: 1, score: 500 });
    cleanup();
    expect(await endWith("timed", { matchesMade: 1, score: 400 })).toContain("Best: 500");
    cleanup();
    expect(await endWith("timed", { score: 0 })).toContain("Best: 500");
    expect(await db.getAllAsync("SELECT score FROM game_scores ORDER BY rowid")).toEqual([
      { score: 500 },
      { score: 400 },
    ]);
  });

  it("says nothing of a best score that could not be read", async () => {
    await openBench({ mode: "srs", words: 4 });
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(scores, "getHighScore").mockRejectedValue(new Error("refused"));
    const text = await endWith("timed", { matchesMade: 1, score: 500 });
    expect(text).not.toMatch(/High Score|Best:/);
  });

  it("stores the game as it ended, and has it as the best of the next one at once", async () => {
    const { db, hold } = await openBench({ mode: "srs", words: 4 });
    const letThrough = hold((sql) => /max\("score"\)/.test(sql));
    await endWith("timed", { matchesMade: 1, score: 500 });
    field.state!.score = 900; // a swipe that was let go too late
    await press("Play Again");
    expect(has(/Best:/)).toBe(false);
    letThrough();
    await settle();
    expect(has("Best: 500")).toBe(true);
    expect(await db.getAllAsync("SELECT score FROM game_scores")).toEqual([{ score: 500 }]);
  });

  it("shows no best of the mode before while that of this one is read", async () => {
    const { hold } = await openBench({ mode: "srs", words: 4 });
    await endWith("timed", { matchesMade: 1, score: 500 });
    await press("Play Again");
    expect(has("Best: 500")).toBe(true);
    const letThrough = hold((sql) => /max\("score"\)/.test(sql));
    await press("Survival");
    expect(has(/Best:/)).toBe(false);
    await press("Timed");
    expect(has(/Best: (?!500)/)).toBe(false);
    letThrough();
    await settle();
    expect(has("Best: 500")).toBe(true);
  });
});
