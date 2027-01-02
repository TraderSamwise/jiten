import AsyncStorage from "@react-native-async-storage/async-storage";
import { Platform } from "react-native";
import { MOST_BYTES, readPickedFile } from "./read-picked-file";

/** A file that another app gave to this one: Files, a mail, a message. */
interface IncomingFile {
  address: string;
  /** The app was started with it. */
  isFirst: boolean;
}

const files = new Map<string, IncomingFile>();

/**
 * Where a link leads that the system hands over. The address of a file is no page, so it is kept
 * here and the page only gets a number: no link can name a file.
 */
export function pathFor(address: string, isFirst: boolean): string {
  if (!/^(?:file|content):/i.test(address)) return address;
  const number = String(files.size + 1);
  files.set(number, { address, isFirst });
  return `/import-file?number=${number}`;
}

export const incomingFile = (number: string | undefined) => files.get(number ?? "") ?? null;

/** Its name, if the address has one. Android gives many files a number. */
export function nameIn(address: string): string {
  try {
    const name = decodeURIComponent(address.split(/[?#]/)[0]).split("/").pop() ?? "";
    return /\.\w+$/.test(name) ? name : "";
  } catch {
    return "";
  }
}

/** Whether iOS made this copy for the app, in the one folder for that. Nothing else is read or deleted here. */
function isInInbox(address: string): boolean {
  try {
    const path = decodeURIComponent(address);
    return /^file:.*\/Documents\/Inbox\/[^/]+$/is.test(path) && !/\/\.\.?(?:\/|$)/.test(path);
  } catch {
    return false;
  }
}

const inMegabytes = (bytes: number) => `${Math.ceil(bytes / 1_000_000)} MB`;

/** So that two files at once do not share a place. */
let copies = 0;

/** What the file has. Throws with a reason if it cannot be read, or is much too large. */
export async function readIncoming(address: string): Promise<Uint8Array> {
  const isForUs = Platform.OS === "ios" ? isInInbox(address) : /^content:/i.test(address);
  if (!isForUs) throw new Error("Jiten cannot open a file from that place.");
  const fs = await import("expo-file-system/legacy");
  const check = async (path: string) => {
    const info = await fs.getInfoAsync(path);
    if (!info.exists) throw new Error("The file is not there any more. Please open it again.");
    if (info.size > MOST_BYTES)
      throw new Error(
        `It has ${inMegabytes(info.size)}, and Jiten opens files of up to ${inMegabytes(MOST_BYTES)}. If it is a backup, restore it in Settings, with Import Data.`,
      );
  };
  await check(address);
  if (Platform.OS === "ios") return readPickedFile(address);
  // expo-file-system reads the bytes of a file of another app only from a copy.
  const copy = `${fs.cacheDirectory}incoming-file-${++copies}`;
  try {
    await fs.copyAsync({ from: address, to: copy });
    // Android need not know the size before.
    await check(copy);
    return await readPickedFile(copy);
  } finally {
    await fs.deleteAsync(copy, { idempotent: true }).catch(() => {});
  }
}

const DONE_KEY = "incoming_file_done";
/**
 * The system hands over the same file once more when the app starts afresh, as for an update. On
 * Android, which keeps the file, it is the same one only for so long.
 */
const SAME_START_MS = 5 * 60_000;

/** Notes where a file led, and deletes the copy that iOS made of it for the app. */
export async function finishIncoming({ address }: IncomingFile, path: string): Promise<void> {
  const done = JSON.stringify({ address, path, at: Date.now() });
  await AsyncStorage.setItem(DONE_KEY, done).catch(() => {});
  if (Platform.OS !== "ios" || !isInInbox(address)) return;
  const { deleteAsync } = await import("expo-file-system/legacy");
  await deleteAsync(address, { idempotent: true }).catch((err) =>
    console.warn("[incoming-file] The copy stays:", err),
  );
}

/** Where the file led, if the app has only started afresh since. */
export async function pathOfDone({ address, isFirst }: IncomingFile): Promise<string | null> {
  if (!isFirst) return null;
  try {
    const done = JSON.parse((await AsyncStorage.getItem(DONE_KEY)) ?? "null");
    if (done?.address !== address) return null;
    if (Platform.OS === "ios") {
      // The copy went when it was done with, so one that is there is another file of that name.
      const { getInfoAsync } = await import("expo-file-system/legacy");
      return (await getInfoAsync(address)).exists ? null : done.path;
    }
    const age = Date.now() - done.at;
    return age >= 0 && age < SAME_START_MS ? done.path : null;
  } catch {
    return null;
  }
}
