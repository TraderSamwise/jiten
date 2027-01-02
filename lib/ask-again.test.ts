import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { askAgainIfRefused, isRefusal, RefusedError } from "./ask-again";

/** When it asks, in seconds from the first time, and what comes of it. */
async function run(answers: (Error | "the file")[]) {
  const start = Date.now();
  const asked: number[] = [];
  const outcome = askAgainIfRefused(async () => {
    asked.push((Date.now() - start) / 1000);
    const answer = answers[asked.length - 1];
    if (answer instanceof Error) throw answer;
    return answer;
  }).catch((err) => err);
  await vi.runAllTimersAsync();
  return { asked, outcome: await outcome };
}

describe("asking a server again that refuses", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("asks twice more, after a few seconds each", async () => {
    const refused = new RefusedError();
    expect(await run([refused, "the file"])).toEqual({ asked: [0, 3], outcome: "the file" });
    expect(await run([refused, refused, "the file"])).toEqual({
      asked: [0, 3, 11],
      outcome: "the file",
    });
    expect(await run([refused, refused, refused, "the file"])).toEqual({
      asked: [0, 3, 11],
      outcome: refused,
    });
  });

  it.each([
    ["20", 20],
    ["60", 60],
    ["61", 3],
    ["300", 3],
    ["0", 3],
    ["Thu, 31 Dec 2026 20:00:00 GMT", 3],
    [null, 3],
  ])("told to come back after %s, waits %i seconds", async (retryAfter, seconds) => {
    const { asked } = await run([new RefusedError(retryAfter), "the file"]);
    expect(asked).toEqual([0, seconds]);
  });

  it("tells any other failure at once", async () => {
    const failure = new Error("Network request failed");
    expect(await run([failure, "the file"])).toEqual({ asked: [0], outcome: failure });
  });

  it("knows a refusal by its status", () => {
    expect([403, 429, 500, 502, 503].every(isRefusal)).toBe(true);
    expect([200, 206, 304, 400, 404].some(isRefusal)).toBe(false);
  });
});
