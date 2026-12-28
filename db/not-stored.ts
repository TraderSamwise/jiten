import AsyncStorage from "@react-native-async-storage/async-storage";

/**
 * Downloads that arrived whole and could not be stored in this browser. Each further try
 * costs as many bytes, so there is a second only if the first failed for a reason that may
 * pass, as when Safari cuts a page in the background off from its storage.
 */

/** In the tab's storage: a browser short of memory drops the page and loads it again. */
const KEY = "downloads-not-stored";

/** Without the memory for a copy, IndexedDB says that the data cannot be cloned. */
const NO_MEMORY = ["RangeError", "DataCloneError"];

export class NotStoredError extends Error {
  readonly isFinal: boolean;

  constructor(cause: unknown) {
    const { name = "", message = String(cause) } = (cause ?? {}) as Partial<Error>;
    const isFull = name === "QuotaExceededError";
    const hasNoMemory = NO_MEMORY.includes(name);
    super(
      isFull
        ? "There is not enough room for it in this browser. Free up some space first."
        : hasNoMemory
          ? "There is not enough memory for it. Close other tabs and apps first."
          : `It could not be stored in this browser (${message}).`,
    );
    this.name = "NotStoredError";
    this.isFinal = isFull || hasNoMemory;
  }
}

/** By file. Without a reason after a first failure that may pass, which has one more try. */
type Notes = Record<string, { reason?: string; told?: boolean }>;
const read = (): Notes => JSON.parse(sessionStorage.getItem(KEY) ?? "{}");
const write = (notes: Notes) => sessionStorage.setItem(KEY, JSON.stringify(notes));

/** Set once no more tries follow. */
export const whyNotStored = (file: string) => read()[file]?.reason;

export function noteNotStored(file: string, label: string, err: NotStoredError) {
  const notes = read();
  const isLast = err.isFinal || file in notes;
  notes[file] = isLast
    ? { reason: `${label}: ${err.message} To try again, open Jiten in a new tab.` }
    : {};
  write(notes);
}

/** The reasons that the user has not been told, each of them once, however the page ends. */
export function takeUntold(): string[] {
  const notes = read();
  const untold = Object.values(notes).filter(({ reason, told }) => reason && !told);
  for (const note of untold) note.told = true;
  if (untold.length > 0) write(notes);
  return untold.map(({ reason }) => reason!);
}

/** Once it is stored, so that a later version of it has its two tries as well. */
export function noteStored(file: string) {
  const { [file]: _, ...others } = read();
  write(others);
}

export const forgetNotStored = () => sessionStorage.removeItem(KEY);

const FULL_KEY = "downloads-no-room";

/** On a phone. True the first time it has no room, until there was room for everything again. */
export async function isNewlyFull(isFull: boolean): Promise<boolean> {
  const wasFull = (await AsyncStorage.getItem(FULL_KEY)) !== null;
  if (isFull && !wasFull) {
    await AsyncStorage.setItem(FULL_KEY, "true").catch((err) =>
      console.warn("[DB] No room even to note that there is none:", err),
    );
  }
  if (!isFull && wasFull) await AsyncStorage.removeItem(FULL_KEY);
  return isFull && !wasFull;
}
