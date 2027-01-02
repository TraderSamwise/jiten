import type { SQLiteDatabase } from "expo-sqlite";
import { askAgainIfRefused, isRefusal, RefusedError } from "@/lib/ask-again";
import { whenNotHeld } from "./quiet";

// expo-file-system spoils the file at the path it is given when a download fails:
// Android truncates it before the bytes arrive, and both platforms save an error page
// there. So a download goes beside the installed file and replaces it only once whole.
/** SQLite replays these into whatever database has the name, whoever wrote them. */
const JOURNAL_SUFFIXES = ["-wal", "-shm", "-journal"];
const DOWNLOAD_SUFFIX = ".download";
/** Whole and checked, and about to take the place of the installed file. */
const READY_SUFFIX = ".ready";

const HEADER_BYTES = 100;
const MAGIC = "SQLite format 3\0";

/** Throws for an error page, and for a file that was cut off: the header gives the size in pages. */
export function requireWholeDatabase(header: Uint8Array, size: number): void {
  if (size >= HEADER_BYTES && String.fromCharCode(...header.subarray(0, 16)) === MAGIC) {
    const view = new DataView(header.buffer, header.byteOffset, HEADER_BYTES);
    // A page of 65536 bytes does not fit in the field, and is written as 1.
    const pageSize = view.getUint16(16) === 1 ? 65536 : view.getUint16(16);
    if (size >= pageSize * view.getUint32(28)) return;
  }
  throw new NotWholeError();
}

/** What SQLite says of a damaged file. Not "malformed" alone, as JSON and FTS say so too. */
export const isDamage = (err: unknown) =>
  /malformed database schema|disk image is malformed|not a database/i.test(String(err));

const METHODS = ["getAllAsync", "getFirstAsync", "runAsync", "execAsync", "closeAsync"] as const;

/** Each as a whole: the package takes several steps for a query, and the last ends its statement. */
function gated(db: SQLiteDatabase): SQLiteDatabase {
  const methods = db as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
  for (const name of METHODS) {
    const run = methods[name]?.bind(db);
    if (run) methods[name] = (...args) => whenNotHeld(() => run(...args));
  }
  return db;
}

/**
 * On a connection of its own. By default a second open of a path is handed the first one,
 * which goes on reading the file that a download has since replaced.
 */
async function openOwn(filename: string) {
  const SQLite = await import("expo-sqlite");
  const open = () =>
    SQLite.openDatabaseAsync(filename, {
      useNewConnection: true,
      // Else a close, as at a reload of the app, first ends every statement. Full-text search then
      // ends its own again, and the app crashes. Ours have to be ended by whoever prepares them.
      finalizeUnusedStatementsBeforeClosing: false,
    });
  return gated(await whenNotHeld(open));
}

/** What was found out of the file stands, whether or not it closes. */
export const closeDbFile = (db: { closeAsync: () => Promise<void> }): Promise<void> =>
  db.closeAsync().catch((err) => console.warn("[DB] A database file did not close:", err));

/** Reads every page, as a file of the right size can be damaged anywhere. */
async function requireSound(filename: string): Promise<void> {
  const db = await openOwn(filename);
  try {
    const row = await db.getFirstAsync<{ quick_check: string }>("PRAGMA quick_check(1)");
    if (row?.quick_check === "ok") return;
    console.warn(`[DB] ${filename} is damaged:`, row?.quick_check);
  } catch (err) {
    // The last two come of damage too: to the first page, or to the tables of a search index.
    const isOther = !/unsupported file format|vtable constructor failed/i.test(String(err));
    if (!isDamage(err) && isOther) throw err;
    console.warn(`[DB] ${filename} is damaged:`, err);
  } finally {
    await closeDbFile(db);
  }
  throw new DamagedDownloadError();
}

export class NotWholeError extends Error {
  constructor(
    message = "The download did not arrive whole. Check the connection, which may ask you to sign in first, then try again.",
  ) {
    super(message);
    this.name = "NotWholeError";
  }
}

/** Of the right size, and damaged inside. */
export class DamagedDownloadError extends NotWholeError {
  constructor(message = "The download arrived damaged. Please try again, now or later.") {
    super(message);
  }
}

export class BrokenOffError extends Error {
  constructor() {
    super("The download broke off. Check your connection, then try again.");
    this.name = "BrokenOffError";
  }
}

/** The system says why in words of its own, such as "unexpected end of stream". They go to the log. */
export function brokenOff(reason: unknown): BrokenOffError {
  console.warn("[DB] A download broke off:", reason);
  return new BrokenOffError();
}

/** Of Android, and of iOS, whose words are in the phone's language: errno 28, and Cocoa's for a full disk. */
const IS_FULL = /ENOSPC|NSPOSIXErrorDomain Code=28\b|NSCocoaErrorDomain Code=640\b/;

/** Mostly thrown before anything is downloaded, so that each new try costs nothing. */
export class NoRoomError extends Error {
  readonly file: string;

  constructor(label: string, sizeBytes: number) {
    const file = `${label} (${Math.ceil(sizeBytes / 1024 / 1024)} MB)`;
    super(`There is not enough room on this device for: ${file}. Free up some space first.`);
    this.name = "NoRoomError";
    this.file = file;
  }
}

/** Every database of the dictionary on a phone is opened here. */
export async function openDbFile(filename: string) {
  await finishInstall(filename).catch(async (err) => {
    // The one that is installed is whole as well.
    const { getInfoAsync } = await import("expo-file-system/legacy");
    if (!(await getInfoAsync(await pathOf(filename))).exists) throw err;
    console.warn(`[DB] Could not put the new ${filename} in its place:`, err);
  });
  return openOwn(filename);
}

const pathOf = async (filename: string) => {
  const { documentDirectory } = await import("expo-file-system/legacy");
  return `${documentDirectory}SQLite/${filename}`;
};

/** Whether it is installed, or whole and still to be put in its place. */
export async function isOnDisk(filename: string): Promise<boolean> {
  const { getInfoAsync } = await import("expo-file-system/legacy");
  const path = await pathOf(filename);
  const files = await Promise.all([path, `${path}${READY_SUFFIX}`].map((uri) => getInfoAsync(uri)));
  return files.some((file) => file.exists && file.size > 0);
}

/** By path. Nothing of it is lost if the app is killed: the next one goes on. */
const finishing = new Map<string, Promise<void>>();

/**
 * Puts a file that is ready in the place of the installed one. iOS deletes that first and moves
 * then, so one that was cut off in between is found here by whoever asks for the file.
 */
export async function finishInstall(filename: string): Promise<void> {
  const fileSystem = await import("expo-file-system/legacy");
  const installedPath = await pathOf(filename);
  const readyPath = `${installedPath}${READY_SUFFIX}`;
  const finish = async () => {
    if (!(await fileSystem.getInfoAsync(readyPath)).exists) return;
    // Before the move: killed between the two, the old database can lose its last
    // writes, where the new one would be corrupted by the old one's journal.
    for (const suffix of JOURNAL_SUFFIXES)
      await fileSystem.deleteAsync(`${installedPath}${suffix}`, { idempotent: true });
    await fileSystem.moveAsync({ from: readyPath, to: installedPath });
  };
  const underWay = finishing.get(installedPath);
  if (underWay) return underWay;
  const work = finish().finally(() => finishing.delete(installedPath));
  finishing.set(installedPath, work);
  return work;
}

/** Also while it is open, which expo-sqlite refuses. Its space is free once it is closed. */
export async function deleteDbFile(filename: string): Promise<void> {
  const fileSystem = await import("expo-file-system/legacy");
  for (const name of [filename, `${filename}${DOWNLOAD_SUFFIX}`, `${filename}${READY_SUFFIX}`])
    for (const suffix of ["", ...JOURNAL_SUFFIXES]) {
      const path = `${fileSystem.documentDirectory}SQLite/${name}${suffix}`;
      await fileSystem.deleteAsync(path, { idempotent: true });
    }
}

interface InstallOptions {
  /** Names the tier in the error a failed download throws. */
  label: string;
  url: string;
  sizeBytes?: number;
  filename: string;
  onProgress?: (progress: number) => void;
  /** Of what has arrived, by its name. If it throws, the installed file stays. */
  check?: (filename: string) => Promise<void>;
}

/** By path, as the page that asked can have gone, and its place been taken by another. */
const installing = new Map<string, Promise<void>>();

/** One at a time for a file: whoever asks for it meanwhile waits for the one under way. */
export async function installDbFile(options: InstallOptions): Promise<void> {
  const path = await pathOf(options.filename);
  const underWay = installing.get(path);
  if (underWay) return underWay;
  const work = install(options).finally(() => installing.delete(path));
  installing.set(path, work);
  return work;
}

async function install(options: InstallOptions): Promise<void> {
  const { label, url, sizeBytes = 0, filename, onProgress, check } = options;
  const fileSystem = await import("expo-file-system/legacy");

  const dbDir = `${fileSystem.documentDirectory}SQLite/`;
  await fileSystem.makeDirectoryAsync(dbDir, { intermediates: true });
  const installedPath = `${dbDir}${filename}`;
  const downloadPath = `${installedPath}${DOWNLOAD_SUFFIX}`;
  const remove = (path: string) => fileSystem.deleteAsync(path, { idempotent: true });

  // With the journals of a check that was cut off, which would go into the next file.
  const removeDownload = async () => {
    for (const suffix of ["", ...JOURNAL_SUFFIXES]) await remove(`${downloadPath}${suffix}`);
  };

  // An app killed mid-download leaves its file behind, and the space is needed.
  await removeDownload();
  if ((await fileSystem.getFreeDiskStorageAsync()) < sizeBytes) {
    throw new NoRoomError(label, sizeBytes);
  }
  try {
    // Not stopped when the app leaves the foreground: iOS goes on with it by itself, and
    // Android for as long as it lets the app run.
    const result = await askAgainIfRefused(async () => {
      const answer = await fileSystem
        .createDownloadResumable(url, downloadPath, {}, (data) =>
          onProgress?.(data.totalBytesWritten / data.totalBytesExpectedToWrite),
        )
        .downloadAsync()
        .catch(async (err) => {
          const reason = brokenOff(err);
          // Something else can have taken the room meanwhile, which shows once the part that came is gone.
          await remove(downloadPath);
          const isFull =
            IS_FULL.test(String(err)) || (await fileSystem.getFreeDiskStorageAsync()) < sizeBytes;
          throw isFull ? new NoRoomError(label, sizeBytes) : reason;
        });
      if (!answer || !isRefusal(answer.status)) return answer;
      // The page that says so has arrived, and stands where the file is to go.
      await remove(downloadPath);
      onProgress?.(0);
      const name = Object.keys(answer.headers ?? {}).find((key) => /^retry-after$/i.test(key));
      throw new RefusedError(name && answer.headers[name]);
    });
    if (result?.status !== 200) {
      throw new Error(`${label} download failed with status ${result?.status}`);
    }
    const info = await fileSystem.getInfoAsync(downloadPath);
    const size = info.exists ? info.size : 0;
    // Android cannot read from an empty file.
    const header =
      size > 0
        ? await fileSystem.readAsStringAsync(downloadPath, {
            encoding: fileSystem.EncodingType.Base64,
            position: 0,
            length: HEADER_BYTES,
          })
        : "";
    requireWholeDatabase(
      Uint8Array.from(atob(header), (char) => char.charCodeAt(0)),
      size,
    );
    await requireSound(`${filename}${DOWNLOAD_SUFFIX}`);
    await check?.(`${filename}${DOWNLOAD_SUFFIX}`);
    await fileSystem.moveAsync({ from: downloadPath, to: `${installedPath}${READY_SUFFIX}` });
    await finishInstall(filename);
  } catch (err) {
    await removeDownload().catch((cleanupErr) =>
      console.warn(`[DB] Could not remove ${filename}${DOWNLOAD_SUFFIX}:`, cleanupErr),
    );
    throw err;
  }
}
