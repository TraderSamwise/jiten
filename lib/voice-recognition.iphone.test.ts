// @vitest-environment jsdom

/**
 * Voice mode as cards are turned faster than an iPhone starts to listen. The stand-in does what
 * ExpoSpeechRecognizer.swift does, by its code: one thing after the other, and a start ends the
 * round before. How long it takes, and when a cancelled round reports back, no one has measured.
 */
import Module from "module";
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Platform } from "react-native";
import { readySession } from "./sound-session";
import { isMicrophoneFree, useVoiceRecognition } from "./voice-recognition";

vi.mock("@/lib/confirm", () => ({ alert: vi.fn() }));
vi.mock("@/lib/native-guard", () => ({ isNativeModuleAvailable: () => true }));

const listeners = new Map<string, (event: object) => void>();
const tell = (name: string, event: object = {}) => listeners.get(name)?.(event);
const SILENCE_MS = 3000;
const phone = {
  /** How long it takes until it listens. */
  setUpMs: 0,
  isDeaf: false,
  /** Whether the "end" of a round waits for its turn too, behind the start of the next one. */
  isEndLate: true,
  /** After how long a round that was cut off says so, which ends the one that runs by then. */
  reportsAfterMs: null as number | null,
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
  const end = () => tell("end");
  if ((wasRunning || isTold) && phone.isEndLate) inTurn(end);
  else if (wasRunning || isTold) setTimeout(end, 1);
  if (wasRunning && phone.reportsAfterMs !== null)
    setTimeout(() => inTurn(() => endRound(false)), phone.reportsAfterMs);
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
    getStateAsync: () =>
      new Promise((resolve) =>
        inTurn(() => resolve(phone.round === undefined ? "inactive" : "recognizing")),
      ),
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
    ({ enabled }) => useVoiceRecognition({ isOn: true, enabled, onResult() {} }),
    { initialProps: { enabled: true } },
  );
  for (let i = 0; i < cards; i++) {
    await vi.advanceTimersByTimeAsync(eachMs);
    rerender({ enabled: false });
    rerender({ enabled: true });
  }
}

function reset(changes: Partial<typeof phone> = {}) {
  clearTimeout(phone.round);
  Object.assign(phone, { setUpMs: 0, isDeaf: false, isEndLate: true, reportsAfterMs: null });
  Object.assign(phone, { starts: 0, wholeRounds: [], round: undefined, jobs: Promise.resolve() });
  Object.assign(phone, changes);
}
beforeEach(() => {
  vi.useFakeTimers();
  reset();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("has the audio session from before it listens until the phone has stopped", async () => {
  const OS = Platform.OS;
  Platform.OS = "ios";
  const isSessionFree = async () => {
    const setMode = vi.fn(async () => {});
    const asked = readySession(true, setMode, isMicrophoneFree);
    await vi.advanceTimersByTimeAsync(0);
    await asked;
    return setMode.mock.calls.length > 0;
  };
  const start = vi.spyOn(fake.ExpoSpeechRecognitionModule, "start");
  const atStart: Promise<boolean>[] = [];
  const listen = start.getMockImplementation() ?? (() => {});
  start.mockImplementation(() => void (atStart.push(isSessionFree()), listen()));

  expect(await isSessionFree()).toBe(true);
  const { rerender, unmount } = renderHook((on) => useVoiceRecognition({ ...on, onResult() {} }), {
    initialProps: { isOn: true, enabled: true },
  });
  expect(await Promise.all(atStart)).toEqual([false]);
  rerender({ isOn: true, enabled: false });
  await vi.advanceTimersByTimeAsync(5000);
  expect(await isMicrophoneFree()).toBe(true);
  expect(await isSessionFree()).toBe(false);
  rerender({ isOn: false, enabled: false });
  phone.round = setTimeout(() => {}, 1e6);
  expect(await isSessionFree()).toBe(false);
  phone.round = undefined;
  expect(await isSessionFree()).toBe(true);
  rerender({ isOn: true, enabled: false });
  expect(await isSessionFree()).toBe(false);
  unmount();
  expect(await isSessionFree()).toBe(true);
  Platform.OS = OS;
  start.mockRestore();
});

const TURNS = [1, 2, 3, 6].flatMap((cards) =>
  [30, 100, 250, 500, 1000, 2000].map((eachMs) => [cards, eachMs] as const),
);
describe.each([true, false])("with the end of a round after the next start: %s", (isEndLate) => {
  describe.each([null, 5, 20, 300, 800, 2000])("and its report after %s ms", (reportsAfterMs) => {
    it.each([50, 150, 350, 700, 1500, 4000])("listens with a set-up of %i ms", async (setUpMs) => {
      for (const [cards, eachMs] of TURNS) {
        reset({ isEndLate, reportsAfterMs, setUpMs });
        await turnCards(cards, eachMs);
        const turned = Date.now();
        await vi.advanceTimersByTimeAsync(75_000);
        const first = phone.wholeRounds.find((began) => began >= turned) ?? Infinity;
        // The set-ups asked for, and one more for each time that a late report ended the round.
        const again = (reportsAfterMs ?? 0) < 300 ? 1 : 5; // times, until the pause is longer
        const pauses = again === 1 ? 300 : 300 + 600 + 1200 + 2400 + 4800;
        const atMost = (cards + 1 + again) * setUpMs + again * (reportsAfterMs ?? 0) + pauses + 100;
        expect(first - turned, `${cards} cards of ${eachMs} ms`).toBeLessThanOrEqual(atMost);
        cleanup();
        await vi.advanceTimersByTimeAsync(30_000);
      }
    });
  });
});

it("tries again if no start is answered", async () => {
  phone.isDeaf = true;
  await turnCards(1, 50);
  await vi.advanceTimersByTimeAsync(1900);
  expect(phone.starts).toBe(2);
  phone.isDeaf = false;
  await vi.advanceTimersByTimeAsync(10_000);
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
