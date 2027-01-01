// @vitest-environment jsdom

/**
 * Voice mode as cards are turned faster than an iPhone starts to listen. The stand-in does what
 * ExpoSpeechRecognizer.swift does: one thing after the other, and a start ends the round before.
 */
import Module from "module";
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useVoiceRecognition } from "./voice-recognition";

vi.mock("@/lib/confirm", () => ({ alert: vi.fn() }));
vi.mock("@/lib/native-guard", () => ({ isNativeModuleAvailable: () => true }));

const listeners = new Map<string, (event: object) => void>();
const tell = (name: string, event: object = {}) => listeners.get(name)?.(event);
const SILENCE_MS = 3000;
const phone = {
  /** How long it takes until it listens. */
  setUpMs: 0,
  isDeaf: false,
  starts: 0,
  /** When each round began that nothing but silence ended. */
  wholeRounds: [] as number[],
  round: undefined as ReturnType<typeof setTimeout> | undefined,
  jobs: Promise.resolve(),
};
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const inTurn = (job: () => void | Promise<void>) => void (phone.jobs = phone.jobs.then(job));
function endRound(isTold: boolean) {
  const wasRunning = phone.round !== undefined;
  clearTimeout(phone.round);
  phone.round = undefined;
  if (wasRunning || isTold) setTimeout(() => tell("end"), 1);
  // A round that was cut off says so later, and then ends the one that runs by now.
  if (wasRunning) setTimeout(() => inTurn(() => phone.round && endRound(false)), 20);
}
const fake = {
  ExpoSpeechRecognitionModule: {
    start() {
      phone.starts++;
      if (phone.isDeaf) return;
      inTurn(async () => {
        endRound(false);
        await wait(phone.setUpMs);
        const began = Date.now();
        tell("start");
        phone.round = setTimeout(() => {
          phone.wholeRounds.push(began);
          tell("error", { error: "no-speech" });
          inTurn(() => endRound(false));
        }, SILENCE_MS);
      });
    },
    abort() {
      setTimeout(() => tell("error", { error: "aborted" }), 1);
      inTurn(() => endRound(true));
    },
  },
  ExpoSpeechRecognitionModuleEmitter: {
    addListener: (name: string, listener: (event: object) => void) => {
      listeners.set(name, listener);
      return { remove: () => void listeners.delete(name) };
    },
  },
};
const loader = Module as unknown as { _load: (id: string, ...rest: unknown[]) => unknown };
const load = loader._load;
loader._load = function (this: unknown, id, ...rest) {
  return id === "@jamsch/expo-speech-recognition" ? fake : load.call(this, id, ...rest);
};

/** As many cards, each in view for so long, and then one that stays. */
async function turnCards(cards: number, eachMs: number) {
  const { rerender } = renderHook(
    ({ enabled }) => useVoiceRecognition({ enabled, onResult() {} }),
    { initialProps: { enabled: true } },
  );
  for (let i = 0; i < cards; i++) {
    await vi.advanceTimersByTimeAsync(eachMs);
    rerender({ enabled: false });
    rerender({ enabled: true });
  }
}

beforeEach(() => {
  vi.useFakeTimers();
  Object.assign(phone, { isDeaf: false, starts: 0, wholeRounds: [], round: undefined });
  phone.jobs = Promise.resolve();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe.each([100, 350, 1000, 2500, 4000])("with a set-up of %i ms", (setUpMs) => {
  it.each([
    [1, 50],
    [2, 50],
    [2, 400],
    [5, 30],
    [3, 1500],
  ])("listens in the end after %i cards of %i ms each", async (cards, eachMs) => {
    phone.setUpMs = setUpMs;
    await turnCards(cards, eachMs);
    const turned = Date.now();
    await vi.advanceTimersByTimeAsync(40_000);
    const first = phone.wholeRounds.find((began) => began >= turned)!;
    // The set-ups that were asked for, and at most one more after a pause.
    expect(first - turned).toBeLessThanOrEqual((cards + 2) * setUpMs + 400);
  });
});

it("tries again if no start is answered, and not before it could have been", async () => {
  phone.isDeaf = true;
  await turnCards(1, 50);
  await vi.advanceTimersByTimeAsync(4900);
  expect(phone.starts).toBe(2);
  phone.isDeaf = false;
  await vi.advanceTimersByTimeAsync(20_000);
  expect(phone.wholeRounds.length).toBeGreaterThan(1);
});

it("lets the microphone go as the cards are left", async () => {
  phone.setUpMs = 350;
  await turnCards(1, 1000);
  cleanup();
  await vi.advanceTimersByTimeAsync(1000);
  expect(phone.round).toBeUndefined();
  const { starts } = phone;
  await vi.advanceTimersByTimeAsync(20_000);
  expect(phone.starts).toBe(starts);
});
