/** The recordings that the website fetches in packs, over a host and a store that are made up. */
import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SQLiteDatabase } from "expo-sqlite";

const h = vi.hoisted(() => ({ stored: new Map<string, ArrayBuffer>(), isFull: false }));
vi.mock("@/db/dict-download", () => ({
  storedAudioPack: async (address: string) => h.stored.get(address) ?? null,
  storeAudioPack: async (address: string, pack: ArrayBuffer) => {
    if (h.isFull) throw new Error("QuotaExceededError");
    h.stored.set(address, pack);
  },
}));
const alert = vi.hoisted(() => vi.fn());
vi.mock("@/lib/confirm", () => ({ alert }));
const played = vi.hoisted(() => [] as string[]);
vi.mock("@/lib/audio-player", () => ({
  playSound: async (audio: ArrayBuffer) => {
    played.push(new TextDecoder().decode(audio));
    return true;
  },
}));

import { isWholePack } from "@/lib/audio-packs";
import { playEntryAudio } from "@/lib/audio";
import { recordingsInPacks, tellNotFetched, type Recordings } from "@/lib/recordings";

/** As `scripts/audio-packs.mjs` makes them. */
function pack(words: Record<number, string>): ArrayBuffer {
  const entries = Object.entries(words);
  const sounds = entries.map(([, text]) => new TextEncoder().encode(text));
  const head = new Uint32Array([
    entries.length,
    ...entries.flatMap(([id], i) => [Number(id), sounds[i].length]),
  ]);
  return new Uint8Array([new Uint8Array(head.buffer), ...sounds].flatMap((part) => [...part]))
    .buffer;
}
const HOST = "https://dict/files/audio-packs.a";
/** Two packs: even ids and odd ones. */
const PACKS: Record<string, ArrayBuffer> = {
  [`${HOST}.0`]: pack({ 10: "ten", 12: "twelve" }),
  [`${HOST}.1`]: pack({ 11: "eleven" }),
};
/** As the small dictionary: 200 is marked as common, but none of its spellings. */
const words = new Database(":memory:").exec(
  `CREATE TABLE entries (id, common);
   CREATE TABLE kana (entry_id, common);
   CREATE TABLE kanji (entry_id, common);
   INSERT INTO entries VALUES (10, 1), (11, 1), (12, 1), (200, 1);
   INSERT INTO kana VALUES (10, 1), (11, 1), (12, 0), (200, 0);
   INSERT INTO kanji VALUES (10, 0), (12, 1), (200, 0);`,
);
const dictDb = {
  getFirstAsync: async (sql: string, params: number[]) => words.prepare(sql).get(params) ?? null,
} as unknown as SQLiteDatabase;

let asked: string[];
let answer: (address: string) => Promise<Response>;
let recordings: Recordings;
const tap = (id: number) => playEntryAudio(recordings, id, tellNotFetched);

beforeEach(() => {
  asked = [];
  played.length = 0;
  h.stored.clear();
  h.isFull = false;
  alert.mockClear();
  answer = async (address) => new Response(PACKS[address]);
  vi.stubGlobal("fetch", async (address: string) => {
    asked.push(address);
    return answer(address);
  });
  vi.spyOn(console, "warn").mockImplementation(() => {});
  recordings = recordingsInPacks({ url: HOST, count: 2 }, dictDb);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("plays a word from its pack, and the next of the same pack without the host", async () => {
  expect(await tap(12)).toBe(true);
  expect(await tap(10)).toBe(true);
  expect(await tap(11)).toBe(true);
  expect(played).toEqual(["twelve", "ten", "eleven"]);
  expect(asked).toEqual([`${HOST}.0`, `${HOST}.1`]);
});

it("knows without the host who has a recording", async () => {
  const have = await Promise.all([10, 11, 12, 200].map(recordings.has));
  expect(have).toEqual([true, true, true, false]);
  recordings.prepare(200);
  expect(await recordings.read(200)).toBeNull();
  expect(asked).toEqual([]);
});

it("asks once for a word that is played while it is prepared", async () => {
  recordings.prepare(10);
  recordings.prepare(12);
  expect(await tap(10)).toBe(true);
  expect(asked).toEqual([`${HOST}.0`]);
});

it("plays by itself only what comes in time", async () => {
  const after = (ms: number) => (address: string) =>
    new Promise<Response>((resolve) => setTimeout(resolve, ms, new Response(PACKS[address])));
  vi.useFakeTimers();
  answer = after(3000);
  const late = playEntryAudio(recordings, 10);
  await vi.advanceTimersByTimeAsync(3000);
  expect([await late, played]).toEqual([false, []]);
  answer = after(1000);
  const inTime = playEntryAudio(recordings, 11);
  await vi.advanceTimersByTimeAsync(1000);
  expect([await inTime, played]).toEqual([true, ["eleven"]]);
  h.stored.clear();
  answer = after(3000);
  const tapped = tap(10);
  await vi.advanceTimersByTimeAsync(3000);
  expect(await tapped).toBe(true);
  vi.useRealTimers();
});

it("plays what cannot be kept", async () => {
  h.isFull = true;
  expect(await tap(10)).toBe(true);
  expect(played).toEqual(["ten"]);
});

const offline = async () => {
  throw new TypeError("Failed to fetch");
};
it("says once that there is no connection, and again only after one that worked", async () => {
  await tap(11);
  answer = offline;
  expect(await tap(10)).toBe(false);
  expect(await tap(12)).toBe(false);
  expect(alert).toHaveBeenCalledTimes(1);
  expect(alert.mock.calls[0][1]).toContain("Check your connection");
  expect(await tap(11)).toBe(true); // was played before
  answer = async (address) => new Response(PACKS[address]);
  expect(await tap(10)).toBe(true);
  h.stored.clear();
  answer = offline;
  await tap(10);
  expect(alert).toHaveBeenCalledTimes(2);
});

it("says nothing when a word plays by itself or is only prepared", async () => {
  answer = offline;
  recordings.prepare(11);
  expect(await playEntryAudio(recordings, 10)).toBe(false);
  await new Promise((resolve) => setTimeout(resolve));
  expect(alert).not.toHaveBeenCalled();
});

it.each([
  ["a page to sign in", async () => new Response("<html>Sign in</html>")],
  ["nothing", async () => new Response("")],
  ["a pack cut short", async () => new Response(PACKS[`${HOST}.0`].slice(0, -1))],
  ["an error", async () => new Response("Not found", { status: 404 })],
])("keeps no %s in place of a pack, and asks again", async (_, wrong) => {
  answer = wrong;
  expect(await tap(10)).toBe(false);
  expect(h.stored.size).toBe(0);
  answer = async (address) => new Response(PACKS[address]);
  expect(await tap(10)).toBe(true);
  expect(isWholePack(h.stored.get(`${HOST}.0`)!)).toBe(true);
});

it("gives up on a host that never answers", async () => {
  vi.useFakeTimers();
  answer = () => new Promise(() => {});
  const tapped = tap(10);
  await vi.advanceTimersByTimeAsync(15_000);
  expect(await tapped).toBe(false);
  vi.useRealTimers();
});
