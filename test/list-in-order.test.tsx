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
import { answerInPlace, resetPlace, startOver } from "@/lib/study-place";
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
  beforeEach(async () => {
    for (const word of [1, 2, 3, 4]) await answer(word);
    // Two taps, of which only the first finds it finished.
    await Promise.all([startOver(drizzle(), "l"), startOver(drizzle(), "l")]);
  });

  it("has its words as learned all the same", async () => {
    expect(await learned()).toEqual([4, 0]);
    await answer(1);
    expect(await statistics()).toBe("Total4Studied1Remaining3Times finished before1");
    expect(await learned()).toEqual([4, 0]);
    expect(await button()).toBe("Study (3 left)");
  });

  it("counts each time", async () => {
    for (const word of [1, 2, 3, 4]) await answer(word);
    await startOver(drizzle(), "l");
    expect(await statistics()).toMatch(/Times finished before2$/);
  });

  it("forgets them when its progress is reset", async () => {
    await resetPlace(drizzle(), "l");
    expect(await learned()).toEqual([0, 4]);
    expect(await statistics()).toBe("Total4StudiedRemaining4");
  });
});
