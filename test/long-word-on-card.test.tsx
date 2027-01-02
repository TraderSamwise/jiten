// @vitest-environment jsdom

/** A word that is asked is never wider than its flashcard, on the real study screen. */
import React from "react";
import { screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { closePage, databases, openDatabases, openPage, type UserDb } from "./real-pages";

// What the components get as "react-native".
const { Dimensions } = await vi.importActual<typeof import("react-native")>("react-native-web");
vi.mock("@/lib/env", () => ({ env: { API_BASE_URL: "http://localhost" } }));

import { splitMorae } from "@/components/PitchAccent";
import StudyScreen from "@/app/(tabs)/lists/study";
import { useListsStore } from "@/stores/lists";

let userDb: UserDb;
beforeEach(async () => {
  userDb = await openDatabases();
});
afterEach(() => {
  closePage();
  useListsStore.setState(useListsStore.getInitialState());
  vi.restoreAllMocks();
});

/** The word on the front, which is the larger one. */
async function ask(word: string, width: number) {
  vi.spyOn(Dimensions, "get").mockReturnValue({ width, height: 800, scale: 2, fontScale: 1 });
  await databases().dictDb.getAllAsync(
    "UPDATE kanji SET text = ? WHERE entry_id = 1 RETURNING id",
    [word],
  );
  await userDb.runAsync(
    `UPDATE lists SET flashcard_mode = 'add_order', front_faces = '["kanji"]',
       back_faces = '["english"]' WHERE id = 'l'`,
  );
  await useListsStore.getState().load(userDb);
  await openPage(<StudyScreen />, { listId: "l" });
  const sizeOf = (el: HTMLElement) => parseFloat(el.style.fontSize) || 0;
  const [front] = screen.getAllByText(word).sort((a, b) => sizeOf(b) - sizeOf(a));
  const lines = Number(front.style.getPropertyValue("-webkit-line-clamp")) || 1;
  return { size: sizeOf(front), lines };
}

/** The sizes of the sounds of a reading, drawn one by one below the line of its accent. */
async function askReading(reading: string, width: number, fontScale = 1) {
  vi.spyOn(Dimensions, "get").mockReturnValue({ width, height: 800, scale: 2, fontScale });
  const { dictDb } = databases();
  await dictDb.getAllAsync("UPDATE kana SET text = ? WHERE entry_id = 1 RETURNING id", [reading]);
  await dictDb.getAllAsync("INSERT INTO pitch_accents VALUES (1, ?, 3) RETURNING entry_id", [
    reading,
  ]);
  await userDb.runAsync(
    `UPDATE lists SET flashcard_mode = 'add_order', front_faces = '["kana"]',
       back_faces = '["english"]' WHERE id = 'l'`,
  );
  await useListsStore.getState().load(userDb);
  await openPage(<StudyScreen />, { listId: "l" });
  const sounds = splitMorae(reading);
  const shown = screen.getAllByText((text) => sounds.includes(text));
  expect(shown.length).toBeGreaterThanOrEqual(sounds.length);
  return Math.max(...shown.map((el) => parseFloat(el.style.fontSize)));
}

it.each(["きゅうきゅうしゃ", "しゅっちょうじょ", "コミュニケーション"])(
  "the reading %s with its accent is there whole on a phone",
  async (reading) => {
    expect((await askReading(reading, 390)) * reading.length).toBeLessThanOrEqual(278 - 24);
  },
);

it.each([1.35, 2])(
  "so is ありがとう where a phone draws its text %s times as large",
  async (scale) => {
    const size = await askReading("ありがとう", 390, scale);
    expect(size * scale * 5).toBeLessThanOrEqual(278 - 24);
  },
);

it("a reading without sounds of two letters is as large as ever", async () => {
  expect(await askReading("おはよう", 390)).toBe(36);
});

describe.each([
  ["a phone", 390, 278],
  ["an iPad", 820, 708],
])("on %s", (_, width, card) => {
  it.each(["ご苦労様", "図書館員達", "コミュニケーション", "お誕生日おめでとうございます"])(
    "%s is there whole",
    async (word) => {
      const { size, lines } = await ask(word, width);
      expect(size).toBeGreaterThanOrEqual(36);
      expect(Math.ceil([...word].length / Math.floor(card / size))).toBeLessThanOrEqual(lines);
    },
  );

  it("a word that fits is as large as ever", async () => {
    expect(await ask("子猫達", width)).toEqual({ size: 84, lines: 1 });
  });
});
