// @vitest-environment jsdom

/** What the pages say of a list studied in order: how many words are left, and that it is finished. */
import React from "react";
import { screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { closePage, openDatabases, openPage, type UserDb } from "./real-pages";

vi.mock("@/lib/env", () => ({ env: { API_BASE_URL: "http://localhost" } }));
vi.mock("@/components/BuiltInLists", () => ({ withBuiltInLists: (Page: unknown) => Page }));

import ListScreen from "@/app/(tabs)/lists/[id]";
import { DueCardsSection } from "@/components/DueCardsSection";
import { getUserDrizzle } from "@/db/drizzle";
import { getCardStateDistribution } from "@/lib/practice-stats";
import { removeEntryFromList } from "@/lib/quick-bookmark";
import { answerInPlace, changeList, resetPlace, startOver } from "@/lib/study-place";
import { useListsStore } from "@/stores/lists";

let db: UserDb;
beforeEach(async () => {
  db = await openDatabases(); // one list with four words
  await db.runAsync("UPDATE lists SET configured = 1");
});
afterEach(closePage);

const drizzle = () => getUserDrizzle(db);
const answer = (word: number, correct = true) => answerInPlace(drizzle(), "l", `e${word}`, correct);

async function button() {
  closePage();
  await useListsStore.getState().load(db);
  await openPage(<ListScreen />, { id: "l" });
  return screen.getByRole("button", { name: /^Study/ }).textContent;
}
async function statistics() {
  closePage();
  await openPage(<DueCardsSection listId="l" flashcardMode="add_order" showHeader={false} />);
  return document.body.textContent;
}
const learned = async () => {
  const { review, newCount } = await getCardStateDistribution(db, "l", "add_order");
  return [review, newCount];
};

describe("the Study button", () => {
  it("says how many words are left", async () => {
    expect(await button()).toBe("Study (4 left)");
    await answer(1);
    await answer(2);
    expect(await button()).toBe("Study (2 left)");
  });

  it("counts a failed word that is asked again, and none that was removed", async () => {
    await answer(1, false);
    await answer(2);
    await answer(3);
    expect(await button()).toBe("Study (2 left)"); // 1 and 4
    expect(await statistics()).toBe("Total4Studied2Remaining2");
    await removeEntryFromList(drizzle(), 2, "l");
    expect(await button()).toBe("Study (2 left)");
  });

  it("says that the list is finished, and can still be pressed", async () => {
    for (const word of [1, 2, 3, 4]) await answer(word);
    expect(await button()).toBe("Study (finished)");
    expect(screen.getByRole<HTMLButtonElement>("button", { name: /^Study/ }).disabled).toBe(false);
  });

  it("has all its cards while nobody has chosen how to study it", async () => {
    await db.runAsync("UPDATE lists SET configured = 0");
    expect(await button()).toBe("Study (4 cards)");
  });
});

describe("a list begun again", () => {
  /** The dictionary has every word but these. */
  const beginAgain = (...lacking: number[]) =>
    startOver(drizzle(), "l", async (rows) =>
      rows.map((row) => (lacking.includes(row.entry_id) ? null : row)),
    );
  const finish = async (words = [1, 2, 3, 4]) => {
    for (const word of words) await answer(word);
  };
  const add = (word: number) =>
    db.runAsync(
      `INSERT INTO list_entries (id, list_id, entry_id, added_at, position, updated_at)
       VALUES (?, 'l', ?, '', ?, '')`,
      [`e${word}`, word, word],
    );

  it("has its words as learned all the same", async () => {
    await finish();
    expect(await beginAgain()).toBe(true);
    expect(await learned()).toEqual([4, 0]);
    await answer(1);
    expect(await statistics()).toBe("Total4Studied1Remaining3Times finished before1");
    expect(await learned()).toEqual([4, 0]);
    expect(await button()).toBe("Study (3 left)");
  });

  it("is begun only if nothing is left to ask, whatever the page said before", async () => {
    await finish();
    await Promise.all([beginAgain(), beginAgain()]);
    expect(await beginAgain()).toBe(false);
    await answer(1);
    expect(await beginAgain()).toBe(false);
    expect(await statistics()).toBe("Total4Studied1Remaining3Times finished before1");
    await finish();
    await add(5);
    expect(await beginAgain()).toBe(false);
    expect(await button()).toBe("Study (1 left)");
  });

  it("counts each time it was finished, and has words added since as new", async () => {
    await finish();
    await beginAgain();
    await finish();
    await beginAgain();
    await add(5);
    expect(await statistics()).toMatch(/Times finished before2$/);
    expect(await learned()).toEqual([4, 1]);
  });

  it("has no word as learned that the dictionary lacked, and was not finished then", async () => {
    await finish([1, 3]); // 2 was passed over
    await db.runAsync("DELETE FROM app_flags");
    await finish([3]);
    expect(await beginAgain(4)).toBe(true);
    expect(await statistics()).toBe("Total4StudiedRemaining4");
    expect(await learned()).toEqual([3, 1]);
  });

  it("keeps what was learned when its settings are changed", async () => {
    await finish();
    await beginAgain();
    await changeList(drizzle(), "l", (at) =>
      db.runAsync("UPDATE lists SET auto_play_audio = 1, updated_at = ?", [at]),
    );
    expect(await learned()).toEqual([4, 0]);
  });

  it("is where it was if the list could not be written, and counts that not as a time", async () => {
    await finish([1, 2, 3, 4]);
    const write = db.runAsync;
    db.runAsync = async (sql, params) => {
      if (/^\s*UPDATE lists/i.test(sql)) throw new Error("refused");
      return write(sql, params);
    };
    for (let i = 0; i < 2; i++) await expect(beginAgain()).rejects.toThrow();
    db.runAsync = write;
    expect(await button()).toBe("Study (finished)");
    await beginAgain();
    expect(await statistics()).toMatch(/Times finished before1$/);
  });

  it.each([
    ["its progress is reset", () => resetPlace(drizzle(), "l")],
    [
      "another device resets it, or it is made anew",
      () => db.runAsync("UPDATE lists SET study_position = 0, updated_at = '2026-01-01'"),
    ],
  ])("forgets what was learned when %s", async (_, reset) => {
    await finish();
    await beginAgain();
    await answer(1);
    await reset();
    expect(await learned()).toEqual([0, 4]);
    expect(await statistics()).toBe("Total4StudiedRemaining4");
  });
});

it("has no word left to count once it is empty", async () => {
  await db.runAsync("UPDATE list_entries SET deleted_at = 'x'");
  expect(await button()).toBe("Study (0 cards)");
});
