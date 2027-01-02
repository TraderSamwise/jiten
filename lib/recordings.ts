import type { SQLiteDatabase } from "expo-sqlite";
import { storeAudioPack, storedAudioPack } from "@/db/dict-download";
import { isWholePack, packOf, recordingIn, type AudioPacks } from "@/lib/audio-packs";
import { alert } from "@/lib/confirm";
import { withLimit } from "@/lib/with-limit";

/** Where the recordings of the words come from. */
export interface Recordings {
  /** From a host, so that one can come late or not at all. */
  isFetched: boolean;
  has: (entryId: number) => Promise<boolean>;
  /** Null if the word has none. */
  read: (entryId: number) => Promise<ArrayBuffer | null>;
  /** Fetches it before it is due. That it could not is for whoever plays it to say. */
  prepare: (entryId: number) => void;
}

/** From the file with all of them, as phones have it. */
export const recordingsInFile = (audioDb: SQLiteDatabase): Recordings => ({
  isFetched: false,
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
    "It could not be fetched. Check your connection, or try again later. Words that you have played here before still play.",
  );
}

/** From the website's host, a pack at a time, which is kept for the next time. */
export function recordingsInPacks(packs: AudioPacks, dictDb: SQLiteDatabase): Recordings {
  const underWay = new Map<string, Promise<ArrayBuffer>>();
  const load = async (address: string) => {
    const end = () => underWay.delete(address);
    try {
      const stored = await storedAudioPack(address).catch(() => null);
      const pack = stored ?? (await fetchPack(address));
      if (stored) end();
      // Nobody has to wait for that to hear it, and until then it is not asked for again.
      else
        void storeAudioPack(address, pack)
          .catch((err) => console.warn("[Audio] Could not keep a pack:", err))
          .finally(end);
      return pack;
    } catch (err) {
      end();
      throw err;
    }
  };
  /** The same one for all who want it at the same time. */
  const packFor = (entryId: number) => {
    const address = packOf(packs, entryId);
    const before = underWay.get(address);
    if (before) return before;
    const pack = load(address);
    underWay.set(address, pack);
    return pack;
  };
  /** The words with a common spelling have one. The small dictionary marks some others as common. */
  const has = async (entryId: number) =>
    !!(await dictDb.getFirstAsync(
      `SELECT 1 FROM kana WHERE entry_id = ? AND common = 1
       UNION ALL SELECT 1 FROM kanji WHERE entry_id = ? AND common = 1 LIMIT 1`,
      [entryId, entryId],
    ));
  const read = async (entryId: number) =>
    (await has(entryId)) ? recordingIn(await packFor(entryId), entryId) : null;
  return { isFetched: true, has, read, prepare: (entryId) => void read(entryId).catch(() => {}) };
}
