// @vitest-environment jsdom

/** A card answered aloud, on the real study screen. */
import { act } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  flip,
  has,
  leaveStudy,
  lookUpSound,
  openBench,
  openStudy,
  reading,
  say,
  spellWords,
  useStudyClock,
  voice,
  wait,
} from "./study-screen";

beforeEach(() => useStudyClock("2026-03-10T10:00:00Z"));
afterEach(async () => {
  await leaveStudy();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function openAloud() {
  const bench = await openBench({ mode: "srs", words: 1, list: { voice_mode: 1 } });
  spellWords({ 1: "橋" });
  await openStudy();
  const reps = async () =>
    (await bench.db.getFirstAsync<{ reps: number }>("SELECT reps FROM srs_cards"))!.reps;
  return { reps };
}

it("voice mode keeps the audio session also while the answer is shown", async () => {
  await openAloud();
  expect(voice()).toEqual({ isListening: true, hasSession: true });
  await flip();
  expect(voice()).toEqual({ isListening: false, hasSession: true });
  await leaveStudy();
  await openBench({ mode: "srs", words: 1 });
  await openStudy();
  expect(voice()).toEqual({ isListening: false, hasSession: false });
});

describe("a word said aloud", () => {
  it.each(["橋", "橋。", reading(1), "ナイ"])("is passed when %s was heard", async (heard) => {
    const { reps } = await openAloud();
    await say(heard);
    expect(has("Correct!")).toBe(true);
    await wait(2100);
    expect(await reps()).toBe(1);
  });

  it("is asked again when another word was heard", async () => {
    const { reps } = await openAloud();
    await say("犬");
    expect(has("Heard: 犬")).toBe(true);
    await wait(2100);
    expect(has("Heard: 犬")).toBe(false);
    expect(await reps()).toBe(0);

    await say("橋");
    await wait(2100);
    expect(await reps()).toBe(1);
  });

  it("is passed when a word that sounds the same was heard, as it may have been meant", async () => {
    const { reps } = await openAloud();
    const asked: string[] = [];
    lookUpSound(async (heard) => asked.push(heard) > 0);
    await say("箸");
    expect(has("Correct!")).toBe(true);
    await wait(2100);
    expect(await reps()).toBe(1);
    expect(asked).toEqual(["箸"]);
  });

  it("is not looked up if its own spelling was heard, and is asked again if that fails", async () => {
    const warnings = vi.spyOn(console, "warn").mockImplementation(() => {});
    lookUpSound(async () => {
      throw new Error("disk I/O error");
    });
    await openAloud();
    await say("箸");
    expect(has("Heard: 箸")).toBe(true);
    expect(warnings).toHaveBeenCalledOnce();
    await wait(2100);
    await say("橋");
    expect(has("Correct!")).toBe(true);
    expect(warnings).toHaveBeenCalledOnce();
  });

  it("goes by what was heard last if the one before is still looked up", async () => {
    const { reps } = await openAloud();
    let find = (_isFound: boolean) => {};
    lookUpSound((heard) =>
      heard === "箸" ? new Promise((resolve) => (find = resolve)) : Promise.resolve(false),
    );
    await say("箸");
    await say("犬");
    expect(has("Heard: 犬")).toBe(true);
    await act(async () => find(true));
    await wait(2100);
    expect(await reps()).toBe(0);
  });

  it("has no say any more once the page is left", async () => {
    const { reps } = await openAloud();
    let find = (_isFound: boolean) => {};
    lookUpSound(() => new Promise((resolve) => (find = resolve)));
    await say("箸");
    await leaveStudy();
    await act(async () => find(true));
    await wait(2100);
    expect(await reps()).toBe(0);
  });

  it("has no say any more once the learner has turned the card", async () => {
    const { reps } = await openAloud();
    let find = (_isFound: boolean) => {};
    lookUpSound(() => new Promise((resolve) => (find = resolve)));
    await say("箸");
    await flip();
    find(true);
    await wait(2100);
    expect(has("Correct!")).toBe(false);
    expect(await reps()).toBe(0);
  });
});
