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

describe("a learning card that comes back on its timer", () => {
  it("waits behind the card in view", async () => {
    const bench = await openBench({ mode: "srs", words: 6 });
    await openStudy();
    await press(/^Fail/); // word 1, back in a minute
    await press(/^Pass/);
    await press(/^Pass/);
    expect(shown()).toBe(4);
    await wait(MINUTE);
    expect(shown()).toBe(4);
    await press(/^Pass/);
    expect(shown()).toBe(1);
    await press(/^Pass/);
    expect(await logs(bench)).toEqual(["card1:1", "card2:3", "card3:3", "card4:3", "card1:3"]);
  });

  it("is what Review Now shows", async () => {
    const bench = await openBench({ mode: "srs", words: 3 });
    await openStudy();
    for (let i = 0; i < 3; i++) await press(/^Pass/);
    await press("Review Now");
    expect(shown()).toBe(1);
    await press(/^Pass/);
    expect(await logs(bench)).toEqual(["card1:3", "card2:3", "card3:3", "card1:3"]);
    expect((await bench.card(1)).state).toBe(2);
  });

  it("ends the wait if its word was removed meanwhile", async () => {
    const bench = await openBench({ mode: "srs", words: 1 });
    await openStudy();
    await press(/^Fail/);
    await bench.db.runAsync("UPDATE srs_cards SET deleted_at = updated_at");
    await wait(MINUTE);
    expect(has("Learning in progress")).toBe(false);
  });
});

describe("going back", () => {
  it("and turning a rated card over does not rate it again", async () => {
    const bench = await openBench({ mode: "srs", words: 3 });
    await openStudy();
    await press(/^Pass/);
    await back(1);
    await flip();
    await press(/^Fail/);
    expect(await logs(bench)).toEqual(["card1:1"]);
    expect(shown()).toBe(2);
  });

  it("takes the timers of the undone answers away", async () => {
    const bench = await openBench({ mode: "srs", words: 4 });
    await openStudy();
    await press(/^Pass/);
    await press(/^Pass/);
    await press(/^Pass/);
    await back(3);
    await press(/^Fail/); // word 1 again; 2 and 3 are unanswered once more
    await wait(11 * MINUTE);
    const asked: (number | null)[] = [];
    for (let i = 0; i < 4; i++) {
      asked.push(shown());
      await press(/^Pass/);
    }
    expect(asked).toEqual([2, 1, 3, 4]);
    expect(await logs(bench)).toEqual(["card1:1", "card2:3", "card1:3", "card3:3", "card4:3"]);
  });

  it("voids a second showing that the undone answer led to", async () => {
    const bench = await openBench({ mode: "srs", words: 2 });
    await openStudy();
    await press(/^Fail/);
    await wait(MINUTE); // word 1 is back, behind word 2
    await back(1);
    await press("ChevronRight");
    await back(1);
    await press(/^Pass/);
    await press(/^Pass/);
    expect(has("Learning in progress")).toBe(true);
    expect(await logs(bench)).toEqual(["card1:3", "card2:3"]);
  });

  it.each(["srs", "simple_srs", "add_order"] as const)(
    "leaves one answer per word in the statistics (%s)",
    async (mode) => {
      const bench = await openBench({ mode, words: 4 });
      await openStudy();
      await press(/^Fail/);
      await press(/^Pass/);
      await back(2);
      await press(/^Pass/);
      await press(/^Pass/);
      expect(await events(bench)).toEqual(["1:1", "2:1"]);
    },
  );
});

describe("the session's summary", () => {
  it("counts the wrong answers", async () => {
    const bench = await openBench({ mode: "simple_srs", words: 1 });
    await openStudy();
    await press(/^Fail/);
    for (let i = 0; i < 3; i++) await press(/^Pass/);
    expect(has("All done!")).toBe(true);
    expect(await sessions(bench)).toMatchObject([{ total_items: 4, correct_count: 3 }]);
  });

  it("does not count an answer taken back", async () => {
    const bench = await openBench({ mode: "simple_srs", words: 1 });
    await openStudy();
    await press(/^Pass/);
    await back(1);
    for (let i = 0; i < 3; i++) await press(/^Pass/);
    expect(await sessions(bench)).toMatchObject([{ total_items: 3, correct_count: 3 }]);
  });

  it("covers all of a long sequential session", async () => {
    const bench = await openBench({ mode: "add_order", words: 12 });
    await openStudy();
    for (let i = 0; i < 12; i++) {
      await wait(1000);
      await press(/^Pass/);
    }
    // Past the end it starts over, so the summary is that of the answers so far.
    expect(await events(bench)).toHaveLength(12);
    const ids = await bench.db.getAllAsync("SELECT DISTINCT session_id FROM practice_events");
    expect(ids).toHaveLength(1);
  });
});

describe("time spent", () => {
  it("runs from a card's own turn, not from an earlier card's", async () => {
    const bench = await openBench({ mode: "simple_srs", words: 3 });
    await openStudy();
    await flip();
    await wait(2000);
    await press(/^Pass/);
    await wait(5000);
    await press(/^Pass/); // rated without turning it over
    const rows = await bench.db.getAllAsync("SELECT response_ms FROM practice_events");
    expect(rows).toEqual([{ response_ms: 2000 }, { response_ms: null }]);
  });
});

describe("a sequential list longer than a batch", () => {
  it("shows every word once and remembers where it was", async () => {
    const bench = await openBench({ mode: "add_order", words: 30 });
    await openStudy();
    const asked: (number | null)[] = [];
    for (let i = 0; i < 15; i++) {
      asked.push(shown());
      await press(/^Pass/);
    }
    expect(asked).toEqual(Array.from({ length: 15 }, (_, i) => i + 1));
    expect(await position(bench)).toBe(15);
    await leaveStudy();
    await openStudy();
    expect(shown()).toBe(16);
  });
});

describe("a study setting changed during the session", () => {
  it("starts storing answers when a sequential list becomes an SRS one", async () => {
    const bench = await openBench({ mode: "add_order", words: 3 });
    await openStudy();
    await changeSettings("Simple SRS");
    await press(/^Pass/);
    expect(await bench.card(1)).toMatchObject({ reps: 1, simpleRun: 1 });
  });

  it("asks what the new mode has due", async () => {
    const bench = await openBench({ mode: "simple_srs", words: 3 });
    // Known in FSRS and not due there; never seen in simple SRS.
    await bench.db.runAsync(
      "UPDATE srs_cards SET state = 2, stability = 90, difficulty = 5, due = ? WHERE entry_id < 3",
      ["2026-06-01T00:00:00.000Z"],
    );
    await openStudy();
    await changeSettings("FSRS");
    expect(shown()).toBe(3);
    expect(storedList().flashcardMode).toBe("srs");
  });

  it("keeps the cards still being learned in the session", async () => {
    await openBench({ mode: "simple_srs", words: 3 });
    await openStudy();
    await press(/^Pass/);
    await press(/^Pass/);
    await press("Settings");
    await press("Options");
    const { screen, fireEvent } = await import("@testing-library/react");
    fireEvent.change(screen.getByPlaceholderText("10"), { target: { value: "5" } });
    await press("Save");
    const asked = new Set<number | null>();
    for (let i = 0; i < 20 && shown() != null; i++) {
      asked.add(shown());
      await press(/^Pass/);
    }
    expect([...asked].sort()).toEqual([1, 2, 3]);
  });
});

describe("clearing the statistics during the session", () => {
  it("offers the simple SRS cards again", async () => {
    await openBench({ mode: "simple_srs", words: 1 });
    await openStudy();
    await press(/^Pass/);
    await clearStatistics();
    expect(shown()).toBe(1);
  });

  it("starts an FSRS card from the first step, and only once", async () => {
    const bench = await openBench({ mode: "srs", words: 2 });
    await openStudy();
    await press(/^Pass/);
    await clearStatistics();
    expect(await bench.card(1)).toMatchObject({ state: 0, reps: 0, learningSteps: 0 });
    await wait(11 * MINUTE);
    const asked: (number | null)[] = [];
    while (shown() != null) {
      asked.push(shown());
      await press(/^Pass/);
    }
    expect(asked).toEqual([1, 2]);
  });
});

describe("a screen left open into the next day", () => {
  it("offers the cards that have come due", async () => {
    const bench = await openBench({ mode: "simple_srs", words: 1 });
    await openStudy();
    for (let i = 0; i < 3; i++) await press(/^Pass/);
    expect(has("All done!")).toBe(true);
    await wait(24 * 60 * MINUTE);
    await press("Continue Studying");
    expect(shown()).toBe(1);
    expect(await bench.db.getAllAsync("SELECT id FROM lists WHERE id = ?", [LIST])).toHaveLength(1);
  });
});

describe("a lookalike added to the review", () => {
  it.each([
    [2, ["card1:1", "card2:1", "card2:3", "card3:3"]], // the card in view
    [3, ["card1:1", "card3:1", "card2:3", "card3:3"]],
  ])("is rated from the failure that added it (word %i)", async (other, expected) => {
    const bench = await openBench({ mode: "srs", words: 3 });
    spellLikeWord1(other);
    await bench.db.runAsync("UPDATE srs_cards SET reps = 5, lapses = 4 WHERE id = 'card1'");
    await openStudy();
    await press(/^Fail/);
    await press("Add to review");
    await press(/^Pass/);
    await press(/^Pass/);
    expect(has("Learning in progress")).toBe(true);
    expect(await logs(bench)).toEqual(expected);
    expect((await bench.card(other)).reps).toBe(2);
  });
});

describe("words of the list that have no card", () => {
  it.each(["srs", "simple_srs"] as const)("are given one (%s)", async (mode) => {
    const bench = await openBench({ mode, words: 3 });
    // As when making them was cut off after the first.
    await bench.db.runAsync("DELETE FROM srs_cards WHERE id != 'card1'");
    await openStudy();
    const asked: (number | null)[] = [];
    for (let i = 0; i < 3; i++) {
      asked.push(shown());
      await press(/^Pass/);
    }
    expect(asked).toEqual([1, 2, 3]);
    await leaveStudy();
    await openStudy();
    expect(await bench.cards()).toHaveLength(3);
  });

  it("are left alone in a lesson of the kanji course, which makes its own", async () => {
    const listId = "default-rtk-lesson-1";
    const bench = await openBench({ mode: "simple_srs", words: 3, listId });
    await bench.db.runAsync("DELETE FROM srs_cards WHERE id != 'card1'");
    await openStudy();
    await press(/^Pass/);
    expect(await bench.cards()).toHaveLength(1);
  });
});
