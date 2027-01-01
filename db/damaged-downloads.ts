import AsyncStorage from "@react-native-async-storage/async-storage";
import { DamagedDownloadError } from "./install-db-file";

/**
 * Downloads that a phone refused, as they were damaged inside. A second try can bring a good one.
 * After that it is as likely the published file, or the phone, and each try costs as many bytes.
 */
const KEY = "downloads-damaged";
const MOST_TRIES = 2;

type Tries = Record<string, { version: number; tries: number }>;
const read = async (): Promise<Tries> => JSON.parse((await AsyncStorage.getItem(KEY)) ?? "{}");
const triesOf = (all: Tries, file: string, version: number) =>
  all[file]?.version === version ? all[file].tries : 0;

/** Throws if this version of the file has had its tries. */
export async function requireTryLeft(file: string, version: number): Promise<void> {
  if (triesOf(await read(), file, version) >= MOST_TRIES)
    throw new DamagedDownloadError(
      "It arrived damaged twice, so it is not downloaded again by itself.",
    );
}

export async function noteDamagedArrival(file: string, version: number): Promise<void> {
  const all = await read();
  const tries = triesOf(all, file, version) + 1;
  await AsyncStorage.setItem(KEY, JSON.stringify({ ...all, [file]: { version, tries } }));
}

export const forgetDamagedArrivals = () => AsyncStorage.removeItem(KEY);
