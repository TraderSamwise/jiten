// @vitest-environment jsdom

/** The typing game as it is played, against what it leaves in the statistics. */
import { fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  has,
  leaveStudy,
  onMarkDirty,
  openBench,
  openScreen,
  press,
  reading,
  settle,
  useStudyClock,
  wait,
  type StudyBench,
} from "./study-screen";
import TypingGameScreen from "@/app/(tabs)/lists/typing-game";

beforeEach(() => useStudyClock("2026-03-10T10:00:00Z"));
afterEach(async () => {
  await press("X"); // or the next test would find this game under way
  await leaveStudy();
  vi.useRealTimers();
});

const input = () => screen.getByPlaceholderText("Type romaji...");
/** The words on this page, in the order they are asked. */
const page = () => [...document.body.textContent!.matchAll(/word(\d+)/g)].map((m) => Number(m[1]));

async function type(text: string) {
  fireEvent.change(input(), { target: { value: text } });
  await settle(5);
}

const events = async ({ db }: StudyBench) =>
  (
    await db.getAllAsync<{ entry_id: number; correct: number }>(
      "SELECT entry_id, correct FROM practice_events ORDER BY rowid",
    )
  ).map((row) => `${row.entry_id}:${row.correct}`);

const summary = ({ db }: StudyBench) =>
  db.getAllAsync("SELECT total_items, correct_count FROM practice_sessions");

async function start(words: number) {
  const bench = await openBench({ mode: "srs", words });
  await openScreen(TypingGameScreen);
  await press("Start");
  return bench;
}

describe("the pause after the last word of a page", () => {
  const WORDS = 50; // more than two pages of 21

  it("takes no more answers to that word, and skips no page", async () => {
    const bench = await start(WORDS);
    const asked: number[] = [];
    for (let pages = 0; pages < 5 && !has("Done!"); pages++) {
      for (const id of page()) {
        asked.push(id);
        await type(reading(id));
      }
      if (has("Done!")) break;
      // Typing on, before the next page is up.
      fireEvent.keyDown(input(), { key: "Backspace" });
      await type("まままま");
      await type("ままままま");
      await wait(1500);
    }
    expect(new Set(asked).size).toBe(WORDS);
    expect(await events(bench)).toEqual(asked.map((id) => `${id}:1`));
    expect(await summary(bench)).toEqual([{ total_items: WORDS, correct_count: WORDS }]);
  });
});

describe("going back to a word", () => {
  it("replaces its answer in the statistics", async () => {
    const bench = await start(2);
    const [first, second] = page();
    await type("まままま");
    fireEvent.keyDown(input(), { key: "Backspace" });
    await settle();
    await type(reading(first));
    await type(reading(second));
    expect(has("Done!")).toBe(true);
    expect(await events(bench)).toEqual([`${first}:1`, `${second}:1`]);
    expect(await summary(bench)).toMatchObject([{ total_items: 2 }]);
  });
});

it("takes back what a word was mixed up with, along with its answer", async () => {
  const bench = await start(3);
  const [first, other] = page();
  const confusions = () =>
    bench.db.getAllAsync(
      `SELECT entry_id_a FROM confusion_pairs WHERE deleted_at IS NULL
       UNION ALL SELECT entry_id_a FROM confusion_events`,
    );
  await type(reading(other));
  await settle();
  expect(await confusions()).toHaveLength(2);
  fireEvent.keyDown(input(), { key: "Backspace" });
  await settle();
  expect(await confusions()).toEqual([]);
  await type(reading(first));
  expect(await confusions()).toEqual([]);
});

describe("tells the sync", () => {
  /** What there was to send, each time the game told it. */
  const watch = ({ db }: StudyBench) => {
    const seen: Promise<{ sessions: number; pairs: number }>[] = [];
    onMarkDirty(() => {
      const query = `SELECT (SELECT COUNT(*) FROM practice_sessions) AS sessions,
        (SELECT COUNT(*) FROM confusion_pairs WHERE deleted_at IS NULL) AS pairs`;
      seen.push(db.getFirstAsync(query) as Promise<{ sessions: number; pairs: number }>);
    });
    return () => Promise.all(seen);
  };

  it("once the result of the game is stored", async () => {
    const bench = await start(2);
    const told = watch(bench);
    for (const id of page()) await type(reading(id));
    await settle();
    expect((await told()).at(-1)).toEqual({ sessions: 1, pairs: 0 });
  });

  it("once a word is mixed up, and once that is taken back", async () => {
    const bench = await start(4);
    const told = watch(bench);
    const [first, second, other] = page();
    await type(reading(first));
    await type(reading(other));
    await settle();
    expect((await told()).at(-1)).toEqual({ sessions: 0, pairs: 1 });
    fireEvent.keyDown(input(), { key: "Backspace" });
    await settle();
    expect((await told()).at(-1)).toEqual({ sessions: 0, pairs: 0 });
    // Nothing to send but the answer itself, which stays on the device.
    const before = (await told()).length;
    await type(reading(second));
    expect(await told()).toHaveLength(before);
  });

  it("of what is taken back, though the note of it on this device stays", async () => {
    const bench = await start(3);
    const told = watch(bench);
    await type(reading(page()[1]));
    await settle();
    bench.refuse((sql) => /delete from "confusion_events"/i.test(sql));
    fireEvent.keyDown(input(), { key: "Backspace" });
    await settle();
    expect((await told()).at(-1)).toEqual({ sessions: 0, pairs: 0 });
  });
});

describe("the time of the first word", () => {
  it("does not include choosing what to play", async () => {
    const bench = await openBench({ mode: "srs", words: 1 });
    await openScreen(TypingGameScreen);
    await wait(120_000);
    await press("Start");
    await wait(3000);
    await type(reading(1));
    expect(await bench.db.getAllAsync("SELECT response_ms FROM practice_events")).toEqual([
      { response_ms: 3000 },
    ]);
  });
});
