import React, { createContext, useContext, useEffect, useState, useCallback, useRef } from "react";
import * as SQLite from "expo-sqlite";
import { AppState, Platform } from "react-native";
import {
  isDictReady,
  isAudioReady,
  hasInstalledAudioDb,
  isDictFull,
  setDictFull,
  clearDictFull,
  fetchManifest,
  downloadDictionary,
  downloadFullDictionary,
  downloadAudio,
  checkForUpdate,
  getStoredDictVersion,
  setLocalVersion,
  determineUpdateAction,
  loadWebDictDb,
  loadWebAudioDb,
  isStrokesReady,
  hasInstalledStrokesDb,
  downloadStrokesDb,
  setStrokesVersion,
  openStrokesDb,
  type DownloadStatus,
  type DictManifest,
  type BackgroundDownloadItem,
} from "./dict-download";
import { DICT_VERSION } from "./dict-version";
import { runClientDictMigrations } from "./dict-client-migrations";
import { classifyOpenError } from "./db-errors";
import { openExtendedDb } from "./extended-db";
import {
  isExtendedReady,
  hasInstalledExtendedDb,
  downloadExtendedDb,
  setExtendedVersion,
} from "./extended-download";
import {
  DatabaseElsewhereError,
  EDIT_REFUSED_MESSAGE,
  isDatabaseElsewhere,
  onDatabaseOffered,
  onReleaseRequested,
  takeDatabase,
  watchHandOver,
} from "./web-lock";
import { alert } from "@/lib/confirm";
import { isNativeModuleAvailable } from "@/lib/native-guard";

function isOpfsLockError(err: unknown): boolean {
  const msg = String(err);
  return (
    msg.includes("createSyncAccessHandle") ||
    msg.includes("NoModificationAllowedError") ||
    msg.includes("Access Handles cannot be created") ||
    msg.includes("Invalid VFS state")
  );
}

interface DatabaseContextType {
  dictDb: SQLite.SQLiteDatabase | null;
  audioDb: SQLite.SQLiteDatabase | null;
  strokesDb: SQLite.SQLiteDatabase | null;
  extendedDb: SQLite.SQLiteDatabase | null;
  optionalDataSource: {
    audio: "manifest" | "local" | null;
    strokes: "manifest" | "local" | null;
    extended: "manifest" | "local" | null;
  };
  isReady: boolean;
  isDownloaded: boolean;
  downloadStatus: DownloadStatus;
  backgroundStatus: BackgroundDownloadItem[];
  startDownload: () => Promise<void>;
  retryManifest: () => Promise<void>;
  triggerBackgroundDownloads: () => void;
  /** Web: move the databases here from the window that has them. */
  takeDatabaseHere: () => void;
}

const DatabaseContext = createContext<DatabaseContextType>({
  dictDb: null,
  audioDb: null,
  strokesDb: null,
  extendedDb: null,
  optionalDataSource: {
    audio: null,
    strokes: null,
    extended: null,
  },
  isReady: false,
  isDownloaded: false,
  downloadStatus: { state: "checking" },
  backgroundStatus: [],
  startDownload: async () => {},
  retryManifest: async () => {},
  triggerBackgroundDownloads: () => {},
  takeDatabaseHere: () => {},
});

const DICT_OPEN_RETRY_LIMIT = 6;

export function useDatabase() {
  return useContext(DatabaseContext);
}

export function useDictDb() {
  const { dictDb } = useDatabase();
  if (!dictDb) throw new Error("Dictionary database not ready");
  return dictDb;
}

/**
 * Open the dict DB. On native, checks isDictFull() to open the full DB
 * file (dictionary-full.db) vs the mini (dictionary.db).
 */
async function openDictDb(): Promise<SQLite.SQLiteDatabase> {
  if (Platform.OS !== "web") {
    const full = await isDictFull();
    if (full) {
      try {
        return await SQLite.openDatabaseAsync("dictionary-full.db");
      } catch (err) {
        // Full DB missing or corrupt — clear flag and fall back to mini
        console.warn("[DB] Full DB open failed, falling back to mini:", err);
        await clearDictFull();
      }
    }
    return SQLite.openDatabaseAsync("dictionary.db");
  }

  const db = await loadWebDictDb();
  if (!db) throw new Error("Dictionary data missing");
  return db;
}

/** Open the audio DB (separate file with just word_audio table). */
async function openAudioDb(): Promise<SQLite.SQLiteDatabase> {
  if (Platform.OS !== "web") {
    return SQLite.openDatabaseAsync("dictionary-audio.db");
  }
  const db = await loadWebAudioDb();
  if (!db) throw new Error("Audio data missing");
  return db;
}

type OptionalFile = keyof DatabaseContextType["optionalDataSource"];
const OPEN_OPTIONAL = { audio: openAudioDb, strokes: openStrokesDb, extended: openExtendedDb };

export function DatabaseProvider({ children }: { children: React.ReactNode }) {
  const [dictDb, setDictDb] = useState<SQLite.SQLiteDatabase | null>(null);
  const [audioDb, setAudioDb] = useState<SQLite.SQLiteDatabase | null>(null);
  const [strokesDb, setStrokesDb] = useState<SQLite.SQLiteDatabase | null>(null);
  const [extendedDb, setExtendedDb] = useState<SQLite.SQLiteDatabase | null>(null);
  const [optionalDataSource, setOptionalDataSource] = useState<
    DatabaseContextType["optionalDataSource"]
  >({
    audio: null,
    strokes: null,
    extended: null,
  });
  const [isReady, setIsReady] = useState(false);
  const [isDownloaded, setIsDownloaded] = useState(false);
  const [downloadStatus, setDownloadStatus] = useState<DownloadStatus>({
    state: "checking",
  });
  const [backgroundStatus, setBackgroundStatus] = useState<BackgroundDownloadItem[]>([]);
  const [manifest, setManifest] = useState<DictManifest | null>(null);
  const dictDbRef = useRef<SQLite.SQLiteDatabase | null>(null);
  /** The init that is opening the file, or did, until it fails or hands it over. */
  const dictOpenRef = useRef<object | null>(null);
  /** The open of each installed file. Dropped when that file is replaced or its handle closed. */
  const optionalOpensRef = useRef<Partial<Record<OptionalFile, Promise<SQLite.SQLiteDatabase>>>>(
    {},
  );
  const openRetryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const openRetryAttempt = useRef(0);

  // Helper to update a single background item
  const updateBgItem = useCallback((key: string, updates: Partial<BackgroundDownloadItem>) => {
    setBackgroundStatus((prev) =>
      prev.map((item) => (item.key === key ? { ...item, ...updates } : item)),
    );
  }, []);

  /**
   * On web an open is a copy of the whole file in a memory of 2 GB, and pages read again
   * for every new handle, so everyone who wants a file shares one open of it. False when
   * the file was replaced or closed meanwhile.
   */
  const ensureOptionalDb = useCallback(async (file: OptionalFile) => {
    const opening = (optionalOpensRef.current[file] ??= OPEN_OPTIONAL[file]());
    try {
      const db = await opening;
      if (optionalOpensRef.current[file] !== opening) return false;
      if (file === "audio") setAudioDb(db);
      else if (file === "strokes") setStrokesDb(db);
      else setExtendedDb(db);
      return true;
    } catch (err) {
      if (optionalOpensRef.current[file] === opening) delete optionalOpensRef.current[file];
      throw err;
    }
  }, []);

  // Background data init — full dict upgrade + audio + extended DB
  const initBackgroundData = useCallback(
    async (m?: DictManifest) => {
      const plannedItems: BackgroundDownloadItem[] = [];
      const strokesManifest = m?.strokes;
      const extManifest = m?.extended;

      // Full dict upgrade (highest priority — unlocks all entries)
      const isFull = await isDictFull();
      if (!isFull && m?.url) {
        plannedItems.push({
          key: "full-dict",
          label: "Full dictionary",
          state: "pending",
          progress: 0,
        });
      }
      // Then existing items — audio, strokes, extended
      if (m?.audioUrl) {
        plannedItems.push({ key: "audio", label: "Audio", state: "pending", progress: 0 });
      }
      if (strokesManifest) {
        plannedItems.push({ key: "strokes", label: "Stroke data", state: "pending", progress: 0 });
      }
      if (extManifest) {
        plannedItems.push({
          key: "extended",
          label: "Extended data",
          state: "pending",
          progress: 0,
        });
      }
      if (plannedItems.length === 0) {
        setBackgroundStatus([]);
        return;
      }

      // WiFi check — skip large background downloads on cellular
      let onWifi = true;
      if (Platform.OS !== "web" && isNativeModuleAvailable("ExpoNetwork")) {
        try {
          const Network = require("expo-network");
          const state = await Network.getNetworkStateAsync();
          onWifi = state.type === Network.NetworkStateType.WIFI;
          if (!onWifi) {
            console.log("[DB] Not on WiFi, skipping background downloads");
            setBackgroundStatus(plannedItems.map((item) => ({ ...item, state: "deferred" })));
            return;
          }
        } catch {
          // Module check passed but call failed — assume WiFi
        }
      }

      setBackgroundStatus(plannedItems);

      // Full dictionary upgrade (replaces mini DB)
      if (!isFull && m?.url) {
        try {
          updateBgItem("full-dict", { state: "downloading" });
          console.log("[DB] Downloading full dictionary in background...");

          await downloadFullDictionary(m, (progress) => {
            updateBgItem("full-dict", { state: "downloading", progress });
          });

          // Mark as full before opening so openDictDb() picks the right file
          await setDictFull();

          // Open the full DB as a new handle (dictionary-full.db on native,
          // fresh in-memory copy on web). The old mini handle is never closed
          // to avoid native SIGSEGV from closeAsync during in-flight queries.
          // It leaks ~32MB for this session only; next launch opens one DB.
          const newDb = await openDictDb();
          dictDbRef.current = newDb;
          setDictDb(newDb);

          updateBgItem("full-dict", { state: "ready", progress: 1 });
          console.log("[DB] Full dictionary ready");
        } catch (err) {
          console.warn("[DB] Full dict download failed (non-blocking):", err);
          updateBgItem("full-dict", { state: "error", progress: 0 });
        }
      }

      // Audio download first (smaller, immediately useful)
      try {
        const audioReady = await isAudioReady();
        if (!audioReady) {
          if (m?.audioUrl) {
            updateBgItem("audio", { state: "downloading" });
            console.log("[DB] Downloading audio DB in background...");
            await downloadAudio(m, (progress) => {
              updateBgItem("audio", { state: "downloading", progress });
            });
            // Whatever is open predates the file just written.
            delete optionalOpensRef.current.audio;
          } else {
            updateBgItem("audio", { state: "ready", progress: 1 });
          }
        }
        if (await ensureOptionalDb("audio")) {
          setOptionalDataSource((prev) => ({ ...prev, audio: "manifest" }));
          updateBgItem("audio", { state: "ready", progress: 1 });
          console.log("[DB] Audio DB ready");
        }
      } catch (err) {
        console.warn("[DB] Audio init failed (non-blocking):", err);
        updateBgItem("audio", { state: "error", progress: 0 });
      }

      // Strokes DB download — kanji stroke order paths
      if (strokesManifest?.url) {
        try {
          const strokeReady = await isStrokesReady(strokesManifest.version);
          if (!strokeReady) {
            updateBgItem("strokes", { state: "downloading" });
            console.log("[DB] Downloading strokes DB in background...");
            await downloadStrokesDb(strokesManifest.url, strokesManifest.sizeBytes, (progress) => {
              updateBgItem("strokes", { state: "downloading", progress });
            });
            await setStrokesVersion(strokesManifest.version);
            delete optionalOpensRef.current.strokes;
          }

          if (await ensureOptionalDb("strokes")) {
            setOptionalDataSource((prev) => ({ ...prev, strokes: "manifest" }));
            updateBgItem("strokes", { state: "ready", progress: 1 });
            console.log("[DB] Strokes DB ready");
          }
        } catch (err) {
          console.warn("[DB] Strokes DB init failed (non-blocking):", err);
          updateBgItem("strokes", { state: "error", progress: 0 });
        }
      }

      // Extended DB download — pre-built .db file, just download and open
      if (extManifest?.url) {
        try {
          const extReady = await isExtendedReady(extManifest.version);
          if (!extReady) {
            updateBgItem("extended", { state: "downloading" });
            console.log("[DB] Downloading extended DB in background...");
            await downloadExtendedDb(extManifest.url, extManifest.sizeBytes, (progress) => {
              updateBgItem("extended", { state: "downloading", progress });
            });
            await setExtendedVersion(extManifest.version);
            delete optionalOpensRef.current.extended;
          }

          if (await ensureOptionalDb("extended")) {
            setOptionalDataSource((prev) => ({ ...prev, extended: "manifest" }));
            updateBgItem("extended", { state: "ready", progress: 1 });
            console.log("[DB] Extended DB ready");
          }
        } catch (err) {
          console.warn("[DB] Extended DB init failed (non-blocking):", err);
          updateBgItem("extended", { state: "error", progress: 0 });
        }
      }
    },
    [ensureOptionalDb, updateBgItem],
  );

  const initInstalledOptionalData = useCallback(async () => {
    const items: BackgroundDownloadItem[] = [];

    if (await hasInstalledAudioDb()) {
      items.push({ key: "audio", label: "Audio", state: "pending", progress: 0 });
      try {
        if (await ensureOptionalDb("audio")) {
          setOptionalDataSource((prev) => ({ ...prev, audio: prev.audio ?? "local" }));
        }
        items[items.length - 1] = { ...items[items.length - 1], state: "ready", progress: 1 };
        console.log("[DB] Audio DB ready from local install");
      } catch (err) {
        items[items.length - 1] = { ...items[items.length - 1], state: "error", progress: 0 };
        console.warn("[DB] Audio DB open failed from local install:", err);
      }
    }

    if (await hasInstalledStrokesDb()) {
      items.push({ key: "strokes", label: "Stroke data", state: "pending", progress: 0 });
      try {
        if (await ensureOptionalDb("strokes")) {
          setOptionalDataSource((prev) => ({ ...prev, strokes: prev.strokes ?? "local" }));
        }
        items[items.length - 1] = { ...items[items.length - 1], state: "ready", progress: 1 };
        console.log("[DB] Strokes DB ready from local install");
      } catch (err) {
        items[items.length - 1] = { ...items[items.length - 1], state: "error", progress: 0 };
        console.warn("[DB] Strokes DB open failed from local install:", err);
      }
    }

    if (await hasInstalledExtendedDb()) {
      items.push({ key: "extended", label: "Extended data", state: "pending", progress: 0 });
      try {
        if (await ensureOptionalDb("extended")) {
          setOptionalDataSource((prev) => ({ ...prev, extended: prev.extended ?? "local" }));
        }
        items[items.length - 1] = { ...items[items.length - 1], state: "ready", progress: 1 };
        console.log("[DB] Extended DB ready from local install");
      } catch (err) {
        items[items.length - 1] = { ...items[items.length - 1], state: "error", progress: 0 };
        console.warn("[DB] Extended DB open failed from local install:", err);
      }
    }

    if (items.length > 0) {
      setBackgroundStatus((prev) => {
        const preserved = prev.filter((item) => !items.some((next) => next.key === item.key));
        return [...preserved, ...items];
      });
    }
  }, [ensureOptionalDb]);

  // Background downloads are deferred until sync completes (or is disabled).
  // SyncProvider calls triggerBackgroundDownloads() after initial sync attempt.
  const manifestForBg = useRef<DictManifest | undefined>(undefined);
  const bgInitStarted = useRef(false);
  const bgInitRequested = useRef(false);
  /** Stays, while a request is used up by the start that answers it. */
  const bgInitEverRequested = useRef(false);

  const maybeStartBackgroundDownloads = useCallback(() => {
    if (!bgInitRequested.current || bgInitStarted.current || !manifestForBg.current) return;
    // An open still under way would put its dictionary over a full one downloaded first.
    if (!dictDbRef.current) return;
    // Used up, so that an init which ends later does not start them a second time.
    bgInitRequested.current = false;
    bgInitStarted.current = true;
    initBackgroundData(manifestForBg.current).finally(() => {
      // Reset so next visibility reacquire can re-trigger if needed
      bgInitStarted.current = false;
    });
  }, [initBackgroundData]);

  const retryBackgroundDownloads = useCallback(() => {
    // Allow re-trigger on each app launch / visibility reacquire —
    // background downloads (including full dict) must retry if interrupted.
    bgInitEverRequested.current = true;
    bgInitRequested.current = true;
    maybeStartBackgroundDownloads();
  }, [maybeStartBackgroundDownloads]);

  // Each account's SyncProvider asks. These files are no account's, and one more
  // run would open them all again, so only the first counts.
  const triggerBackgroundDownloads = useCallback(() => {
    if (!bgInitEverRequested.current) retryBackgroundDownloads();
  }, [retryBackgroundDownloads]);

  const cancelOpenRetry = useCallback(() => {
    if (openRetryTimer.current) {
      clearTimeout(openRetryTimer.current);
      openRetryTimer.current = null;
    }
    openRetryAttempt.current = 0;
  }, []);

  // Full init sequence — used on mount and on visibility reacquire
  const runInit = useCallback(async () => {
    const opening = {};
    let claimed = false;
    // Handed over while it was opening. The SQLite worker takes one message at a time, so the
    // hand-over, sent after the open, closes that copy with everything else.
    const lostClaim = () => claimed && dictOpenRef.current !== opening;
    // An init that waited for the manifest may find that a later one did not have to.
    // It leaves its manifest, which the other may have failed to get.
    const claimOpening = (fetched?: DictManifest) => {
      if (dictDbRef.current || dictOpenRef.current) {
        if (fetched) manifestForBg.current = fetched;
        if (dictDbRef.current) maybeStartBackgroundDownloads();
        return false;
      }
      dictOpenRef.current = opening;
      claimed = true;
      return true;
    };
    const openClaimed = async () => {
      const db = await openDictDb();
      if (lostClaim()) throw new DatabaseElsewhereError();
      return db;
    };
    try {
      const ready = await isDictReady();

      if (ready) {
        // Check for updates before opening the DB
        let fetchedManifest: DictManifest | undefined;
        try {
          const m = await fetchManifest();
          fetchedManifest = m;
          const hasUpdate = await checkForUpdate(m);
          if (hasUpdate) {
            // Block on update — gate will show download UI
            setManifest(m);
            setIsDownloaded(false);
            setDownloadStatus({ state: "needs-download", manifest: m, isUpdate: true });
            setIsReady(true);
            return;
          }
        } catch (e) {
          // A failed manifest fetch silently strands the app on its cached DBs —
          // no background tier upgrades (strokes/extended). Name the usual dev
          // cause loudly so this isn't rediscovered from scratch (see README
          // "Dev Server": web dev needs `yarn serve:dev` on :3001).
          console.warn(
            "[DB] Manifest fetch failed — using cached DBs, skipping background data upgrades. " +
              "On web dev this usually means `yarn serve:dev` (localhost:3001) isn't running.",
            e,
          );
        }

        if (!claimOpening(fetchedManifest)) return;
        const db = await openClaimed();
        openRetryAttempt.current = 0;
        dictDbRef.current = db;
        maybeStartBackgroundDownloads();
        setDictDb(db);
        setIsDownloaded(true);
        setDownloadStatus({ state: "ready" });
        setIsReady(true);

        await initInstalledOptionalData();

        // Deferred — SyncProvider calls triggerBackgroundDownloads() after sync
        manifestForBg.current = fetchedManifest ?? manifestForBg.current;
        maybeStartBackgroundDownloads();
      } else {
        // Dict is not at DICT_VERSION — check if we can apply client migrations
        const localVersion = await getStoredDictVersion();
        let fetchedManifest: DictManifest | undefined;
        try {
          const m = await fetchManifest();
          fetchedManifest = m;
          setManifest(m);
        } catch (err) {
          // Offline — if we have a local DB that needs migrations, we can
          // still run them without the manifest
          if (localVersion !== null) {
            fetchedManifest = undefined;
          } else {
            console.error("[DB] Manifest fetch error:", err);
            const detail = err instanceof Error ? err.message : String(err);
            setIsReady(true);
            setDownloadStatus({
              state: "error",
              message: `Could not reach dictionary server: ${detail}`,
            });
            return;
          }
        }

        // Determine action: full download or client migration?
        const action = fetchedManifest
          ? determineUpdateAction(localVersion, fetchedManifest)
          : localVersion !== null && localVersion < DICT_VERSION
            ? ({
                type: "client-migration",
                fromVersion: localVersion,
                toVersion: DICT_VERSION,
              } as const)
            : ({ type: "none" } as const);

        if (action.type === "client-migration") {
          // Open DB, run lightweight client migrations, update version
          if (!claimOpening(fetchedManifest)) return;
          setDownloadStatus({ state: "preparing" });
          console.log(
            `[DB] Running client migrations: v${action.fromVersion} → v${action.toVersion}`,
          );

          const db = await openClaimed();
          const finalVersion = await runClientDictMigrations(
            db,
            action.fromVersion,
            action.toVersion,
            { inMemory: Platform.OS === "web" },
          );

          // Web does NOT persist the migrated dict, and the stored version
          // stays at the base so these run again next boot. The dict lives in
          // IndexedDB as bytes and is deserialized into the wasm heap on every
          // load, so persisting means serializing the whole file back out —
          // and `sqlite3_serialize` mallocs a second full copy beside the
          // resident one, which traps a 120 MB dict with "memory access out of
          // bounds". Re-applying the in-memory-safe migrations is milliseconds
          // against a 120 MB write; `inMemory` is what keeps the rest, which
          // would have to grow the image, from running at all.
          await setLocalVersion(Platform.OS === "web" ? action.fromVersion : finalVersion);
          if (lostClaim()) return;

          openRetryAttempt.current = 0;
          dictDbRef.current = db;
          maybeStartBackgroundDownloads();
          setDictDb(db);
          setIsDownloaded(true);
          setDownloadStatus({ state: "ready" });
          setIsReady(true);

          await initInstalledOptionalData();

          // Deferred — SyncProvider calls triggerBackgroundDownloads() after sync
          manifestForBg.current = fetchedManifest ?? manifestForBg.current;
          maybeStartBackgroundDownloads();
        } else if (action.type === "full-download") {
          setIsReady(true);
          setDownloadStatus({ state: "needs-download", manifest: action.manifest });
        } else {
          // action.type === "none" — should not normally reach here,
          // but handle gracefully by opening the DB
          if (!claimOpening(fetchedManifest)) return;
          const db = await openClaimed();
          openRetryAttempt.current = 0;
          dictDbRef.current = db;
          maybeStartBackgroundDownloads();
          setDictDb(db);
          setIsDownloaded(true);
          setDownloadStatus({ state: "ready" });
          setIsReady(true);
          await initInstalledOptionalData();
          manifestForBg.current = fetchedManifest ?? manifestForBg.current;
          maybeStartBackgroundDownloads();
        }
      }
    } catch (err) {
      if (lostClaim() || err instanceof DatabaseElsewhereError) return;
      if (dictDbRef.current || (dictOpenRef.current && !claimed)) {
        console.error("[DB] Init error beside a dictionary that is open:", err);
        return;
      }
      const attempt = openRetryAttempt.current;
      const kind = classifyOpenError(err);
      if (
        Platform.OS === "web" &&
        (kind === "lock" || kind === "io") &&
        attempt < DICT_OPEN_RETRY_LIMIT
      ) {
        const delay = Math.min(2000, 250 * 2 ** attempt);
        console.warn(
          `[DB] OPFS ${kind} on dict open — retry ${attempt + 1}/${DICT_OPEN_RETRY_LIMIT} in ${delay}ms:`,
          String(err),
        );
        setIsReady(true);
        if (openRetryTimer.current) {
          clearTimeout(openRetryTimer.current);
          openRetryTimer.current = null;
        }
        openRetryAttempt.current = attempt + 1;
        openRetryTimer.current = setTimeout(() => {
          openRetryTimer.current = null;
          runInit();
        }, delay);
        return;
      }

      console.error("[DB] Init error:", err);
      setIsReady(true);
      setDownloadStatus({
        state: "error",
        message:
          kind === "lock" || kind === "io"
            ? "opfs-lock"
            : err instanceof Error
              ? err.message
              : "Failed to initialize",
      });
    } finally {
      // Kept once the dictionary is open, so that a later failure still knows of a hand-over.
      if (dictOpenRef.current === opening && !dictDbRef.current) dictOpenRef.current = null;
    }
  }, [initInstalledOptionalData, maybeStartBackgroundDownloads]);

  /** True if an edit was refused while another window had the databases. */
  const takeAndReopen = useCallback(() => {
    const editRefused = takeDatabase();
    if (!dictDbRef.current && !dictOpenRef.current) {
      console.log("[DB] Reacquiring dict DB...");
      cancelOpenRetry();
      runInit();
    }
    return editRefused;
  }, [cancelOpenRetry, runInit]);

  // The screen this is pressed on has already told of a refused edit.
  const takeDatabaseHere = useCallback(() => void takeAndReopen(), [takeAndReopen]);

  useEffect(() => {
    runInit();

    if (Platform.OS !== "web") {
      const sub = AppState.addEventListener("change", (next) => {
        if (next !== "active") return;
        if (!dictDbRef.current && !dictOpenRef.current) {
          console.log("[DB] App active, reacquiring dict DB...");
          cancelOpenRetry();
          runInit();
        }
        retryBackgroundDownloads();
      });
      return () => sub.remove();
    }

    // Register pre-release callback to null out refs/state.
    // The actual VFS close (OPFS handle release) is handled by web-lock.ts.
    const stopReleasing = onReleaseRequested(() => {
      console.log("[DB] Releasing dict DB for another window");
      dictDbRef.current = null;
      dictOpenRef.current = null;
      // Cut off here, or failed before: the next open goes on with them.
      if (bgInitEverRequested.current) bgInitRequested.current = true;
      setDictDb(null);
      optionalOpensRef.current = {};
      setAudioDb(null);
      setStrokesDb(null);
      setExtendedDb(null);
      cancelOpenRetry();
    });
    const stopTaking = onDatabaseOffered(takeDatabaseHere);

    // Reacquire DB when tab becomes visible again, and retry background downloads
    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        if (takeAndReopen()) alert("Change not saved", EDIT_REFUSED_MESSAGE);
        // Retry any incomplete background downloads on visibility reacquire
        retryBackgroundDownloads();
      }
    };
    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      stopReleasing();
      stopTaking();
      cancelOpenRetry();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [runInit, retryBackgroundDownloads, takeAndReopen, takeDatabaseHere, cancelOpenRetry]);

  const retryManifest = useCallback(async () => {
    setDownloadStatus({ state: "checking" });
    try {
      const m = await fetchManifest();
      setManifest(m);
      setDownloadStatus({ state: "needs-download", manifest: m });
    } catch (err) {
      console.error("[DB] Manifest fetch error:", err);
      const detail = err instanceof Error ? err.message : String(err);
      setDownloadStatus({
        state: "error",
        message: `Could not reach dictionary server: ${detail}`,
      });
    }
  }, []);

  const startDownload = useCallback(async () => {
    const m = manifest;
    if (!m) return;

    let handedOver = () => false;
    try {
      setDownloadStatus({ state: "downloading", progress: 0 });

      await downloadDictionary(
        m,
        (progress) => setDownloadStatus({ state: "downloading", progress }),
        (status) => {
          if (status === "saving") setDownloadStatus({ state: "preparing" });
        },
      );

      setDownloadStatus({ state: "preparing" });
      const db = await openDictDb();
      handedOver = watchHandOver();
      openRetryAttempt.current = 0;

      // After a fresh download, run client migrations if DICT_VERSION > base
      if (m.version < DICT_VERSION) {
        console.log(`[DB] Post-download client migrations: v${m.version} → v${DICT_VERSION}`);
        const finalVersion = await runClientDictMigrations(db, m.version, DICT_VERSION, {
          inMemory: Platform.OS === "web",
        });

        // Same as the client-migration path above: web re-applies rather than
        // serializing 120 MB back into IndexedDB.
        await setLocalVersion(Platform.OS === "web" ? m.version : finalVersion);
        if (handedOver()) return;
      }

      dictDbRef.current = db;
      setDictDb(db);
      setIsDownloaded(true);
      setDownloadStatus({ state: "ready" });

      // Deferred — SyncProvider calls triggerBackgroundDownloads() after sync
      manifestForBg.current = m;
      maybeStartBackgroundDownloads();
    } catch (err) {
      // Whoever takes the databases back starts from what was downloaded.
      if (err instanceof DatabaseElsewhereError || handedOver() || isDatabaseElsewhere()) return;
      console.error("[DB] Download error:", err);
      setDownloadStatus({
        state: "error",
        message: isOpfsLockError(err)
          ? "opfs-lock"
          : err instanceof Error
            ? err.message
            : "Download failed",
      });
    }
  }, [manifest, maybeStartBackgroundDownloads]);

  return (
    <DatabaseContext.Provider
      value={{
        dictDb,
        audioDb,
        strokesDb,
        extendedDb,
        optionalDataSource,
        isReady,
        isDownloaded,
        downloadStatus,
        backgroundStatus,
        startDownload,
        retryManifest,
        triggerBackgroundDownloads,
        takeDatabaseHere,
      }}
    >
      {children}
    </DatabaseContext.Provider>
  );
}
