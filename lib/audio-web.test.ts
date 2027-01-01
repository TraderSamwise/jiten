// @vitest-environment jsdom
/**
 * Sound on the website. jsdom plays nothing, so the audio element is a stand-in that keeps to
 * what browsers do: a new source ends a `play()` that still waits, with an error, and Safari
 * plays only by an element that was used in a click before.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SQLiteDatabase } from "expo-sqlite";

vi.mock("@/db/dict-download", () => ({}));
vi.mock("@/lib/confirm", () => ({}));

let inClick = false;
let elements: FakeAudio[] = [];
const urls = new Map<string, Blob>();
class FakeAudio {
  isAllowed = false;
  sounding: string | null = null;
  most = 0;
  private url = "";
  private failWaiting: ((err: Error) => void) | null = null;
  constructor(url = "") {
    this.url = url;
    elements.push(this);
  }
  private end() {
    this.sounding = null;
    this.failWaiting?.(new DOMException("interrupted by a new load request", "AbortError"));
    this.failWaiting = null;
  }
  get src() {
    return this.url;
  }
  set src(url: string) {
    this.end();
    this.url = url;
  }
  load() {
    this.isAllowed ||= inClick;
    this.end();
  }
  get paused() {
    return !this.sounding && !this.failWaiting;
  }
  async play() {
    this.isAllowed ||= inClick;
    if (!this.isAllowed) throw new DOMException("no user gesture", "NotAllowedError");
    const blob = urls.get(this.url);
    if (!blob) throw new DOMException("no source", "NotSupportedError");
    await new Promise<void>((resolve, reject) => {
      this.failWaiting = reject;
      setTimeout(() => {
        if (this.failWaiting !== reject) return;
        this.failWaiting = null;
        if (blob.size > 1) return reject(new DOMException("damaged", "NotSupportedError"));
        this.sounding = this.url;
        resolve();
      }, 10);
    });
  }
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/** Word 1 takes long to read, the sound of word 7 is damaged, word 9 has none. */
const db = {
  getFirstAsync: async (_sql: string, [id]: number[]) => {
    await wait(id === 1 ? 40 : 3);
    if (id === 9) return null;
    return { audio: new Uint8Array(id === 7 ? 2 : 1), format: "mp3" };
  },
} as unknown as SQLiteDatabase;
let play: (id: number) => Promise<boolean>;
function click<T>(work: () => T, event: Event = new MouseEvent("click", { bubbles: true })): T {
  inClick = true;
  try {
    document.body.dispatchEvent(event);
    return work();
  } finally {
    inClick = false;
  }
}
const sounding = () => elements.filter((element) => element.sounding);

const unhandled: unknown[] = [];
const note = (reason: unknown) => void unhandled.push(reason);
beforeEach(async () => {
  elements = [];
  urls.clear();
  unhandled.length = 0;
  process.on("unhandledRejection", note);
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.stubGlobal("Audio", FakeAudio);
  URL.createObjectURL = (blob) => {
    const url = `blob:${Math.random()}`;
    urls.set(url, blob as Blob);
    return url;
  };
  URL.revokeObjectURL = (url) => void urls.delete(url);
  vi.resetModules();
  const { playEntryAudio } = await import("@/lib/audio");
  const { recordingsInFile } = await import("@/lib/recordings");
  play = (id) => playEntryAudio(recordingsInFile(db), id);
});
afterEach(async () => {
  await wait(20);
  process.off("unhandledRejection", note);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  // An error nobody waits for would bring up the screen that offers to reset the app.
  expect(unhandled).toEqual([]);
});

it("plays a word that is tapped, though it is read from the database first", async () => {
  expect(await click(() => play(2))).toBe(true);
  expect(sounding()).toHaveLength(1);
});

it("plays a word without a tap of its own, once there was one", async () => {
  click(() => {});
  await wait(5);
  expect(await play(2)).toBe(true);
  expect(sounding()).toHaveLength(1);
});

it("plays for someone who only uses the keyboard", async () => {
  // Not every key counts for a browser.
  document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  const key = new KeyboardEvent("keydown", { key: " ", bubbles: true });
  expect(await click(() => play(2), key)).toBe(true);
});

it("goes on with a word at the first click, if the browser let it play before", async () => {
  elements[0].isAllowed = true;
  const word = play(2);
  await wait(8);
  click(() => {});
  expect(await word).toBe(true);
  click(() => {});
  expect(sounding()).toHaveLength(1);
});

it("stays silent if the browser does not allow it yet", async () => {
  expect(await play(2)).toBe(false);
  expect(sounding()).toEqual([]);
  expect(await click(() => play(2))).toBe(true);
});

it("plays only the last of several quick taps, and keeps nothing of the rest", async () => {
  const taps = [2, 3, 4, 5].map(async (id, i) => {
    await wait(i * 5);
    return click(() => play(id));
  });
  expect((await Promise.all(taps)).at(-1)).toBe(true);
  expect(sounding()).toHaveLength(1);
  expect(urls.size).toBe(1);
});

it("does not play a word late, over the one asked for after it", async () => {
  const slow = click(() => play(1));
  await wait(3);
  expect(await click(() => play(2))).toBe(true);
  const [{ sounding: second }] = sounding();
  expect(await slow).toBe(false);
  await wait(20);
  expect(sounding().map((element) => element.sounding)).toEqual([second]);
});

it("goes on after a word without sound and one that is damaged", async () => {
  expect(await click(() => play(9))).toBe(false);
  expect(await click(() => play(7))).toBe(false);
  expect(await click(() => play(2))).toBe(true);
});
