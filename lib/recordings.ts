import type { SQLiteDatabase } from "expo-sqlite";
import { storeAudioPack, storedAudioPack } from "@/db/dict-download";
import { isWholePack, packOf, recordingIn, type AudioPacks } from "@/lib/audio-packs";
import { alert } from "@/lib/confirm";
import { withLimit } from "@/lib/with-limit";

/** Where the recordings of the words come from. */
export interface Recordings {
  has: (entryId: number) => Promise<boolean>;
  /** Null if the word has none. */
  read: (entryId: number) => Promise<ArrayBuffer | null>;
  /** Fetches it before it is due. That it could not is for whoever plays it to say. */
  prepare: (entryId: number) => void;
}

/** From the file with all of them, as phones have it. */
export const recordingsInFile = (audioDb: SQLiteDatabase): Recordings => ({
  has: async (entryId) =>
    !!(await audioDb.getFirstAsync("SELECT 1 FROM word_audio WHERE entry_id = ? LIMIT 1", [
      entryId,
    ])),
  read: async (entryId) => {
    const row = await audioDb.getFirstAsync<{ audio: ArrayBuffer }>(
      "SELECT audio FROM word_audio WHERE entry_id = ? LIMIT 1",
      [entryId],
    );
    return row?.audio ?? null;
  },
  prepare: () => {},
});

export class NotFetchedError extends Error {}

const LIMIT_MS = 15_000;
let isTold = false;

async function fetchPack(address: string): Promise<ArrayBuffer> {
  const request = new AbortController();
  const answer = async () => {
    const res = await fetch(address, { signal: request.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const pack = await res.arrayBuffer();
    // Such as the page of a hotel's network that wants a sign-in.
    if (!isWholePack(pack)) throw new Error("It is no pack.");
    return pack;
  };
  const pack = await withLimit(answer(), LIMIT_MS, () => request.abort()).catch((err) => {
    throw new NotFetchedError(`${address}: ${err instanceof Error ? err.message : err}`);
  });
  isTold = false;
  return pack;
}

/** In plain words, and once until one can be fetched again. */
export function tellNotFetched() {
  if (isTold) return;
  isTold = true;
  alert(
    "Recording not available",
    "It could not be fetched. Check your connection and try again. Words that you have played here before work without one.",
  );
}

/** From the website's host, a pack at a time, which is kept for the next time. */
export function recordingsInPacks(packs: AudioPacks, dictDb: SQLiteDatabase): Recordings {
  const underWay = new Map<string, Promise<ArrayBuffer>>();
  const load = async (address: string) => {
    const stored = await storedAudioPack(address).catch(() => null);
    if (stored) return stored;
    const pack = await fetchPack(address);
    await storeAudioPack(address, pack).catch((err) =>
      console.warn("[Audio] Could not keep a pack:", err),
    );
    return pack;
  };
  /** The same one for all who want it at the same time. */
  const packFor = (entryId: number) => {
    const address = packOf(packs, entryId);
    const before = underWay.get(address);
    if (before) return before;
    const pack = load(address).finally(() => underWay.delete(address));
    underWay.set(address, pack);
    return pack;
  };
  return {
    // The common words have a recording, and no others.
    has: async (entryId) =>
      !!(await dictDb.getFirstAsync("SELECT 1 FROM entries WHERE id = ? AND common = 1", [
        entryId,
      ])),
    read: async (entryId) => recordingIn(await packFor(entryId), entryId),
    prepare: (entryId) => void packFor(entryId).catch(() => {}),
  };
}
