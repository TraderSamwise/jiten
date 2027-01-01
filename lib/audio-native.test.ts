/** Sound on a phone, over stand-ins for the player and the file system. */
import Module from "module";
import { beforeEach, expect, it, vi } from "vitest";
import type { SQLiteDatabase } from "expo-sqlite";

const h = vi.hoisted(() => ({
  sounding: new Set<string>(),
  most: 0,
  files: new Map<string, string>(),
  failPlayer: false,
  canDecode: true,
}));
vi.mock("@/lib/native-guard", () => ({ isNativeModuleAvailable: () => true }));
vi.mock("@/lib/audio-player", async () => await import("./audio-player.native"));

// The modules that are only loaded when they are needed.
const fakes: Record<string, unknown> = {
  "expo-audio": {
    createAudioPlayer: (uri: string) => {
      if (h.failPlayer) throw new Error("no player");
      return {
        play() {
          h.sounding.add(uri);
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
import { playEntryAudio } from "@/lib/audio";
import { recordingsInFile } from "@/lib/recordings";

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
