// @vitest-environment jsdom

/** What is under way goes on as the full dictionary takes the place of the small one. */
import React from "react";
import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  closePage,
  databases,
  openDatabases,
  openFullDictionary,
  openPage,
  openSmallDictionary,
  setCourse,
  setFocused,
  settle,
  tellFromBook,
  type UserDb,
} from "./real-pages";

vi.mock("@/lib/env", () => ({ env: { API_BASE_URL: "http://localhost" } }));
vi.mock("@/components/BuiltInLists", () => ({ withBuiltInLists: (Page: unknown) => Page }));

import BookScreen from "@/app/(tabs)/reader/[bookId]";
import ConnectGameScreen from "@/app/(tabs)/lists/connect-game";
import TypingGameScreen from "@/app/(tabs)/lists/typing-game";
import ListDetailScreen from "@/app/(tabs)/lists/[id]";
import StudyScreen from "@/app/(tabs)/lists/study";
import * as search from "@/db/search";
import { RTK_REVIEW_LIST_ID } from "@/lib/rtk-review";
import { lessonListId } from "@/lib/rtk-graduate";
import { useFlagsStore } from "@/stores/flags";
import { useListsStore } from "@/stores/lists";

type Mode = "srs" | "simple_srs" | "add_order";
let db: UserDb;

beforeEach(async () => {
  vi.useFakeTimers({ now: new Date("2026-05-14T09:00:00"), toFake: ["Date"] });
  db = await openDatabases(); // one list with four words
});
afterEach(() => {
  closePage();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function open(mode: Mode, perSession = 4) {
  await db.runAsync("UPDATE lists SET flashcard_mode = ?, configured = 1, new_per_session = ?", [
    mode,
    perSession,
  ]);
  await useListsStore.getState().load(db);
  await openPage(<StudyScreen />, { listId: "l" });
}
async function press(name: RegExp) {
  vi.setSystemTime(Date.now() + 1000); // a tap right after the last one is dropped
  fireEvent.click(screen.getAllByRole("button", { name })[0]);
  await settle();
}
const text = () => document.body.textContent!.replaceAll("\u00a0", " ");
/** All that the page shows: the count at its top, its cards and its buttons. */
const page = () => {
  const bar = [...document.querySelectorAll<HTMLElement>("div")].find((each) =>
    each.style.width.endsWith("%"),
  );
  return { text: text(), bar: bar?.style.width };
};
const answers = () =>
  db.getAllAsync("SELECT entry_id, session_id FROM practice_events ORDER BY rowid");

/** To its end, and then each session has one summary with all its answers. */
async function expectSummaries() {
  for (let i = 0; i < 40; i++) {
    if (screen.queryByText("Review Now")) await press(/^Review Now/);
    else if (screen.queryAllByRole("button", { name: /^(Pass|Good)/ }).length > 0)
      await press(/^(Pass|Good)/);
    else break;
  }
  const given = await db.getAllAsync(
    "SELECT session_id, COUNT(*) AS answers FROM practice_events GROUP BY session_id ORDER BY 1",
  );
  const summaries = await db.getAllAsync(
    "SELECT session_id, total_items AS answers FROM practice_sessions ORDER BY 1",
  );
  expect(summaries).toEqual(given);
  return given.length;
}

describe.each(["srs", "simple_srs", "add_order"] as const)("a session (%s)", (mode) => {
  it("goes on with its cards, its numbers and the card that is turned over", async () => {
    openSmallDictionary();
    await open(mode);
    await press(/^Pass/);
    await press(/^Pass/);
    await press(/^Show answer/);
    await settle(1000); // the label that rises from the button is gone by then
    const before = page();
    expect(before.text).toContain(mode === "add_order" ? "2 / 4 studied" : "0 / 4 new");
    await openFullDictionary();
    expect(page()).toEqual(before);

    await press(/^Pass/);
    await press(/^Pass/);
    const sessions = new Set((await answers()).map((row: any) => row.session_id));
    expect([(await answers()).length, sessions.size]).toEqual([4, 1]);
    expect(await db.getAllAsync("SELECT * FROM practice_sessions")).toHaveLength(
      mode === "add_order" ? 1 : 0, // only that one is at its end
    );
  });

  it("begins with the full dictionary if the small one was still being read", async () => {
    openSmallDictionary(1);
    let answer = () => {};
    const held = new Promise<void>((resolve) => (answer = resolve));
    const read = search.getEntries;
    vi.spyOn(search, "getEntries").mockImplementationOnce(async (...args) => {
      await held;
      return read(...args);
    });
    await open(mode);
    await openFullDictionary();
    await act(async () => answer());
    await settle(100);
    expect(text()).toContain(mode === "add_order" ? "0 / 4 studied" : "0 / 4 new");
    expect(text()).not.toContain("could not be shown");
  });

  it("asks a word that only the full dictionary has at its end, and not before", async () => {
    openSmallDictionary(1);
    await open(mode);
    const before = page();
    expect(before.text).toContain(mode === "add_order" ? "0 / 4 studied" : "0 / 3 new");
    await openFullDictionary();
    expect(page()).toEqual(before);
    for (let i = 0; i < 30 && !(await answers()).some((row: any) => row.entry_id === 1); i++)
      await press(screen.queryByText("Review Now") ? /^Review Now/ : /^(Pass|Good)/);
    expect((await answers()).at(-1)).toMatchObject({ entry_id: 1 });
  });

  it("keeps the page of its end if the limit of new words is used up", async () => {
    openSmallDictionary(1);
    await open(mode, 3);
    const finish = async () => {
      for (let i = 0; i < 30 && !screen.queryByText("All done!"); i++)
        await press(screen.queryByText("Review Now") ? /^Review Now/ : /^(Pass|Good)/);
    };
    await finish();
    if (mode === "simple_srs") {
      // The place of the word that could not be shown is given to another one.
      await press(/^Continue Studying/);
      await finish();
    }
    const before = text().match(/You studied \d+ cards?: \d+ answers, \d+ right\./)?.[0];
    await openFullDictionary();
    if (mode === "add_order") return expect(text()).toContain("3 / 4 studied"); // it has no limit
    expect(text()).toContain("All done!");
    expect(before && text().includes(before)).toBe(true);
    // The word is there now, and was not when the page was first shown.
    expect(screen.queryByText("Study 1 more new card")).not.toBeNull();
  });

  it("goes on by itself with such a word if it was at its end, or waited", async () => {
    openSmallDictionary(1);
    await open(mode);
    const isOver = () =>
      ["Learning in progress", "All done!"].some((title) => screen.queryByText(title));
    for (let i = 0; i < 3 * 3 && !isOver(); i++) await press(/^(Pass|Good)/);
    expect(isOver()).toBe(true);
    await openFullDictionary();
    expect(isOver()).toBe(false);
    const top = {
      srs: "0 / 3 due · 0 / 1 new",
      simple_srs: "0 / 1 new",
      add_order: "3 / 4 studied",
    };
    expect(text()).toContain(top[mode]);
    await expectSummaries();
  });

  it("begins by itself where the small dictionary had no word to show", async () => {
    openSmallDictionary(1, 2, 3, 4);
    await open(mode);
    expect(text()).toContain("Nothing to study!");
    await openFullDictionary();
    expect(text()).toContain(mode === "add_order" ? "0 / 4 studied" : "0 / 4 new");
  });
});

it("goes on with a review of the whole kanji course", async () => {
  useFlagsStore.setState({ account: ["rtk"] });
  setCourse(true);
  const lesson = lessonListId(1);
  await db.runAsync(
    `INSERT INTO lists (id, name, flashcard_mode, configured, is_default, created_at, updated_at)
     VALUES (?, 'Lesson 1', 'srs', 1, 1, '', ''), (?, 'Review', 'srs', 1, 0, '', '')`,
    [lesson, RTK_REVIEW_LIST_ID],
  );
  for (const [i, kanji] of ["猫", "犬"].entries()) {
    await db.runAsync(
      `INSERT INTO list_entries (id, list_id, entry_id, kanji_literal, added_at, position, updated_at)
       VALUES (?, ?, 0, ?, '', ?, '')`,
      [kanji, lesson, kanji, i],
    );
    await db.runAsync(
      `INSERT INTO srs_cards (id, entry_id, kanji_literal, list_id, due, stability, difficulty,
         elapsed_days, scheduled_days, reps, lapses, state, last_review, created_at, updated_at)
       VALUES (?, 0, ?, ?, '2026-05-13', 4, 5, 4, 4, 9, 0, 2, '2026-05-09', '', '')`,
      [`c${kanji}`, kanji, lesson],
    );
  }
  openSmallDictionary();
  await openPage(<StudyScreen />, { listId: RTK_REVIEW_LIST_ID });
  await press(/^(Pass|Good)/);
  const before = page();
  expect(before.text).toContain("1 / 2 due");
  await openFullDictionary();
  expect(page()).toEqual(before);
});

describe("other pages with something under way", () => {
  it.each([
    ["the connect game", <ConnectGameScreen key="" />],
    ["the typing game", <TypingGameScreen key="" />],
  ])("%s goes on", async (_, game) => {
    openSmallDictionary();
    await useListsStore.getState().load(db);
    await openPage(game, { listId: "l" });
    await press(/^Start/);
    await settle(600);
    const words = () => text().replace(/\d+/g, "");
    const before = words();
    expect(screen.queryByRole("button", { name: /^Start/ })).toBeNull();
    await openFullDictionary();
    expect(words()).toBe(before);
  });

  it("the word that was tapped in a book stays open", async () => {
    openSmallDictionary();
    await openPage(<BookScreen />, { bookId: "b" });
    await tellFromBook({ type: "selection", text: "猫", selectionX: 10, selectionTop: 100 });
    await settle(600);
    expect(text()).toContain("cat");
    await openFullDictionary();
    await settle(600);
    expect(text()).toContain("cat");
  });
});

it("begins a session of its own if the new word is in a step that ends later", async () => {
  openSmallDictionary(1);
  await db.runAsync(
    `INSERT INTO srs_cards (id, entry_id, list_id, due, stability, difficulty, elapsed_days,
       scheduled_days, reps, lapses, state, learning_steps, last_review, created_at, updated_at)
     VALUES ('c1', 1, 'l', ?, 1, 5, 0, 0, 1, 0, 1, 1, ?, '', '')`,
    [new Date(Date.now() + 3_600_000).toISOString(), new Date().toISOString()],
  );
  await db.runAsync(`UPDATE lists SET learning_steps = '["1d"]'`);
  await open("srs");
  for (let i = 0; i < 3; i++) await press(/^(Pass|Good)/);
  expect(text()).toContain("All done!");
  await openFullDictionary();
  expect(text()).toContain("Learning in progress");
  expect(text()).not.toContain("0 cards");
  expect(await expectSummaries()).toBe(2);
});

it.each(["srs", "simple_srs", "add_order"] as const)(
  "says that a word is lacking until it was read, and then asks it (%s)",
  async (mode) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    openSmallDictionary(1);
    await open(mode);
    for (let i = 0; i < 30 && !screen.queryByText("All done!"); i++)
      await press(screen.queryByText("Review Now") ? /^Review Now/ : /^(Pass|Good)/);
    const end = () => [
      text().includes("All done!"),
      text().includes("1 card could not be shown"),
      text().includes("List finished!"),
    ];
    expect(end()).toEqual([true, true, false]);
    const read = db.getAllAsync;
    db.getAllAsync = async () => {
      throw new Error("disk I/O error");
    };
    await openFullDictionary();
    expect(end()).toEqual([true, true, false]);
    db.getAllAsync = read;
    await openFullDictionary();
    expect(end()).toEqual([false, false, false]);
    expect(text()).toContain(mode === "add_order" ? "3 / 4 studied" : "0 / 1 new");
  },
);

it("asks a word that could not be read once the screen is come back to", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  openSmallDictionary(1);
  await open("srs");
  while (!screen.queryByText("All done!"))
    await press(screen.queryByText("Review Now") ? /^Review Now/ : /^(Pass|Good)/);
  const read = db.getAllAsync;
  db.getAllAsync = async () => {
    throw new Error("disk I/O error");
  };
  await openFullDictionary();
  db.getAllAsync = read;
  await act(async () => setFocused(true));
  await settle();
  expect(text()).toContain("0 / 1 new");
});

it("keeps the cards that it waits for if the queue could not be read", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  openSmallDictionary(1);
  await open("srs");
  for (let i = 0; i < 3; i++) await press(/^(Pass|Good)/);
  expect(text()).toContain("3 cards waiting");
  const read = db.getAllAsync;
  db.getAllAsync = async () => {
    throw new Error("disk I/O error");
  };
  await openFullDictionary();
  db.getAllAsync = read;
  expect(text()).toContain("3 cards waiting");
  await press(/^Review Now/);
  expect(screen.getAllByRole("button", { name: /^(Pass|Good)/ }).length).toBeGreaterThan(0);
});

it("says on the page of a list how many of its words are not shown, and why", async () => {
  openSmallDictionary(1, 2);
  databases().backgroundStatus = [{ key: "full-dict", state: "downloading", progress: 0 }];
  await openPage(<ListDetailScreen />, { id: "l" });
  expect(text()).toContain(
    "2 words of this list are not shown yet. Only the most common words are here so far. The full dictionary is being downloaded.",
  );
  expect(text()).not.toContain("not in the dictionary");
  await openFullDictionary(1);
  expect(text()).toContain("1 word of this list is not in the dictionary, and is not shown.");
  expect(text()).not.toMatch(/yet|so far/);
  await openFullDictionary();
  expect(text()).not.toMatch(/not in the dictionary|not shown/);
});

it("offers the full dictionary there if it waits for Wi-Fi", async () => {
  openSmallDictionary(1);
  const startNow = vi.fn();
  databases().backgroundStatus = [{ key: "full-dict", state: "deferred", progress: 0 }];
  databases().fullDownload = { sizeBytes: 119894016, startNow };
  await openPage(<ListDetailScreen />, { id: "l" });
  await press(/^Download now/);
  expect(startNow).toHaveBeenCalledOnce();
});
