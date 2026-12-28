// @vitest-environment jsdom

/** Taps on the real study screen, against what they leave in the database. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  LIST,
  flip,
  has,
  leaveStudy,
  openBench,
  openStudy,
  press,
  settle,
  shown,
  spellLikeWord1,
  storedList,
  tap,
  useStudyClock,
  wait,
  type StudyBench,
} from "./study-screen";

const MINUTE = 60_000;
const alerts = vi.fn();

beforeEach(() => {
  useStudyClock("2026-03-10T10:00:00Z");
  alerts.mockClear();
  vi.spyOn(window, "alert").mockImplementation(alerts);
  vi.spyOn(window, "confirm").mockReturnValue(true);
});
afterEach(async () => {
  await leaveStudy();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const logs = async ({ db }: StudyBench) =>
  (
    await db.getAllAsync<{ card_id: string; rating: number }>(
      "SELECT card_id, rating FROM review_logs ORDER BY reviewed_at, rowid",
    )
  ).map((row) => `${row.card_id}:${row.rating}`);

/** Every answer the statistics count, as word:correct. */
const events = async ({ db }: StudyBench) =>
  (
    await db.getAllAsync<{ entry_id: number; correct: number }>(
      "SELECT entry_id, correct FROM practice_events ORDER BY rowid",
    )
  ).map((row) => `${row.entry_id}:${row.correct}`);

const sessions = ({ db }: StudyBench) =>
  db.getAllAsync<{ total_items: number; correct_count: number; duration_ms: number }>(
    "SELECT total_items, correct_count, duration_ms FROM practice_sessions ORDER BY rowid",
  );

const position = async ({ db }: StudyBench) =>
  (await db.getFirstAsync<{ study_position: number }>("SELECT study_position FROM lists"))!
    .study_position;

async function back(steps: number) {
  for (let i = 0; i < steps; i++) await press("ChevronLeft");
}

async function changeSettings(...labels: string[]) {
  await press("Settings");
  await press("Options");
  for (const label of labels) await press(label);
  await press("Save");
}

async function clearStatistics() {
  await press("Settings");
  await press("Statistics");
  await press("Clear All");
}

describe("two quick taps on a rating", () => {
  it("store one FSRS answer", async () => {
    const bench = await openBench({ mode: "srs", words: 3 });
    await openStudy();
    tap(/^Pass/);
    tap(/^Pass/);
    await settle();
    expect(await logs(bench)).toEqual(["card1:3"]);
    expect(await events(bench)).toEqual(["1:1"]);
    expect(shown()).toBe(2);
  });

  it("store the first of two different ones", async () => {
    const bench = await openBench({ mode: "simple_srs", words: 3 });
    await openStudy();
    tap(/^Fail/);
    tap(/^Pass/);
    await settle();
    expect(await bench.card(1)).toMatchObject({ reps: 1, lapses: 1, simpleRun: 0 });
    expect(await events(bench)).toEqual(["1:0"]);
  });

  it("do not move a sequential list on by two", async () => {
    const bench = await openBench({ mode: "add_order", words: 3 });
    await openStudy();
    tap(/^Pass/);
    tap(/^Pass/);
    await settle();
    expect(shown()).toBe(2);
    expect(await position(bench)).toBe(1);
  });
});

describe("an answer the database refuses", () => {
  it("is told, and can be given again", async () => {
    const bench = await openBench({ mode: "simple_srs", words: 3 });
    await openStudy();
    bench.refuse((sql) => sql.startsWith("UPDATE srs_cards"));
    await press(/^Pass/);
    expect(alerts).toHaveBeenCalledOnce();
    expect(shown()).toBe(1);
    bench.refuse(null);
    await press(/^Pass/);
    expect(shown()).toBe(2);
    expect(await bench.card(1)).toMatchObject({ reps: 1, simpleRun: 1 });
    expect(await events(bench)).toEqual(["1:1"]);
  });

  it("is not stored twice because the automatic flag failed", async () => {
    const bench = await openBench({ mode: "srs", words: 1 });
    await bench.db.runAsync("UPDATE srs_cards SET state = 2, stability = 5, difficulty = 5");
    await openStudy();
    bench.refuse((sql) => sql.includes("review_marks"));
    await press(/^Hard/);
    await press(/^Hard|^All done/);
    expect(await logs(bench)).toEqual(["card1:2"]);
  });
});
