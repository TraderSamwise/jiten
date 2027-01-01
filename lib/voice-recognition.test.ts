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
let starts = 0;
let error = "";
const fake = {
  ExpoSpeechRecognitionModule: {
    start() {
      starts++;
      // As the module does: an end comes after every error, and after a round that went well.
      setTimeout(() => {
        if (error) listeners.get("error")?.({ error, message: "" });
        listeners.get("end")?.({});
      }, 10);
    },
    requestPermissionsAsync: async () => ({ granted: true }),
    abort() {},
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
  renderHook(({ enabled }) => useVoiceRecognition({ enabled, onResult() {} }), {
    initialProps: { enabled: true },
  });
const after = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  alert.mockClear();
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

it("starts again once voice mode is chosen anew", async () => {
  error = "not-allowed";
  const { rerender } = listen();
  await after(1000);
  error = "";
  await requestVoicePermissions();
  rerender({ enabled: false });
  rerender({ enabled: true });
  await after(1000);
  expect(starts).toBeGreaterThan(2);
  expect(alert).toHaveBeenCalledOnce();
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
    expect(starts - before).toBeGreaterThan(5);
    expect(alert).not.toHaveBeenCalled();
  },
);

it("says what may be missing if it goes on, also over several cards", async () => {
  error = "network";
  const { rerender } = listen();
  for (let card = 0; card < 8; card++) {
    await after(6000);
    rerender({ enabled: false });
    await after(20_000);
    rerender({ enabled: true });
  }
  await after(20_000);
  expect(alert).toHaveBeenCalledExactlyOnceWith(
    "Voice mode has stopped",
    expect.stringMatching(/connection to the internet/),
  );
  const before = starts;
  await after(20_000);
  expect(starts).toBe(before);
});

it("does not add up failures with rounds between them that went well", async () => {
  listen();
  for (let i = 0; i < 60; i++) {
    error = i % 3 === 0 ? "busy" : "";
    await after(1000);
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
