import { describe, expect, it } from "vitest";
import type { DictEntry } from "@/db/types";
import {
  applyMatch,
  createInitialState,
  handleInvalidSwipe,
  pauseGame,
  resumeGame,
  setFieldSize,
  spawnWave,
  tick,
} from "./engine";
import { evaluateSwipe } from "./matcher";
import { areTooClose } from "./layout";
import { accuracyOf } from "./scoring";
import type { BubbleKind, GameState } from "./types";

const KINDS: BubbleKind[][] = [
  ["kanji", "reading", "meaning"],
  ["kanji", "reading"],
  ["kanji", "meaning"],
  ["reading", "meaning"],
];
const SPEEDS = ["easy", "normal", "hard"] as const;
const MODES = ["timed", "survival", "zen"] as const;

const word = (
  id: number,
  over: { kanji?: string | null; kana?: string; gloss?: string; misc?: string } = {},
) =>
  ({
    id,
    kanji: over.kanji === null ? [] : [{ text: over.kanji ?? `漢${id}`, tags: [] }],
    kana: [{ text: over.kana ?? `かな${id}`, tags: [] }],
    senses: [{ glosses: [{ lang: "eng", text: over.gloss ?? `meaning ${id}` }], misc: over.misc }],
  }) as unknown as DictEntry;

const words = (count: number) => Array.from({ length: count }, (_, i) => word(i + 1));

function game(
  entries: DictEntry[],
  kinds: BubbleKind[] = KINDS[0],
  speed: (typeof SPEEDS)[number] = "hard",
  mode: (typeof MODES)[number] = "zen",
): GameState {
  const state = createInitialState(mode, 90, entries, 390, 650, speed, new Set(kinds));
  // A wave that looks for words without end fails here instead of hanging the run.
  let queue = state.entryQueue;
  let looks = 0;
  Object.defineProperty(state, "entryQueue", {
    get: () => {
      if (++looks > 100_000) throw new Error("spawnWave does not end");
      return queue;
    },
    set: (next) => (queue = next),
  });
  return state;
}

const wordsIn = (bubbles: { entryId: number }[]) => new Set(bubbles.map((b) => b.entryId)).size;

describe("waves on short lists", () => {
  it("fills what the list allows, for every length, speed, mode and choice of kinds", () => {
    for (const speed of SPEEDS)
      for (const mode of MODES)
        for (const kinds of KINDS)
          for (let count = 3; count <= 12; count++) {
            const state = game(words(count), kinds, speed, mode);
            const seen = new Set<number>();
            for (state.wave = 1; state.wave <= 12; state.wave++) {
              const wave = spawnWave(state, 0);
              expect(wave).toHaveLength(wordsIn(wave) * kinds.length);
              expect(wordsIn(wave)).toBeGreaterThanOrEqual(2);
              expect(wordsIn(wave)).toBeLessThanOrEqual(count);
              wave.forEach((b) => seen.add(b.entryId));
              state.activeEntryIds.clear();
            }
            expect(seen.size).toBe(count);
          }
  });

  it("adds only words that are not on the field, and none when all of them are", () => {
    for (const speed of SPEEDS)
      for (const kinds of KINDS)
        for (let count = 3; count <= 12; count++) {
          const state = game(words(count), kinds, speed);
          for (state.wave = 1; state.wave <= 12; state.wave++) {
            state.bubbles.push(...spawnWave(state, 0));
          }
          expect(state.bubbles).toHaveLength(count * kinds.length);
          expect(wordsIn(state.bubbles)).toBe(count);
        }
  });

  it("goes on, wave after wave, when nothing is matched", () => {
    const state = game(words(3), KINDS[1]);
    state.bubbles = spawnWave(state, 0);
    let waves = 1;
    for (let now = 0; now < 200_000; now += 100) {
      const { needsNewWave, gameOver } = tick(state, now, 100);
      expect(gameOver).toBe(false);
      if (!needsNewWave) continue;
      state.wave++;
      state.bubbles = spawnWave(state, now);
      expect(state.bubbles).toHaveLength(6);
      waves++;
    }
    expect(waves).toBeGreaterThan(10);
  });
});

describe("bubbles that look the same", () => {
  it("never belong to two words on the field", () => {
    const alike = [
      word(1, { kanji: "方", kana: "かた" }),
      word(2, { kanji: "方", kana: "ほう" }),
      word(3, { kanji: "橋", kana: "はし" }),
      word(4, { kanji: "箸", kana: "はし" }),
      word(5, { gloss: "to look after someone" }),
      word(6, { gloss: "to look after somebody" }),
    ];
    for (let round = 0; round < 50; round++) {
      const state = game(alike);
      const seen = new Set<number>();
      for (state.wave = 1; state.wave <= 12; state.wave++) {
        state.bubbles = spawnWave(state, 0);
        state.bubbles.forEach((b) => seen.add(b.entryId));
        const texts = state.bubbles.map((b) => b.text);
        expect(new Set(texts).size).toBe(texts.length);
        state.activeEntryIds.clear();
      }
      expect(seen.size).toBe(6);
    }
  });
});

describe("a word that is usually in kana", () => {
  const page = word(1, { kanji: "頁", kana: "ページ", gloss: "page", misc: "uk" });
  const spawned = (kinds: BubbleKind[]) => {
    const state = game([page], kinds);
    state.wave = 1;
    return spawnWave(state, 0).map(({ kind, text }) => [kind, text]);
  };

  it("has no bubble for the kanji", () => {
    expect(spawned(KINDS[0]).sort()).toEqual([
      ["meaning", "page"],
      ["reading", "ページ"],
    ]);
  });

  it("is not on a field of kanji and readings, as a word without kanji", () => {
    expect(spawned(["kanji", "reading"])).toEqual([]);
  });
});

describe("a swipe", () => {
  const swipe = (...picked: [entry: number, kinds: number][]) => {
    const state = game(words(3));
    state.bubbles = spawnWave(state, 0);
    return evaluateSwipe(
      picked.flatMap(([entry, kinds]) =>
        state.bubbles.filter((b) => b.entryId === entry).slice(0, kinds),
      ),
      0,
      0,
    );
  };

  it("through every bubble is wrong", () => {
    expect(swipe([1, 3], [2, 3], [3, 3])).toEqual({ match: null, isInvalid: true });
    expect(swipe([1, 3], [2, 2])).toEqual({ match: null, isInvalid: true });
  });

  it("may touch single bubbles of other words on its way", () => {
    expect(swipe([1, 3], [2, 1], [3, 1]).match).toMatchObject({ type: "triple", entryId: 1 });
    expect(swipe([2, 2], [1, 1]).match).toMatchObject({ type: "pair", entryId: 2 });
  });
});

describe("a pause", () => {
  it("of the player outlasts leaving the app and coming back", () => {
    const state = game(words(3));
    state.startedAt = 0;
    state.bubbles = spawnWave(state, 0);
    const spawnedAt = state.bubbles.map((b) => b.spawnedAt);
    pauseGame(state, "player", 1000);
    pauseGame(state, "app", 2000);
    expect(resumeGame(state, 5000, "app")).toBe(false);
    expect(tick(state, 60_000, 16).expired).toEqual([]);
    expect(resumeGame(state, 61_000)).toBe(true);
    expect(state.startedAt).toBe(60_000);
    expect(state.bubbles.map((b) => b.spawnedAt)).toEqual(spawnedAt.map((at) => at + 60_000));
  });

  it("of the app ends when the player comes back", () => {
    const state = game(words(3));
    pauseGame(state, "app", 1000);
    expect(resumeGame(state, 5000, "app")).toBe(true);
    expect(resumeGame(state, 9000, "app")).toBe(false);
  });
});

it("counts a run of right swipes to its end, though the points stop growing", () => {
  const state = game(words(10));
  const points: number[] = [];
  for (let i = 0; i < 7; i++) {
    state.bubbles = spawnWave(state, 0);
    const first = state.bubbles.filter((b) => b.entryId === state.bubbles[0].entryId);
    const { match } = evaluateSwipe(first, state.combo, 60_000);
    applyMatch(state, match!);
    points.push(match!.totalPoints);
    state.activeEntryIds.clear();
  }
  expect(state.maxCombo).toBe(7);
  expect(points).toEqual([350, 525, 700, 875, 1050, 1050, 1050]);
  handleInvalidSwipe(state);
  expect(state).toMatchObject({ combo: 0, maxCombo: 7 });
  expect(accuracyOf(state)).toBe(88);
});

describe("the room between bubbles", () => {
  const LONG = Array.from({ length: 40 }, (_, i) =>
    word(i + 1, { gloss: `${i} a meaning of some length`, kana: `ながいかな${i}` }),
  );
  const close = (state: GameState) =>
    state.bubbles.some((a, i) =>
      state.bubbles
        .slice(i + 1)
        .some((b) => areTooClose(a, b, state.fieldWidth, state.fieldHeight)),
    );

  it.each([
    ["an ordinary phone", 400, 690],
    ["a small one", 375, 540],
  ])("keeps them apart on %s, in every wave and as they drift", (_, width, height) => {
    for (const speed of SPEEDS)
      for (const kinds of KINDS)
        for (const wave of [1, 3, 5]) {
          const state = game(LONG, kinds, speed, "timed");
          Object.assign(state, { wave, fieldWidth: width, fieldHeight: height });
          state.startedAt = 0;
          state.bubbles = spawnWave(state, 0);
          expect(wordsIn(state.bubbles)).toBeGreaterThan(1);
          expect(close(state)).toBe(false);
          const before = state.bubbles.map(({ x }) => x);
          for (let now = 0; now < 5000; now += 50) tick(state, now, 50);
          expect(close(state)).toBe(false);
          if (state.bubbles[0].vx !== 0)
            expect(state.bubbles.map(({ x }) => x)).not.toEqual(before);
        }
  });

  it("has a word wait for the next wave where there is none for it", () => {
    const state = game(LONG, KINDS[0], "hard", "timed");
    Object.assign(state, { wave: 5, fieldWidth: 320, fieldHeight: 300 });
    state.bubbles = spawnWave(state, 0);
    const up = wordsIn(state.bubbles);
    expect(up).toBeGreaterThan(0);
    expect(up).toBeLessThan(5);
    expect(state.activeEntryIds.size).toBe(up);
    expect(new Set([...state.entryQueue, ...state.activeEntryIds]).size).toBe(LONG.length);
  });

  it("puts as many words as fit in rows, and none in the queue twice", () => {
    for (let n = 0; n < 100; n++) {
      const state = game(LONG.slice(0, 7), KINDS[0], "hard", "timed");
      Object.assign(state, { wave: 5, fieldWidth: 375, fieldHeight: 535 });
      for (let wave = 0; wave < 4; wave++) {
        state.bubbles = spawnWave(state, 0);
        expect(close(state)).toBe(false);
        // Six rows of 337: 224 and 60 side by side for each word, and two of 108 in a row.
        expect(wordsIn(state.bubbles)).toBe(4);
        const waiting = [...state.entryQueue];
        expect(new Set(waiting).size).toBe(waiting.length);
        state.activeEntryIds.clear();
        state.bubbles = [];
      }
    }
  });

  it("deals the wave anew for a smaller field, and keeps one that fits", () => {
    const state = game(LONG, KINDS[0], "normal", "timed");
    state.wave = 5;
    state.bubbles = spawnWave(state, 0);
    const first = state.bubbles;
    setFieldSize(state, state.fieldWidth, state.fieldHeight + 200, 1000);
    expect(state.bubbles).toBe(first);
    setFieldSize(state, 0, 0, 1500); // under another page of the website
    expect(state.bubbles).toBe(first);
    setFieldSize(state, 375, 480, 2000);
    expect(close(state)).toBe(false);
    expect(wordsIn(state.bubbles)).toBeGreaterThan(1);
    expect(state.activeEntryIds.size).toBe(wordsIn(state.bubbles));
    state.bubbles = [{ ...state.bubbles[0], x: 0.1, width: 224 }];
    setFieldSize(state, 320, 480, 3000);
    expect(state.bubbles.every((b) => b.x * 320 >= b.width / 2)).toBe(true);
    const all = [...state.entryQueue, ...state.activeEntryIds];
    expect([all.length, new Set(all).size]).toEqual([LONG.length, LONG.length]);
  });

  it("shows one word on any field, if need be over each other", () => {
    const state = game(LONG);
    Object.assign(state, { fieldWidth: 320, fieldHeight: 90 });
    expect(wordsIn(spawnWave(state, 0))).toBe(1);
    const flat = game(LONG);
    Object.assign(flat, { fieldWidth: 320, fieldHeight: 1 });
    expect(wordsIn(spawnWave(flat, 0))).toBe(1);
  });
});
