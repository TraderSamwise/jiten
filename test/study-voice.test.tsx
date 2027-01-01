// @vitest-environment jsdom

/** A card answered aloud, on the real study screen. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  has,
  leaveStudy,
  openBench,
  openStudy,
  reading,
  say,
  spellWords,
  useStudyClock,
  wait,
} from "./study-screen";

beforeEach(() => useStudyClock("2026-03-10T10:00:00Z"));
afterEach(async () => {
  await leaveStudy();
  vi.useRealTimers();
});

async function openAloud() {
  const bench = await openBench({ mode: "srs", words: 1, list: { voice_mode: 1 } });
  spellWords({ 1: "橋" });
  await openStudy();
  const reps = async () =>
    (await bench.db.getFirstAsync<{ reps: number }>("SELECT reps FROM srs_cards"))!.reps;
  return { reps };
}

describe("a word said aloud", () => {
  it.each(["橋", "橋。", reading(1), "ナイ"])("is passed when %s was heard", async (heard) => {
    const { reps } = await openAloud();
    await say(heard);
    expect(has("Correct!")).toBe(true);
    await wait(2100);
    expect(await reps()).toBe(1);
  });

  it("is asked again when another word was heard that sounds the same", async () => {
    const { reps } = await openAloud();
    await say("箸");
    expect(has("Heard: 箸")).toBe(true);
    await wait(2100);
    expect(has("Heard: 箸")).toBe(false);
    expect(await reps()).toBe(0);

    await say("橋");
    await wait(2100);
    expect(await reps()).toBe(1);
  });
});
