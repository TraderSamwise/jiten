// @vitest-environment jsdom

/** What the top of a session counts, and how far its bar is, on the real study page. */
import React from "react";
import { fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { closePage, openDatabases, openPage, settle, type UserDb } from "./real-pages";

vi.mock("@/lib/env", () => ({ env: { API_BASE_URL: "http://localhost" } }));
vi.mock("@/components/BuiltInLists", () => ({ withBuiltInLists: (Page: unknown) => Page }));

vi.mock("@/lib/session-progress", async (original) => {
  const actual = await original<typeof import("@/lib/session-progress")>();
  return { ...actual, sumUpSession: vi.fn(actual.sumUpSession) };
});

import { sumUpSession } from "@/lib/session-progress";
import StudyScreen from "@/app/(tabs)/lists/study";
import { useListsStore } from "@/stores/lists";
import { dateToSrsEpochDays } from "@/stores/simple-srs";

type Mode = "srs" | "simple_srs";
let db: UserDb;

beforeEach(async () => {
  vi.stubEnv("TZ", "Europe/Berlin");
  vi.useFakeTimers({ now: new Date("2026-05-14T09:00:00"), toFake: ["Date"] });
  db = await openDatabases();
  vi.spyOn(window, "confirm").mockReturnValue(true); // to take back a later answer
});
afterEach(() => {
  closePage();
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

/** A session of a list with four words, of which the first ones are due. */
async function open(mode: Mode, due: number, perSession = 4) {
  await db.runAsync(
    "UPDATE lists SET flashcard_mode = ?, configured = 1, new_per_session = ? WHERE id = 'l'",
    [mode, perSession],
  );
  for (let id = 1; id <= due; id++)
    await db.runAsync(
      `INSERT INTO srs_cards (id, entry_id, list_id, due, stability, difficulty, elapsed_days,
         scheduled_days, reps, lapses, state, last_review, simple_stage, simple_n, simple_interval,
         created_at, updated_at)
       VALUES (?, ?, 'l', '2026-05-13T10:00:00.000Z', 4, 5, 4, 4, 9, 0, 2,
         '2026-05-09T10:00:00.000Z', 1, ?, 4, '', '')`,
      [`c${id}`, id, dateToSrsEpochDays(new Date("2026-05-13T12:00:00"))],
    );
  await useListsStore.getState().load(db);
  await openPage(<StudyScreen />, { listId: "l" });
}
async function press(name: RegExp) {
  vi.setSystemTime(Date.now() + 1000); // a tap right after the last one is dropped
  fireEvent.click(screen.getAllByRole("button", { name })[0]);
  await settle();
}
const PASS = /^(Pass|Good)/;
const FAIL = /^(Fail|Again)/;
/** The colour itself is in the classes, which no page here draws. */
const isGreen = () => vi.mocked(sumUpSession).mock.results.at(-1)!.value.isDueDone;
const count = () => screen.getByRole("img", { name: /done$/ });
/** The text, and how much of the bar is filled, in percent. */
const top = () => {
  const bar = [...document.querySelectorAll<HTMLElement>("div")].find((each) =>
    each.style.width.endsWith("%"),
  )!;
  return [
    count().textContent!.replaceAll("\u00a0", " "),
    Math.round(parseFloat(bar.style.width)),
  ] as const;
};

describe("the top of a first session", () => {
  it("counts the new words, and its bar moves with each step to them (simple)", async () => {
    await open("simple_srs", 0, 2);
    expect(top()).toEqual(["0 / 2 new", 0]);
    const seen = [];
    for (let i = 0; i < 5; i++) {
      await press(PASS);
      seen.push(top());
    }
    expect(seen).toEqual([
      ["0 / 2 new", 17],
      ["0 / 2 new", 33],
      ["0 / 2 new", 50],
      ["0 / 2 new", 67],
      ["1 / 2 new", 83],
    ]);
    await press(PASS);
    expect(screen.queryByText("All done!")).not.toBeNull();
  });

  it("does the same by the learning steps (FSRS)", async () => {
    await open("srs", 0, 2);
    await press(PASS);
    expect(top()).toEqual(["0 / 2 new", 25]);
    await press(PASS);
    await press(/^Review Now/);
    expect(top()).toEqual(["0 / 2 new", 50]);
    await press(PASS);
    expect(top()).toEqual(["1 / 2 new", 75]);
  });

  it("takes back the steps of a new word that is failed", async () => {
    await open("simple_srs", 0, 1);
    await press(PASS);
    await press(PASS);
    expect(top()).toEqual(["0 / 1 new", 67]);
    await press(FAIL);
    expect(top()).toEqual(["0 / 1 new", 0]);
  });
});

describe("the top after the end of a session", () => {
  it("begins anew with the words that are studied beyond today's (FSRS)", async () => {
    await open("srs", 1, 1);
    await press(PASS);
    await press(PASS);
    await press(/^Review Now/);
    expect(top()).toEqual(["1 / 1 due · 0 / 1 new", 67]);
    await press(PASS);
    await press(/^Study 1 more new card/);
    expect(top()).toEqual(["0 / 1 new", 0]);
  });

  it("begins anew with what Continue Studying finds (simple)", async () => {
    await open("simple_srs", 1, 1);
    await press(PASS);
    for (let i = 0; i < 3; i++) await press(PASS);
    // As on the next morning, or after a sync: the session has used up its new words.
    await db.runAsync("UPDATE srs_cards SET simple_n = 1, simple_interval = 1 WHERE id = 'c1'");
    document.dispatchEvent(new Event("visibilitychange")); // comes back to the app
    await settle();
    await press(/^Continue Studying/);
    expect(top()).toEqual(["0 / 1 due", 0]);
  });
});

it("waits with the bar at a wrong answer to a new word in FSRS, also with three steps", async () => {
  await db.runAsync(`UPDATE lists SET learning_steps = '["1m","5m","10m"]'`);
  await open("srs", 0, 2);
  await press(FAIL);
  expect(top()).toEqual(["0 / 2 new", 0]);
  await press(PASS);
  await press(/^Review Now/);
  expect(top()).toEqual(["0 / 2 new", 25]); // FSRS passes over one of the three
  await press(PASS);
  expect(top()).toEqual(["0 / 2 new", 50]);
});

describe.each(["srs", "simple_srs"] as const)("the top of a later session (%s)", (mode) => {
  it("counts what is due and what is new", async () => {
    await open(mode, 2);
    const [dueSteps, newSteps] = [2, mode === "srs" ? 4 : 6];
    const percent = (done: number) => Math.round((done / (dueSteps + newSteps)) * 100);
    expect(top()).toEqual(["0 / 2 due · 0 / 2 new", 0]);
    await press(FAIL); // it comes back, and the bar stays
    expect(top()).toEqual(["0 / 2 due · 0 / 2 new", 0]);
    await press(PASS);
    expect(top()).toEqual(["1 / 2 due · 0 / 2 new", percent(1)]);
    await press(PASS); // the first new one
    expect(top()).toEqual(["1 / 2 due · 0 / 2 new", percent(2)]);
  });

  it("has only the cards that are due if no word is new, and is told in words", async () => {
    await open(mode, 4);
    await press(PASS);
    expect(top()).toEqual(["1 / 4 due", 25]);
    expect(count().getAttribute("aria-label")).toBe("1 of 4 due cards done");
  });

  it("is green once the due cards are done, and goes back past one of them", async () => {
    await open(mode, 2);
    await press(PASS);
    expect(isGreen()).toBe(false);
    await press(PASS);
    expect([top()[0], isGreen()]).toEqual(["2 / 2 due · 0 / 2 new", true]);
    await press(/^Previous card/);
    await press(/^Previous card/);
    await press(PASS); // the first again, which takes the second back
    expect([top()[0], isGreen()]).toEqual(["1 / 2 due · 0 / 2 new", false]);
  });

  it("is told with both, and goes back with an answer that is taken back", async () => {
    await open(mode, 1);
    await press(PASS);
    expect(count().getAttribute("aria-label")).toBe("1 of 1 due card done, 0 of 3 new cards done");
    const before = top();
    await press(PASS);
    await press(/^Previous card/);
    await press(FAIL);
    expect(top()).toEqual(before);
  });
});

it.each(["srs", "simple_srs", "add_order"] as const)(
  "the bar on the Lists page has an answer that was still being saved as the session was left (%s)",
  async (mode) => {
    await db.runAsync(
      `UPDATE lists SET flashcard_mode = ?, configured = 1, learning_steps = '["1d"]'`,
      [mode],
    );
    await useListsStore.getState().load(db);
    const progress = () => useListsStore.getState().lists[0].studyProgress;
    await openPage(<StudyScreen />, { listId: "l" });
    const write = db.runAsync;
    let save = () => {};
    const saved = new Promise<void>((resolve) => (save = resolve));
    db.runAsync = async (sql, params) => {
      await saved;
      return write(sql, params);
    };
    await press(PASS);
    closePage();
    const reading = useListsStore.getState().loadProgress(db); // as the Lists page comes into view
    save();
    await reading;
    await settle();
    db.runAsync = write;
    expect(progress()).toMatchObject(
      mode === "simple_srs" ? { learning: 1 } : { learned: 1, learning: 0 },
    );
  },
);
