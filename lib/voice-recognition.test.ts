// @vitest-environment jsdom

/** Voice mode on a phone whose recognizer fails. The native module is a stand-in. */
import Module from "module";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useVoiceRecognition } from "./voice-recognition";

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
      // As the module does: an end comes after every error.
      setTimeout(() => {
        listeners.get("error")?.({ error, message: "" });
        listeners.get("end")?.({});
      }, 10);
    },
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

it("tries a few times if there is no connection, and then says what may be missing", async () => {
  error = "network";
  listen();
  await after(500);
  expect(alert).not.toHaveBeenCalled();
  await after(20_000);
  expect(alert).toHaveBeenCalledExactlyOnceWith(
    "Voice mode has stopped",
    expect.stringMatching(/connection to the internet/),
  );
  expect(starts).toBe(5);
});

it("goes on for as long as nobody speaks", async () => {
  error = "no-speech";
  listen();
  await after(20_000);
  expect(starts).toBeGreaterThan(20);
  expect(alert).not.toHaveBeenCalled();
});
