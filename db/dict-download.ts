import AsyncStorage from "@react-native-async-storage/async-storage";
import { Platform } from "react-native";
import { readFileVersion, runClientDictMigrations } from "./dict-client-migrations";
import { forgetDamagedArrivals } from "./damaged-downloads";
import { DICT_BASE_VERSION, DICT_VERSION, FIRST_AUDIO_VERSION } from "./dict-version";
import { logDamage, noteFileWork } from "./dictionary-errors";
import {
  brokenOff,
  deleteDbFile,
  finishInstall,
  installDbFile,
  isOnDisk,
  NotWholeError,
  openDbFile,
  requireWholeDatabase,
} from "./install-db-file";
import { forgetNotStored, NotStoredError } from "./not-stored";
import { DatabaseElsewhereError, ensureLockAvailable, watchHandOver } from "./web-lock";
import { askAgainIfRefused, isRefusal, RefusedError } from "@/lib/ask-again";
import type { AudioPacks } from "@/lib/audio-packs";
import { partsOf } from "@/lib/file-parts";
import { isOnWifi } from "@/lib/wifi";
import { withLimit } from "@/lib/with-limit";

/** With an `update` it is about one that is offered beside the dictionary in use. */
export type DownloadStatus =
  | { state: "checking" }
  | { state: "needs-download"; manifest: DictManifest; update?: DictManifest }
  | { state: "downloading"; progress: number }
  | { state: "preparing" }
  | { state: "ready"; opensAtNextStart?: boolean }
  | { state: "error"; message: string; update?: DictManifest };

/** Of a file with a version of its own. */
export interface PartManifest {
  version: number;
  sizeBytes: number;
  url?: string; // derived from manifest base if absent
}

export interface DictManifest {
  version: number;
  url: string;
  miniUrl?: string;
  sizeBytes: number;
  compressedSizeBytes?: number;
  miniSizeBytes?: number;
  miniCompressedSizeBytes?: number;
  audioVersion?: number;
  audioSizeBytes?: number;
  audioUrl?: string;
  /** The same recordings in packs, on the website's host. A page then takes only what it plays. */
  audioPacks?: AudioPacks;
  strokes?: PartManifest;
  extended?: PartManifest;
  /** For the flag `rtk`. */
  course?: PartManifest;
}

export interface BackgroundDownloadItem {
  key: string;
  label: string;
  state: "pending" | "deferred" | "downloading" | "importing" | "ready" | "error";
  progress: number; // 0-1
  /** Why it failed, if the user can do something about it. */
  reason?: string;
}

export type UpdateAction =
  | { type: "none" }
  | { type: "full-download" }
  | { type: "client-migration"; fromVersion: number; toVersion: number };

const VERSION_KEY = "dict-db-version";
const FORMAT_KEY = "dict-db-format";
const FULL_DB_KEY = "dict-db-full";
/** Set from the moment in which the installed one was found too old until another is there. */
const OUTDATED_KEY = "dict-db-outdated";
const DB_NAME = "dictionary.db";
const FULL_DB_NAME = "dictionary-full.db";
const AUDIO_VERSION_KEY = "audio-db-version";
/** Earlier builds kept DICT_VERSION here: up to 25, all of them for the first audio. */
const OLD_AUDIO_VERSION_KEY = "dict-audio-version";
const AUDIO_DB_NAME = "dictionary-audio.db";
const AUDIO_PACKS_KEY = "audio-packs";

import { env } from "@/lib/env";

async function getLocalVersion(): Promise<number | null> {
  const v = await AsyncStorage.getItem(VERSION_KEY);
  if (Platform.OS !== "web" && !(await isDictFull()) && !(await nativeDbFileExists(DB_NAME))) {
    return null;
  }
  return v ? parseInt(v, 10) : null;
}

async function getLocalFormat(): Promise<number | null> {
  const f = await AsyncStorage.getItem(FORMAT_KEY);
  return f ? parseInt(f, 10) : null;
}

export async function setLocalVersion(version: number): Promise<void> {
  await AsyncStorage.setItem(VERSION_KEY, String(version));
  await AsyncStorage.setItem(FORMAT_KEY, String(DICT_VERSION));
  await AsyncStorage.removeItem(OUTDATED_KEY);
}

/** Whether there was a dictionary here that this version of the app cannot use. */
export async function wasDictOutdated(): Promise<boolean> {
  return (await AsyncStorage.getItem(OUTDATED_KEY)) !== null;
}

export async function isDictFull(): Promise<boolean> {
  const v = await AsyncStorage.getItem(FULL_DB_KEY);
  return v === "true" && (Platform.OS === "web" || (await nativeDbFileExists(FULL_DB_NAME)));
}

export async function setDictFull(): Promise<void> {
  await AsyncStorage.setItem(FULL_DB_KEY, "true");
}

async function clearDictFull(): Promise<void> {
  await AsyncStorage.removeItem(FULL_DB_KEY);
}

/** Neither the web nor Android ends a request that is never answered. */
const MANIFEST_LIMIT_MS = 15_000;

export async function fetchManifest(): Promise<DictManifest> {
  const manifestUrl = env.DICT_MANIFEST_URL;
  const load = () => {
    const request = new AbortController();
    const answer = async () => {
      const res = await fetch(manifestUrl, { signal: request.signal });
      if (isRefusal(res.status)) throw new RefusedError(res.headers.get("retry-after"));
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    };
    return withLimit(answer(), MANIFEST_LIMIT_MS, () => request.abort());
  };
  const data = await askAgainIfRefused(load).catch((err) => {
    if (err instanceof RefusedError) throw err;
    throw new Error(`Fetch failed for ${manifestUrl}: ${err instanceof Error ? err.message : err}`);
  });

  // Derive DB download URLs from manifest URL (sibling files) if not provided
  const base = manifestUrl.replace(/\/[^/]+$/, "");
  if (!data.url) {
    data.url = `${base}/dictionary.db`;
  }
  if (!data.miniUrl) {
    data.miniUrl = `${base}/dictionary-mini.db`;
  }
  if (!data.audioUrl && data.audioSizeBytes) {
    data.audioUrl = `${base}/dictionary-audio.db`;
  }

  for (const part of ["strokes", "extended", "course"] as const) {
    const info = data[part];
    if (info && !info.url) info.url = `${base}/dictionary-${part}.db`;
  }

  return data;
}

export async function isDictReady(): Promise<boolean> {
  const version = await getLocalVersion();
  const format = await getLocalFormat();
  // From DICT_BASE_VERSION on, the client migrations bring the installed file up to
  // date. Clearing it here would shut an offline user out until the next download.
  if (version !== null && format !== null && version < DICT_BASE_VERSION) {
    // First, or a start that is cut off here would leave somebody who looks new.
    await AsyncStorage.setItem(OUTDATED_KEY, "true").catch((err) =>
      console.warn("[DB] No room to note that the dictionary is too old:", err),
    );
    await clearStaleWebData(format);
    await AsyncStorage.removeItem(VERSION_KEY);
    await AsyncStorage.removeItem(FORMAT_KEY);
    await dropFullDictionary();
    return false;
  }
  return version !== null && version >= DICT_VERSION;
}

/** The full file has no version of its own on record, so a new base must not keep an old one. */
async function dropFullDictionary(): Promise<void> {
  await clearDictFull();
  if (Platform.OS === "web") return;
  await deleteDbFile(FULL_DB_NAME).catch((err) =>
    console.warn("[DB] Could not delete the old full dictionary:", err),
  );
}

/** Everything that was downloaded, and nothing of the user's. The app has to start again then. */
export async function deleteDownloadedData(): Promise<void> {
  await forgetDamagedArrivals();
  // First, so that no start takes what is half deleted for installed.
  await AsyncStorage.multiRemove([
    VERSION_KEY,
    FORMAT_KEY,
    FULL_DB_KEY,
    OUTDATED_KEY,
    AUDIO_VERSION_KEY,
    OLD_AUDIO_VERSION_KEY,
    AUDIO_PACKS_KEY,
    ...Object.values(PARTS).map(({ versionKey }) => versionKey),
    ...OPTIONAL_KEYS.flatMap((file) => [damagedKey(file), refetchedKey(file)]),
  ]);
  if (Platform.OS === "web") {
    forgetNotStored();
    return changeStored((store) => store.clear());
  }
  const failed: string[] = [];
  const parts = Object.values(PARTS).map(({ filename }) => filename);
  for (const name of [DB_NAME, FULL_DB_NAME, AUDIO_DB_NAME, ...parts]) {
    await deleteDbFile(name).catch((err) => {
      console.warn(`[DB] Could not delete ${name}:`, err);
      failed.push(name);
    });
  }
  if (failed.length > 0) throw new Error(`Could not delete ${failed.join(", ")}.`);
}

/**
 * An update brings the full file alone, and the version on record is then that one's. Once it is
 * lost, the small file that is left answers for itself: it may be too old, or have an update.
 */
export async function noteSmallVersion(): Promise<void> {
  // Whatever its mark says: it may still be on its way to its place, or have failed to open once.
  if (Platform.OS === "web" || (await isOnDisk(FULL_DB_NAME))) return;
  const noted = await getLocalVersion();
  if (noted === null) return;
  const small = await openDbFile(DB_NAME);
  const own = await readFileVersion(small).finally(() => small.closeAsync());
  if (own !== null && own < noted) await AsyncStorage.setItem(VERSION_KEY, String(own));
}

/** Get the locally stored dict version (for use by provider init). */
export async function getStoredDictVersion(): Promise<number | null> {
  return getLocalVersion();
}

export async function checkForUpdate(manifest: DictManifest): Promise<boolean> {
  const local = await getLocalVersion();
  return local === null || manifest.version > local;
}

/**
 * Determine what action is needed to bring the local dict up to DICT_VERSION.
 *
 * @param localVersion  version stored in AsyncStorage (null if no DB downloaded)
 */
export function determineUpdateAction(localVersion: number | null): UpdateAction {
  if (localVersion !== null && localVersion >= DICT_VERSION) {
    return { type: "none" };
  }
  if (localVersion === null || localVersion < DICT_BASE_VERSION) {
    return { type: "full-download" };
  }
  // localVersion >= DICT_BASE_VERSION && localVersion < DICT_VERSION
  return { type: "client-migration", fromVersion: localVersion, toVersion: DICT_VERSION };
}

/** The small dictionary, or the whole one where no small one is published. */
function dictionaryToFetch(manifest: DictManifest): { url: string; sizeBytes: number } {
  return {
    url: manifest.miniUrl ?? manifest.url,
    sizeBytes: manifest.miniSizeBytes ?? manifest.sizeBytes,
  };
}

export const megabytes = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(0)} MB`;

/** Of what the first start waits for. */
export const sizeToFetch = (manifest: DictManifest) =>
  megabytes(dictionaryToFetch(manifest).sizeBytes);

/**
 * Of what then comes by itself, and on phones only on Wi-Fi. Null if nothing does. Who only needs
 * a newer dictionary has the other files.
 */
export function sizeOfRest(manifest: DictManifest, hasOtherFiles = false): string | null {
  const isFullFirst = dictionaryToFetch(manifest).url === manifest.url;
  // The website with packs fetches a recording as it is played.
  const hasAudio = manifest.audioUrl && !(Platform.OS === "web" && manifest.audioPacks);
  const others =
    (hasAudio ? (manifest.audioSizeBytes ?? 0) : 0) +
    (manifest.strokes?.sizeBytes ?? 0) +
    (manifest.extended?.sizeBytes ?? 0);
  const bytes = (isFullFirst ? 0 : manifest.sizeBytes) + (hasOtherFiles ? 0 : others);
  return bytes > 0 ? megabytes(bytes) : null;
}

/** Of what an accepted update brings now: the full dictionary, and on Wi-Fi newer audio. */
export async function sizeOfUpdate(manifest: DictManifest): Promise<string> {
  // The website with packs never takes another file with all recordings.
  const hasPacks = Platform.OS === "web" && !!manifest.audioPacks;
  const bringsAudio =
    !hasPacks &&
    (await hasInstalledAudioDb()) &&
    !(await isAudioReady(manifest)) &&
    (await isOnWifi());
  return megabytes(manifest.sizeBytes + (bringsAudio ? (manifest.audioSizeBytes ?? 0) : 0));
}

/** Until it is whole and stored, the installed one and its version stay as they are. */
export async function downloadDictionary(
  manifest: DictManifest,
  onProgress?: (progress: number) => void,
  onStatusChange?: (status: string) => void | Promise<void>,
): Promise<void> {
  const file = dictionaryToFetch(manifest);

  if (Platform.OS === "web") {
    await downloadWeb({ ...manifest, ...file }, onProgress, onStatusChange);
  } else {
    await installDbFile({
      label: "Dictionary",
      ...file,
      filename: DB_NAME,
      onProgress,
    });
  }
  await dropFullDictionary();
  await setLocalVersion(manifest.version);
}

export async function downloadFullDictionary(
  manifest: DictManifest,
  onProgress?: (progress: number) => void,
  onStatusChange?: (status: string) => void | Promise<void>,
): Promise<void> {
  if (Platform.OS === "web") {
    // Web: overwrite the same IDB key — DBs are independent in-memory copies
    await downloadWeb(manifest, onProgress, onStatusChange);
  } else {
    // Native: download to a separate file so we can open it without closing
    // the mini DB (closeAsync on an in-use DB causes native SIGSEGV)
    await installDbFile({
      label: "Full dictionary",
      url: manifest.url,
      sizeBytes: manifest.sizeBytes,
      filename: FULL_DB_NAME,
      onProgress,
      check: (filename) => prepareFullDictionary(filename, manifest.version),
    });
  }
}

/** Brings it up to date, as no later launch would: the app's stored version is the mini file's. */
async function prepareFullDictionary(filename: string, version: number): Promise<void> {
  const db = await openDbFile(filename);
  try {
    await runClientDictMigrations(db, version, DICT_VERSION);
    await db.getFirstAsync("SELECT id FROM entries LIMIT 1");
    // Only this one file takes the place of the installed one.
    await db.execAsync("PRAGMA wal_checkpoint(TRUNCATE)");
  } catch (err) {
    console.warn("[DB] The full dictionary does not open:", err);
    throw /malformed|not a database/.test(String(err)) ? new NotWholeError() : err;
  } finally {
    await db.closeAsync();
  }
}

/**
 * The full dictionary in the place of whichever is installed. That one stays until the new one is
 * whole and opens, so that nobody has fewer words than before, wherever this breaks off.
 */
export async function downloadUpdate(
  manifest: DictManifest,
  onProgress?: (progress: number) => void,
  onStatusChange?: (status: string) => void | Promise<void>,
): Promise<void> {
  await downloadFullDictionary(manifest, onProgress, onStatusChange);
  await setDictFull();
  await setLocalVersion(manifest.version);
}

/** Clean up data left behind by previous broken download formats. */
async function clearStaleWebData(oldFormat: number): Promise<void> {
  if (Platform.OS !== "web") return;
  try {
    // Format v1 wrote raw file to OPFS root
    if (oldFormat <= 1) {
      const root = await navigator.storage.getDirectory();
      try {
        await root.removeEntry(DB_NAME);
      } catch {}
    }
    // Format v2 may have imported into wa-sqlite VFS
    if (oldFormat <= 2) {
      try {
        const SQLite = require("expo-sqlite");
        await SQLite.deleteDatabaseAsync(DB_NAME);
      } catch {}
    }
    // Not the other files, which do not depend on the dictionary's version.
    try {
      await changeStored((store) => {
        store.delete(IDB_KEY);
        store.delete(IDBKeyRange.bound(`${IDB_KEY}:`, `${IDB_KEY}:\uffff`));
      });
    } catch {}
  } catch (err) {
    console.warn("[DB] Error cleaning stale data:", err);
  }
}

/** A download from which nothing more comes would otherwise stay on the screen for ever. */
const STALL_LIMIT_MS = 30_000;

async function fetchBody(
  label: string,
  url: string,
  onBytes: (count: number) => void,
): Promise<Uint8Array[]> {
  const request = new AbortController();
  const orStall = <T>(step: Promise<T>) =>
    withLimit(step, STALL_LIMIT_MS, () => request.abort()).catch((err) => {
      throw brokenOff(err);
    });

  const res = await askAgainIfRefused(async () => {
    const answer = await orStall(fetch(url, { signal: request.signal }));
    if (isRefusal(answer.status)) throw new RefusedError(answer.headers.get("retry-after"));
    return answer;
  });
  if (!res.ok) throw new Error(`${label} download failed with status ${res.status}`);
  const reader = res.body?.getReader();
  if (!reader) throw new Error("ReadableStream not supported");

  const chunks: Uint8Array[] = [];
  while (true) {
    const { done, value } = await orStall(reader.read());
    if (done) return chunks;
    chunks.push(value);
    onBytes(value.length);
  }
}

const sizeOf = (chunks: Uint8Array[]) => chunks.reduce((sum, { length }) => sum + length, 0);

/** By label, the parts that arrived of a file whose download broke off. The next try goes on there. */
const arrivedParts = new Map<string, { url: string; parts: Uint8Array[][] }>();

async function fetchChunks(
  label: string,
  url: string,
  sizeBytes: number,
  onProgress?: (progress: number) => void,
): Promise<Uint8Array[]> {
  let received = 0;
  const onBytes = (count: number) => {
    received += count;
    onProgress?.(sizeBytes > 0 ? Math.min(1, received / sizeBytes) : 0);
  };
  const parts = partsOf(url, sizeBytes);
  if (!parts) return fetchBody(label, url, onBytes);

  const before = arrivedParts.get(label);
  // A list of its own, as an earlier try can still be under way in a tree that was replaced.
  const arrived = before?.url === url ? [...before.parts] : [];
  arrivedParts.set(label, { url, parts: arrived });
  onBytes(sizeOf(arrived.flat()));
  for (const part of parts.slice(arrived.length)) {
    const chunks = await fetchBody(label, part.url, onBytes);
    if (sizeOf(chunks) !== part.sizeBytes) throw new NotWholeError();
    arrived.push(chunks);
  }
  arrivedParts.delete(label);
  return arrived.flat();
}

async function downloadWeb(
  manifest: DictManifest,
  onProgress?: (progress: number) => void,
  onStatusChange?: (status: string) => void | Promise<void>,
): Promise<void> {
  // 1. Download with progress tracking
  const chunks = await fetchChunks("Dictionary", manifest.url, manifest.sizeBytes, onProgress);

  // 2. Store raw SQLite bytes in IndexedDB (chunked to avoid value-size limits)
  await onStatusChange?.("saving");
  await storeDbBytes(chunks);
}

const IDB_NAME = "dict-store";
const IDB_STORE = "db";
const IDB_KEY = "dictionary";
const CHUNK_SIZE = 64 * 1024 * 1024; // 64 MB per chunk (well under IDB limits)

function openIdb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(IDB_STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/** Runs `change` in one transaction, which takes effect as a whole or not at all. */
async function changeStored(change: (store: IDBObjectStore) => void): Promise<void> {
  const db = await openIdb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, "readwrite");
      tx.oncomplete = () => resolve();
      // Not `onerror`, which comes first and does not have the reason yet.
      tx.onabort = () => reject(tx.error ?? new Error("Transaction aborted"));
      try {
        change(tx.objectStore(IDB_STORE));
      } catch (err) {
        // Else what it did before it threw, as for want of memory, would be stored.
        reject(err);
        tx.abort();
      }
    });
  } finally {
    db.close();
  }
}

/** Stores a downloaded DB, in chunks that stay under IDB value-size limits. */
async function storeDbBytes(parts: Uint8Array[], keyPrefix: string = IDB_KEY): Promise<void> {
  try {
    const data = new Uint8Array(parts.reduce((total, part) => total + part.byteLength, 0));
    let offset = 0;
    for (const part of parts) {
      data.set(part, offset);
      offset += part.byteLength;
    }
    requireWholeDatabase(data, data.byteLength);
    const numChunks = Math.ceil(data.byteLength / CHUNK_SIZE);
    console.log(`[DB] Storing ${data.byteLength} bytes (${keyPrefix}) in ${numChunks} chunks...`);
    noteFileWork(`storing ${keyPrefix}, ${data.byteLength} bytes`);

    await changeStored((store) => {
      // Delete old single-value key if it exists (migration from pre-chunk format)
      store.delete(keyPrefix);

      // Write metadata
      store.put({ numChunks, totalBytes: data.byteLength }, `${keyPrefix}:meta`);

      // Write each chunk
      for (let i = 0; i < numChunks; i++) {
        const start = i * CHUNK_SIZE;
        const end = Math.min(start + CHUNK_SIZE, data.byteLength);
        store.put(data.slice(start, end), `${keyPrefix}:chunk:${i}`);
      }
    });
    noteFileWork(`stored ${keyPrefix}`);
  } catch (err) {
    throw err instanceof NotWholeError ? err : new NotStoredError(err);
  }
}

/**
 * The stored file in one piece. In one transaction, or a window that stores a newer one meanwhile
 * would leave this one with pieces of both.
 */
async function loadDbBytes(keyPrefix: string = IDB_KEY): Promise<Uint8Array | null> {
  const db = await openIdb();
  try {
    return await new Promise<Uint8Array | null>((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, "readonly");
      tx.onabort = () => reject(tx.error ?? new Error("Transaction aborted"));
      const store = tx.objectStore(IDB_STORE);
      const read = <T>(key: string, take: (value: T | undefined) => void) => {
        const req = store.get(key);
        req.onerror = () => reject(req.error);
        req.onsuccess = () => {
          try {
            take(req.result);
          } catch (err) {
            // Such as no memory for the whole file, which the transaction would not tell.
            reject(err);
          }
        };
      };

      read<{ numChunks: number; totalBytes: number }>(`${keyPrefix}:meta`, (meta) => {
        // Before files were stored in chunks they had no such record.
        if (!meta?.numChunks) {
          return read<Uint8Array>(keyPrefix, (data) => resolve(data ?? null));
        }
        const result = new Uint8Array(meta.totalBytes);
        // One after the other, as all at once would be in memory twice.
        const readChunk = (i: number, offset: number) =>
          read<Uint8Array>(`${keyPrefix}:chunk:${i}`, (chunk) => {
            if (!chunk) return resolve(null);
            result.set(chunk, offset);
            if (i + 1 === meta.numChunks) return resolve(result);
            readChunk(i + 1, offset + chunk.byteLength);
          });
        readChunk(0, 0);
      });
    });
  } finally {
    db.close();
  }
}

/** Deserialize raw SQLite bytes into an in-memory database. */
async function deserializeWebDb(
  data: Uint8Array,
  label: string,
): Promise<import("expo-sqlite").SQLiteDatabase> {
  // Patch WAL → rollback journal for memdb VFS compatibility.
  // SQLite header bytes 18-19: 1=rollback, 2=WAL.
  // The memdb VFS used by deserializeDatabaseAsync lacks SHM support
  // required for WAL mode, causing SQLITE_CANTOPEN on any operation.
  if (data[18] === 2) {
    console.log(`[DB] Patching WAL mode → rollback journal for ${label}`);
    data[18] = 1;
    data[19] = 1;
  }

  console.log(`[DB] Deserializing ${label}:`, data.byteLength, "bytes...");
  const SQLite = require("expo-sqlite");
  const sqlDb: import("expo-sqlite").SQLiteDatabase = await SQLite.deserializeDatabaseAsync(data);
  // Force in-memory journal and temp storage to avoid AccessHandlePoolVFS issues
  await sqlDb.execAsync("PRAGMA journal_mode = MEMORY");
  await sqlDb.execAsync("PRAGMA temp_store = MEMORY");
  // Validate the deserialized database works with the prepare/step code path
  const test = await sqlDb.getFirstAsync<{ cnt: number }>(
    "SELECT count(*) as cnt FROM sqlite_master",
  );
  console.log(`[DB] Deserialized ${label} OK, tables:`, test?.cnt);
  return sqlDb;
}

/** Every database shares one worker, so even an in-memory one needs the lock. */
async function openStoredWebDb(
  keyPrefix: string,
  label: string,
): Promise<import("expo-sqlite").SQLiteDatabase | null> {
  const handedOver = watchHandOver();
  await ensureLockAvailable();
  const data = await loadDbBytes(keyPrefix);
  if (!data) return null;
  noteFileWork(`read ${keyPrefix}, ${data.byteLength} bytes`);
  // Opening now would take the lock back from the window it was handed to.
  if (handedOver()) throw new DatabaseElsewhereError();
  const db = await deserializeWebDb(data, label).catch((err) => {
    logDamage(keyPrefix, err);
    throw err;
  });
  if (handedOver()) throw new DatabaseElsewhereError();
  return db;
}

/** Load raw bytes and return an in-memory SQLiteDatabase, or null. */
export async function loadWebDictDb(): Promise<import("expo-sqlite").SQLiteDatabase | null> {
  return openStoredWebDb(IDB_KEY, "dict");
}

/** Without reading them, as this is asked on every return to the tab. */
async function webDbBytesExist(keyPrefix: string = IDB_KEY): Promise<boolean> {
  const db = await openIdb();
  const read = <T>(key: string) =>
    new Promise<T | undefined>((resolve, reject) => {
      const req = db.transaction(IDB_STORE, "readonly").objectStore(IDB_STORE).get(key);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  try {
    const meta = await read<{ totalBytes: number }>(`${keyPrefix}:meta`);
    // Before files were stored in chunks they had no such record.
    return meta ? meta.totalBytes > 0 : !!(await read<Uint8Array>(keyPrefix))?.byteLength;
  } finally {
    db.close();
  }
}

/** Not if it is empty, as SQLite leaves one that it was to open and did not find. */
async function nativeDbFileExists(filename: string): Promise<boolean> {
  const FileSystem = await import("expo-file-system/legacy");
  const path = `${FileSystem.documentDirectory}SQLite/${filename}`;
  await finishInstall(filename).catch((err) =>
    console.warn(`[DB] Could not put the new ${filename} in its place:`, err),
  );
  const info = await FileSystem.getInfoAsync(path);
  return info.exists && info.size > 0;
}

async function hasStoredDbPayload(
  storageKey: string | undefined,
  filename: string,
): Promise<boolean> {
  if (Platform.OS === "web") {
    return webDbBytesExist(storageKey);
  }
  return nativeDbFileExists(filename);
}

// ─── Files that turned out to be damaged ───

type OptionalFile = "audio" | keyof typeof PARTS;
const damagedKey = (file: OptionalFile) => `${file}-db-damaged`;
/** Which published version was fetched in the place of a damaged one. */
const refetchedKey = (file: OptionalFile) => `${file}-db-refetched`;

/** It stays in use, as most of it can still be read, until the next run has fetched it anew. */
export const noteDamaged = (file: OptionalFile) => AsyncStorage.setItem(damagedKey(file), "true");

/** Once for a version: one that arrives damaged again is so where it is published, or in storage. */
export const isToFetchAnew = async (file: OptionalFile, version: number): Promise<boolean> =>
  (await AsyncStorage.getItem(damagedKey(file))) !== null &&
  (await AsyncStorage.getItem(refetchedKey(file))) !== String(version);

/** After `version` was fetched, and once nothing reads the damaged file any more. */
export async function noteFetchedAnew(file: OptionalFile, version: number): Promise<void> {
  if (!(await isToFetchAnew(file, version))) return;
  await AsyncStorage.setItem(refetchedKey(file), String(version));
  await AsyncStorage.removeItem(damagedKey(file));
}

/** For the user, who wants it tried once more. */
export const allowFetchingAnew = () =>
  AsyncStorage.multiRemove(OPTIONAL_KEYS.map((file) => refetchedKey(file)));

// ─── Audio DB support ───

export async function getAudioVersion(): Promise<number | null> {
  const v = await AsyncStorage.getItem(AUDIO_VERSION_KEY);
  if (v !== null) return parseInt(v, 10);
  const old = await AsyncStorage.getItem(OLD_AUDIO_VERSION_KEY);
  return old === null ? null : Math.min(parseInt(old, 10), FIRST_AUDIO_VERSION);
}

export const publishedAudio = (manifest: DictManifest) =>
  manifest.audioVersion ?? FIRST_AUDIO_VERSION;

export async function isAudioReady(manifest: DictManifest): Promise<boolean> {
  const installed = await getAudioVersion();
  if (installed === null || installed < publishedAudio(manifest)) return false;
  if (await isToFetchAnew("audio", publishedAudio(manifest))) return false;
  return hasStoredDbPayload("dictionary-audio", AUDIO_DB_NAME);
}

export async function hasInstalledAudioDb(): Promise<boolean> {
  if ((await getAudioVersion()) === null) return false;
  return hasStoredDbPayload("dictionary-audio", AUDIO_DB_NAME);
}

export async function downloadAudio(
  manifest: DictManifest,
  onProgress?: (progress: number) => void,
): Promise<void> {
  const audioUrl = manifest.audioUrl;
  if (!audioUrl) throw new Error("No audio URL in manifest");

  if (Platform.OS === "web") {
    const chunks = await fetchChunks("Audio", audioUrl, manifest.audioSizeBytes ?? 0, onProgress);
    await storeDbBytes(chunks, "dictionary-audio");
  } else {
    await installDbFile({
      label: "Audio",
      url: audioUrl,
      sizeBytes: manifest.audioSizeBytes,
      filename: AUDIO_DB_NAME,
      onProgress,
    });
  }

  await AsyncStorage.setItem(AUDIO_VERSION_KEY, String(publishedAudio(manifest)));
}

/** Load audio DB bytes from IndexedDB and return an in-memory SQLiteDatabase. */
export async function loadWebAudioDb(): Promise<import("expo-sqlite").SQLiteDatabase | null> {
  return openStoredWebDb("dictionary-audio", "audio");
}

/** Also one that has lost its version or does not open, which takes as much room. */
export const hasStoredAudio = async (): Promise<boolean> =>
  Platform.OS === "web" && webDbBytesExist("dictionary-audio");

/** The file with all recordings, on the website. If that fails, it stays as it was. */
export async function removeAudio(): Promise<void> {
  await changeStored((store) => {
    store.delete("dictionary-audio");
    store.delete(IDBKeyRange.bound("dictionary-audio:", "dictionary-audio:\uffff"));
  });
  await AsyncStorage.multiRemove([AUDIO_VERSION_KEY, OLD_AUDIO_VERSION_KEY]);
}

// ─── The recordings in packs, on the website ───

const PACK_KEY = "audio-pack:";

/** Those of the last visit too, as what was played works without a connection. */
export async function knownAudioPacks(): Promise<AudioPacks | null> {
  if (Platform.OS !== "web") return null;
  const known = await AsyncStorage.getItem(AUDIO_PACKS_KEY);
  return known ? JSON.parse(known) : null;
}

/** Other recordings have another address, and those that were kept would never be asked for. */
export async function rememberAudioPacks(packs: AudioPacks | null): Promise<void> {
  const before = await knownAudioPacks();
  if (before?.url === packs?.url) return;
  if (packs) await AsyncStorage.setItem(AUDIO_PACKS_KEY, JSON.stringify(packs));
  else await AsyncStorage.removeItem(AUDIO_PACKS_KEY);
  if (before)
    await changeStored((store) => store.delete(IDBKeyRange.bound(PACK_KEY, `${PACK_KEY}\uffff`)));
}

export async function storedAudioPack(address: string): Promise<ArrayBuffer | null> {
  const db = await openIdb();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, "readonly");
      const req = tx.objectStore(IDB_STORE).get(PACK_KEY + address);
      req.onsuccess = () => resolve(req.result ?? null);
      req.onerror = () => reject(req.error);
    });
  } finally {
    db.close();
  }
}

export const storeAudioPack = (address: string, pack: ArrayBuffer) =>
  changeStored((store) => store.put(pack, PACK_KEY + address));

// ─── The files with a version of their own ───

const PARTS = {
  strokes: {
    label: "Stroke order",
    versionKey: "strokes-db-version",
    storageKey: "dictionary-strokes",
    filename: "dictionary-strokes.db",
  },
  extended: {
    label: "Names and counters",
    versionKey: "ext-db-version",
    storageKey: "dictionary-extended",
    filename: "dictionary-extended.db",
  },
  course: {
    label: "Course",
    versionKey: "course-db-version",
    storageKey: "dictionary-course",
    filename: "dictionary-course.db",
  },
};

const OPTIONAL_KEYS = ["audio", ...Object.keys(PARTS)] as OptionalFile[];

function handle(file: keyof typeof PARTS) {
  const { label, versionKey, storageKey, filename } = PARTS[file];
  const isStored = async (isGood: (version: number) => boolean) => {
    const version = await AsyncStorage.getItem(versionKey);
    return version !== null && isGood(parseInt(version, 10))
      ? hasStoredDbPayload(storageKey, filename)
      : false;
  };
  return {
    isReady: async (version: number) =>
      (await isStored((installed) => installed >= version)) &&
      !(await isToFetchAnew(file, version)),
    isInstalled: () => isStored(() => true),
    /** `setVersion()` afterwards makes it count. */
    async download(
      url: string,
      sizeBytes: number,
      onProgress?: (progress: number) => void,
    ): Promise<void> {
      if (Platform.OS === "web") {
        await storeDbBytes(await fetchChunks(label, url, sizeBytes, onProgress), storageKey);
      } else {
        await installDbFile({ label, url, sizeBytes, filename, onProgress });
      }
    },
    setVersion: (version: number) => AsyncStorage.setItem(versionKey, String(version)),
    async open(): Promise<import("expo-sqlite").SQLiteDatabase> {
      if (Platform.OS !== "web") return openDbFile(filename);
      const db = await openStoredWebDb(storageKey, label);
      if (!db) throw new Error(`${label} missing`);
      return db;
    },
    /** The version first, so that what is half deleted does not count as installed. */
    async remove(): Promise<void> {
      await AsyncStorage.removeItem(versionKey);
      if (Platform.OS !== "web") return deleteDbFile(filename);
      if (!(await webDbBytesExist(storageKey))) return;
      await changeStored((store) =>
        store.delete(IDBKeyRange.bound(`${storageKey}:`, `${storageKey}:\uffff`)),
      );
    },
  };
}

export const {
  isReady: isStrokesReady,
  isInstalled: hasInstalledStrokesDb,
  download: downloadStrokesDb,
  setVersion: setStrokesVersion,
  open: openStrokesDb,
} = handle("strokes");

export const {
  isReady: isExtendedReady,
  isInstalled: hasInstalledExtendedDb,
  download: downloadExtendedDb,
  setVersion: setExtendedVersion,
  open: openExtendedDb,
} = handle("extended");

export const {
  isReady: isCourseReady,
  isInstalled: hasInstalledCourseDb,
  download: downloadCourseDb,
  setVersion: setCourseVersion,
  open: openCourseDb,
  remove: removeCourseDb,
} = handle("course");
