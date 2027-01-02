// @vitest-environment jsdom

/** Voice mode on a phone whose recognizer fails. The native module is a stand-in. */
import Module from "module";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { requestVoicePermissions, useVoiceRecognition } from "./voice-recognition";

const alert = vi.hoisted(() => vi.fn());
vi.mock("@/lib/confirm", () => ({ alert }));
vi.mock("@/lib/native-guard", () => ({ isNativeModuleAvailable: () => true }));
const listeners = new Map<string, (event: object) => void>();
const tell = (name: string, event: object = {}) => listeners.get(name)?.(event);
let starts = 0;
let error = "";
let round: ReturnType<typeof setTimeout> | undefined;
/** What it tells comes later, as on both platforms: also after the start that follows an abort. */
const fake = {
  ExpoSpeechRecognitionModule: {
    start() {
      starts++;
      // A start while a round runs ends that one.
      if (round) setTimeout(() => tell("end"), 5);
      clearTimeout(round);
      const isSound = !error;
      setTimeout(() => isSound && tell("start"), 8);
      round = setTimeout(
        () => {
          round = undefined;
          // An end comes after every error, and after what was heard, if only that it was no word.
          if (!isSound) tell("error", { error, message: "" });
          else tell("nomatch");
          tell("end");
        },
        isSound ? 1000 : 10,
      );
    },
    abort() {
      clearTimeout(round);
      round = undefined;
      setTimeout(() => {
        tell("error", { error: "aborted", message: "" });
        tell("end");
      }, 3);
    },
    getStateAsync: async () => (round ? "recognizing" : "inactive"),
    requestPermissionsAsync: async () => ({ granted: true }),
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

const listen = () =>
  renderHook(({ enabled }) => useVoiceRecognition({ isOn: true, enabled, onResult() {} }), {
    initialProps: { enabled: true },
  });
const after = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  alert.mockClear();
  error = "";
  round = undefined;
  starts = 0;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("stops at once if it may not use the microphone, and says so once, not with each card", async () => {
  error = "not-allowed";
  const { rerender } = listen();
  await after(5000);
  rerender({ enabled: false });
  rerender({ enabled: true });
  await after(5000);
  expect(starts).toBe(1);
  expect(alert).toHaveBeenCalledExactlyOnceWith(
    "Voice mode has stopped",
    expect.stringMatching(/may not use the microphone/),
  );
});

it("starts again for the same card once voice mode is chosen anew", async () => {
  error = "not-allowed";
  listen();
  await after(1000);
  error = "";
  await requestVoicePermissions();
  await after(3000);
  expect(starts).toBeGreaterThan(2);
  expect(alert).toHaveBeenCalledOnce();
});

it("starts one round for each card, and lets it go on", async () => {
  const { rerender } = listen();
  for (let card = 0; card < 10; card++) {
    await after(500);
    rerender({ enabled: false });
    rerender({ enabled: true });
  }
  expect(starts).toBe(11);
  await after(10_000);
  // About one in 1.3 seconds: one of a second, and the pause after it.
  expect(starts).toBeLessThan(20);
  expect(starts).toBeGreaterThan(17);
});

it.each(["network", "audio-capture", "service-not-allowed"])(
  "gets over ten seconds of %s, such as a call or a tunnel",
  async (passing) => {
    error = passing;
    listen();
    await after(10_000);
    expect(starts).toBeLessThan(8);
    error = "";
    await after(6000);
    const before = starts;
    await after(3000);
    expect(starts - before).toBeGreaterThan(1);
    expect(alert).not.toHaveBeenCalled();
  },
);

it.each([3, 8, 20, 40])(
  "says what may be missing if it goes on, with %i s a card",
  async (seconds) => {
    error = "network";
    const { rerender } = listen();
    for (let card = 0; card < 15; card++) {
      await after(seconds * 1000);
      rerender({ enabled: false });
      await after(card % 2 ? 0 : 3000);
      rerender({ enabled: true });
    }
    expect(alert).toHaveBeenCalledExactlyOnceWith(
      "Voice mode has stopped",
      expect.stringMatching(/connection to the internet/),
    );
    const before = starts;
    await after(20_000);
    expect(starts).toBe(before);
  },
);

it("does not add up failures with rounds between them that went well", async () => {
  listen();
  for (let i = 0; i < 60; i++) {
    error = i % 3 === 0 ? "busy" : "";
    await after(2500);
  }
  expect(alert).not.toHaveBeenCalled();
});

it("goes on for as long as nobody speaks", async () => {
  error = "no-speech";
  listen();
  await after(20_000);
  expect(starts).toBeGreaterThan(20);
  expect(alert).not.toHaveBeenCalled();
});
