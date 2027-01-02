/** Sound on a phone, over stand-ins for the player and the file system. */
import Module from "module";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SQLiteDatabase } from "expo-sqlite";

const h = vi.hoisted(() => ({
  sounding: new Set<string>(),
  most: 0,
  files: new Map<string, string>(),
  failPlayer: false,
  canDecode: true,
  /** The audio session, as expo-audio and the speech package set it in turn. */
  session: "soloAmbient",
  microphone: "inactive",
  heardWith: [] as string[],
  failMode: false,
  onMicrophone: async () => {},
  onMode: () => {},
  modeMs: 1,
}));
vi.mock("@/lib/native-guard", () => ({ isNativeModuleAvailable: () => true }));
vi.mock("@/lib/audio-player", async () => await import("./audio-player.native"));

// The modules that are only loaded when they are needed.
const fakes: Record<string, unknown> = {
  "@jamsch/expo-speech-recognition": {
    ExpoSpeechRecognitionModule: {
      getStateAsync: async () => {
        await h.onMicrophone();
        return h.microphone;
      },
    },
  },
  "expo-audio": {
    // As in ios/AudioModule.swift: only without options does it take back the mode.
    setAudioModeAsync: async ({ playsInSilentMode, interruptionMode, ...rest }: any) => {
      await wait(h.modeMs);
      expect([interruptionMode, rest]).toEqual(["mixWithOthers", {}]);
      if (h.failMode) throw new Error("no session");
      const processing = / measured$/.exec(h.session)?.[0] ?? "";
      h.session = playsInSilentMode ? `playback mixed${processing}` : "ambient";
      h.onMode();
    },
    createAudioPlayer: (uri: string) => {
      if (h.failPlayer) throw new Error("no player");
      return {
        play() {
          h.sounding.add(uri);
          h.heardWith.push(h.session);
          h.most = Math.max(h.most, h.sounding.size);
        },
        // This alone lets it play on, on iOS and Android.
        remove() {},
        get currentStatus() {
          return { isLoaded: h.canDecode };
        },
        release: () => void h.sounding.delete(uri),
      };
    },
  },
  "expo-file-system/legacy": {
    cacheDirectory: "file:///cache/",
    EncodingType: { Base64: "base64" },
    writeAsStringAsync: async (path: string, content: string) => {
      await wait(15);
      h.files.set(path, content);
    },
    deleteAsync: async (path: string) => void h.files.delete(path),
  },
};
const loader = Module as unknown as { _load: (id: string, ...rest: unknown[]) => unknown };
const load = loader._load;
loader._load = function (this: unknown, id, ...rest) {
  return fakes[id] ?? load.call(this, id, ...rest);
};

vi.mock("@/db/dict-download", () => ({}));
vi.mock("@/lib/confirm", () => ({}));
import { Platform } from "react-native";
import { playEntryAudio } from "@/lib/audio";
import { recordingsInFile } from "@/lib/recordings";
import { leaveSessionToVoiceMode } from "@/lib/sound-session";

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/** Word 1 takes long to read, word 9 has no sound. */
const db = recordingsInFile({
  getFirstAsync: async (_sql: string, [id]: number[]) => {
    await wait(id === 1 ? 40 : 3);
    return id === 9 ? null : { audio: new Uint8Array([id]), format: "mp3" };
  },
} as unknown as SQLiteDatabase);
const inFile = (id: number) => btoa(String.fromCharCode(id));

beforeEach(async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  h.failPlayer = false;
  h.canDecode = true;
  await playEntryAudio(db, 8);
  h.most = 0;
});

it("plays one word after another, and keeps no file of the one before", async () => {
  expect(await playEntryAudio(db, 2)).toBe(true);
  expect(await playEntryAudio(db, 3)).toBe(true);
  await wait(5);
  expect(h.most).toBe(1);
  expect(h.sounding.size).toBe(1);
  expect([...h.files.values()]).toEqual([inFile(3)]);
});

it("plays only the last of several quick taps, and releases the rest", async () => {
  const taps = [2, 3, 4, 5].map(async (id, i) => {
    await wait(i * 4);
    return playEntryAudio(db, id);
  });
  expect(await Promise.all(taps)).toEqual([false, false, false, true]);
  await wait(5);
  expect(h.most).toBe(1);
  expect(h.sounding.size).toBe(1);
  expect([...h.files.values()]).toEqual([inFile(5)]);
});

it("does not play a word late, over the one asked for after it", async () => {
  const slow = playEntryAudio(db, 1);
  await wait(3);
  expect(await playEntryAudio(db, 2)).toBe(true);
  expect(await slow).toBe(false);
  expect([...h.files.values()]).toEqual([inFile(2)]);
});

it("goes on after a word without sound and one that fails", async () => {
  expect(await playEntryAudio(db, 9)).toBe(false);
  h.failPlayer = true;
  expect(await playEntryAudio(db, 2)).toBe(false);
  await wait(5);
  expect([...h.files.values()]).not.toContain(inFile(2));
  h.failPlayer = false;
  expect(await playEntryAudio(db, 3)).toBe(true);
  await wait(5);
  expect([...h.files.values()]).toEqual([inFile(3)]);
});

it("says so if the player never loads what it is given, unless another word was tapped", async () => {
  vi.useFakeTimers();
  h.canDecode = false;
  const failed = vi.fn();
  const first = playEntryAudio(db, 2, () => failed("first"));
  await vi.advanceTimersByTimeAsync(1000);
  const second = playEntryAudio(db, 3, () => failed("second"));
  await vi.advanceTimersByTimeAsync(4000);
  vi.useRealTimers();
  await Promise.all([first, second]);
  expect(failed.mock.calls).toEqual([["second"]]);
});

describe("with the silent switch of an iPhone on", () => {
  const MICROPHONE = "playAndRecord measured";
  const tap = (id: number) => playEntryAudio(db, id, () => {});
  const byItself = (id: number) => playEntryAudio(db, id);
  /** In what session each of these sounds plays. */
  const heard = async (...sounds: (() => Promise<unknown>)[]) => {
    h.heardWith = [];
    for (const play of sounds) await play();
    return h.heardWith;
  };
  const OS = Platform.OS;
  beforeEach(() => {
    Platform.OS = "ios";
    h.session = "soloAmbient";
    h.microphone = "inactive";
    h.failMode = false;
  });
  afterEach(() => {
    Platform.OS = OS;
    h.onMicrophone = async () => {};
    h.onMode = () => {};
    h.modeMs = 1;
  });

  it("a sound that was tapped is heard, one by itself is not, and music goes on beside both", async () => {
    const sounds = [() => byItself(2), () => tap(3), () => byItself(4), () => tap(5)];
    const [quiet, loud] = ["ambient", "playback mixed"];
    expect(await heard(...sounds)).toEqual([quiet, loud, quiet, loud]);
  });

  it("the session is the microphone's for as long as voice mode is on, also while it does not listen", async () => {
    const leave = leaveSessionToVoiceMode();
    h.session = MICROPHONE;
    for (h.microphone of ["recognizing", "inactive"])
      expect(
        await heard(
          () => tap(2),
          () => byItself(3),
        ),
      ).toEqual([MICROPHONE, MICROPHONE]);
    expect(h.session).toBe(MICROPHONE);
    leave();
  });

  it("nor is it touched after voice mode, until the microphone is free", async () => {
    leaveSessionToVoiceMode()();
    h.session = MICROPHONE;
    h.microphone = "stopping";
    expect(await heard(() => tap(2))).toEqual([MICROPHONE]);
    h.microphone = "inactive";
    // Without what the microphone had done to it, which would make the word lower.
    expect(
      await heard(
        () => tap(3),
        () => byItself(4),
      ),
    ).toEqual(["playback mixed", "ambient"]);
  });

  it("voice mode that begins meanwhile has the session to itself", async () => {
    leaveSessionToVoiceMode()();
    h.session = MICROPHONE;
    let leave = () => {};
    h.onMode = () => {
      leave = leaveSessionToVoiceMode();
      h.session = MICROPHONE;
    };
    expect(await heard(() => tap(2))).toEqual([MICROPHONE]);
    expect(h.session).toBe(MICROPHONE);
    leave();
  });

  it("also if it begins while the phone is asked about the one before", async () => {
    leaveSessionToVoiceMode()();
    h.session = MICROPHONE;
    let leave = () => {};
    h.onMicrophone = async () => void (leave = leaveSessionToVoiceMode());
    expect(await heard(() => tap(2))).toEqual([MICROPHONE]);
    leave();
  });

  it.each([
    ["fails to say", () => Promise.reject(new Error("no module"))],
    ["never says", () => new Promise<void>(() => {})],
  ])(
    "a word plays, and leaves the session alone, if the phone %s whether it listens",
    async (_, says) => {
      leaveSessionToVoiceMode()();
      h.session = MICROPHONE;
      h.onMicrophone = says;
      expect(await heard(() => tap(2))).toEqual([MICROPHONE]);
    },
  );

  it("the session of the microphone is put right later if that fails at first", async () => {
    leaveSessionToVoiceMode()();
    h.session = MICROPHONE;
    h.failMode = true;
    expect(await heard(() => tap(2))).toEqual([MICROPHONE]);
    h.failMode = false;
    expect(await heard(() => tap(3))).toEqual(["playback mixed"]);
  });

  it("a word that gives way to a tapped one does not silence it, however slow the phone is", async () => {
    leaveSessionToVoiceMode()();
    h.session = MICROPHONE;
    h.modeMs = 30;
    const first = byItself(2);
    await wait(10);
    expect(await heard(() => tap(3))).toEqual(["playback mixed"]);
    expect(await first).toBe(false);
    await wait(40);
    expect(h.session).toBe("playback mixed");
  });

  it("the word plays all the same if the session cannot be set", async () => {
    h.failMode = true;
    expect(await heard(() => tap(2))).toEqual([h.session]);
  });

  it("Android keeps what it has", async () => {
    Platform.OS = "android";
    expect(
      await heard(
        () => tap(2),
        () => byItself(3),
      ),
    ).toEqual(["soloAmbient", "soloAmbient"]);
  });
});
