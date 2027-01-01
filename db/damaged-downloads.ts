import AsyncStorage from "@react-native-async-storage/async-storage";
import { DamagedDownloadError } from "./install-db-file";

/**
 * Downloads that a phone refused, as they were damaged inside. A second try can bring a good one.
 * After that it is as likely the published file, or the phone, and each try costs as many bytes.
 */
const KEY = "downloads-damaged";
const MOST_TRIES = 2;

type Tries = Record<string, { version: number; tries: number }>;
/** Of this run of the app. It counts also if the storage takes nothing, as on a full phone. */
let counted: Tries = {};

async function readStored(): Promise<Tries> {
  try {
    return JSON.parse((await AsyncStorage.getItem(KEY)) ?? "{}") ?? {};
  } catch (err) {
    console.warn("[DB] Could not read which downloads arrived damaged:", err);
    return {};
  }
}

async function triesOf(file: string, version: number): Promise<number> {
  const all = [(await readStored())[file], counted[file]];
  return Math.max(0, ...all.map((one) => (one?.version === version ? one.tries : 0)));
}

/** Throws if this version of the file has had its tries. */
export async function requireTryLeft(file: string, version: number): Promise<void> {
  if ((await triesOf(file, version)) >= MOST_TRIES)
    throw new DamagedDownloadError(
      "The download arrived damaged twice, so it is not repeated by itself.",
    );
}

/** Does not throw: whoever calls it has an error to tell already. */
export async function noteDamagedArrival(file: string, version: number): Promise<void> {
  // Read first: two can arrive at once, and each adds to what the other has counted by then.
  const tries = (await triesOf(file, version)) + 1;
  const stored = await readStored();
  counted = { ...counted, [file]: { version, tries } };
  await AsyncStorage.setItem(KEY, JSON.stringify({ ...stored, ...counted })).catch((err) =>
    console.warn("[DB] Could not note which downloads arrived damaged:", err),
  );
}

export async function forgetDamagedArrivals(): Promise<void> {
  counted = {};
  await AsyncStorage.removeItem(KEY);
}
