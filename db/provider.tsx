import React, {
  createContext,
  useContext,
  useEffect,
  useState,
  useCallback,
  useMemo,
  useRef,
} from "react";
import type * as SQLite from "expo-sqlite";
import { AppState, Platform } from "react-native";
import {
  isDictReady,
  isAudioReady,
  hasInstalledAudioDb,
  isDictFull,
  setDictFull,
  allowFetchingAnew,
  isToFetchAnew,
  noteDamaged,
  noteFetchedAnew,
  publishedAudio,
  noteSmallVersion,
  fetchManifest,
  downloadDictionary,
  downloadUpdate,
  downloadFullDictionary,
  downloadAudio,
  checkForUpdate,
  getStoredDictVersion,
  setLocalVersion,
  determineUpdateAction,
  loadWebDictDb,
  loadWebAudioDb,
  knownAudioPacks,
  rememberAudioPacks,
  removeAudio,
  hasStoredAudio,
  isStrokesReady,
  hasInstalledStrokesDb,
  downloadStrokesDb,
  setStrokesVersion,
  openStrokesDb,
  isCourseReady,
  hasInstalledCourseDb,
  downloadCourseDb,
  setCourseVersion,
  openCourseDb,
  removeCourseDb,
  type DownloadStatus,
  type DictManifest,
  type BackgroundDownloadItem,
  type PartManifest,
} from "./dict-download";
import { DICT_BASE_VERSION, DICT_VERSION } from "./dict-version";
import { runClientDictMigrations } from "./dict-client-migrations";
import { classifyOpenError, isStorageFullError } from "./db-errors";
import { hasLittleRoom } from "./little-room";
import { loadFrames, type Course } from "./course";
import { asFirstDownload } from "./first-download";
import { forgetDamagedArrivals, noteDamagedArrival, requireTryLeft } from "./damaged-downloads";
import { knowErrorsOf } from "./dictionary-errors";
import { DamagedDownloadError, isDamage, NoRoomError, openDbFile } from "./install-db-file";
import {
  isNewlyFull,
  noteNotStored,
  noteStored,
  NotStoredError,
  takeUntold,
  whyNotStored,
} from "./not-stored";
import {
  isExtendedReady,
  hasInstalledExtendedDb,
  downloadExtendedDb,
  setExtendedVersion,
  openExtendedDb,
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
import { announce } from "@/lib/announce";
import type { AudioPacks } from "@/lib/audio-packs";
import { recordingsInFile, recordingsInPacks, type Recordings } from "@/lib/recordings";
import { RefusedError } from "@/lib/ask-again";
import { alert } from "@/lib/confirm";
import { captureException } from "@/lib/sentry";
import { isOnWifi } from "@/lib/wifi";
import { isFeatureOn, useFeature } from "@/stores/flags";

function isOpfsLockError(err: unknown): boolean {
  const msg = String(err);
  return (
    msg.includes("createSyncAccessHandle") ||
    msg.includes("NoModificationAllowedError") ||
    msg.includes("Access Handles cannot be created") ||
    msg.includes("Invalid VFS state")
  );
}

interface DownloadNow {
  sizeBytes: number;
  startNow: () => void;
}

interface DatabaseContextType {
  dictDb: SQLite.SQLiteDatabase | null;
  audioDb: SQLite.SQLiteDatabase | null;
  /** Of the words, from the file with all of them or, on the website, from packs. */
  recordings: Recordings | null;
  /** Web: deletes the file with all recordings. Null if there is none, or nothing in its place. */
  deleteAudioFile: (() => Promise<void>) | null;
  strokesDb: SQLite.SQLiteDatabase | null;
  extendedDb: SQLite.SQLiteDatabase | null;
  /** Null without the flag for it, and until its file is there. */
  course: Course | null;
  /** For who does not want to wait for Wi-Fi. Null until it is known what is published. */
  courseDownload: DownloadNow | null;
  /** The same for the full dictionary. */
  fullDownload: DownloadNow | null;
  optionalDataSource: {
    audio: "manifest" | "local" | null;
    strokes: "manifest" | "local" | null;
    extended: "manifest" | "local" | null;
  };
  isReady: boolean;
  isDownloaded: boolean;
  /** The installed dictionary is older than this version of the app wants, and is used all the same. */
  isDictOutdated: boolean;
  downloadStatus: DownloadStatus;
  backgroundStatus: BackgroundDownloadItem[];
  startDownload: () => Promise<void>;
  retryManifest: () => Promise<void>;
  triggerBackgroundDownloads: () => void;
  /** For the user, who wants what has failed tried again now. */
  retryBackgroundDownloads: () => void;
  /** Web: move the databases here from the window that has them. */
  takeDatabaseHere: () => void;
}

const DatabaseContext = createContext<DatabaseContextType>({
  dictDb: null,
  audioDb: null,
  recordings: null,
  deleteAudioFile: null,
  strokesDb: null,
  extendedDb: null,
  course: null,
  courseDownload: null,
  fullDownload: null,
  optionalDataSource: {
    audio: null,
    strokes: null,
    extended: null,
  },
  isReady: false,
  isDownloaded: false,
  isDictOutdated: false,
  downloadStatus: { state: "checking" },
  backgroundStatus: [],
  startDownload: async () => {},
  retryManifest: async () => {},
  triggerBackgroundDownloads: () => {},
  retryBackgroundDownloads: () => {},
  takeDatabaseHere: () => {},
});

const DICT_OPEN_RETRY_LIMIT = 6;
/** On web, an open that takes longer may never end, so another may start in its place. */
const DICT_OPEN_LIMIT_S = 30;
const OPEN_ENDED_POLL_MS = 50;
const NOT_REACHED =
  "Jiten could not reach its dictionary server. Check your connection, then tap Retry.";

/** SQLite or its worker. After a deploy only the page of today knows where they are. */
const NOT_LOADED =
  "A part of Jiten could not be loaded. Check your connection, then tap Retry. Your lists and books are not affected.";

const NO_MEMORY =
  "There is not enough memory to open Jiten. Close other tabs or apps, then tap Retry. Your lists and books are not affected.";
const whyNotLoaded = (err: unknown) =>
  /allocate memory|out of memory/i.test(String(err)) ? NO_MEMORY : NOT_LOADED;

/** What Settings says of a file that arrived damaged. */
const damageOf = (err: unknown) => (err instanceof DamagedDownloadError ? err.message : undefined);

const reportInit = (err: unknown) =>
  captureException(err, { tags: { type: "database", source: "dictionary_init" } });

/** For the start page of a phone. Retry offers the download if there is a connection. */
async function doesNotOpen(cause: unknown): Promise<Error> {
  const isFull = isStorageFullError(cause) || (await hasLittleRoom());
  const advice = isFull
    ? "There is no storage left on this device. Free up some space, then come back to Jiten."
    : "Connect to the internet, then tap Retry to download it again.";
  return new Error(
    `The dictionary does not open. ${advice} Your lists and books are not affected.`,
    { cause },
  );
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

interface DictOpen {
  overdue: boolean;
}

export function useDatabase() {
  return useContext(DatabaseContext);
}

export function useDictDb() {
  const { dictDb } = useDatabase();
  if (!dictDb) throw new Error("Dictionary database not ready");
  return dictDb;
}

/**
 * The full dictionary is there, and did not open when it was last tried. It is fetched anew then,
 * but stays until that one is there: it may well open at the next start.
 */
let didFullFail = false;
const hasFull = async () => !didFullFail && (await isDictFull());

const CANNOT_READ = /disk I\/O error|database or disk is full|unable to open database file/i;

/**
 * Opening alone reads nothing. A phone without any room fails at the first read, as SQLite then
 * makes a file beside this one. Damage is told by whoever asks for what is damaged.
 */
async function openReadable(filename: string): Promise<SQLite.SQLiteDatabase> {
  const db = await openDbFile(filename);
  const read = () => db.getFirstAsync("SELECT 1 FROM sqlite_master LIMIT 1");
  // Twice, as an error that passes must not cost anybody a good dictionary.
  await read()
    .catch(read)
    .catch((err) => {
      if (!CANNOT_READ.test(String(err))) return;
      discard(db);
      throw err;
    });
  return db;
}

/** For a file that does not tell its own: what is on record can be that of another, newer one. */
const lowestVersion = async () =>
  Math.min((await getStoredDictVersion()) ?? DICT_BASE_VERSION, DICT_BASE_VERSION);

/**
 * Open the dict DB. On native, checks isDictFull() to open the full DB
 * file (dictionary-full.db) vs the mini (dictionary.db). `onlyFull` is for a full one that is
 * open already: the mini one in its place would have fewer words.
 */
async function openDictDb(onlyFull = false): Promise<SQLite.SQLiteDatabase> {
  if (Platform.OS !== "web") {
    if (await isDictFull()) {
      try {
        const full = await openReadable("dictionary-full.db");
        // The version on record can be that of the small one, if that was opened in its place.
        await runClientDictMigrations(full, await lowestVersion(), DICT_VERSION);
        didFullFail = false;
        return full;
      } catch (err) {
        if (onlyFull) throw err;
        console.warn("[DB] Full DB open failed, falling back to mini:", err);
        reportInit(err);
        didFullFail = true;
      }
    }
    const mini = await openReadable("dictionary.db").catch(async (err) => {
      throw await doesNotOpen(err);
    });
    // What changed while a full one was in use, which has been lost since, passed it by.
    await runClientDictMigrations(mini, await lowestVersion(), DICT_VERSION);
    return mini;
  }

  const db = await loadWebDictDb();
  if (!db) throw new Error("Dictionary data missing");
  return db;
}

/** What the dictionary on this device needs before this version can open it. */
async function neededAtStart() {
  await noteSmallVersion().catch((err) =>
    console.warn("[DB] Could not ask the small dictionary for its version:", err),
  );
  const installed = await getStoredDictVersion();
  const action = (await isDictReady())
    ? ({ type: "none" } as const)
    : determineUpdateAction(installed);
  return { installed, action };
}

/** For a copy that nothing has used. Fails if a hand-over has closed it with everything else. */
function discard(db: SQLite.SQLiteDatabase) {
  db.closeAsync().catch(() => {});
}

/** Open the audio DB (separate file with just word_audio table). */
async function openAudioDb(): Promise<SQLite.SQLiteDatabase> {
  if (Platform.OS !== "web") {
    return openDbFile("dictionary-audio.db");
  }
  const db = await loadWebAudioDb();
  if (!db) throw new Error("Audio data missing");
  return db;
}

type OptionalFile = keyof DatabaseContextType["optionalDataSource"] | "course";
const OPTIONAL_FILES: Record<
  OptionalFile,
  {
    label: string;
    isInstalled: () => Promise<boolean>;
    open: () => Promise<SQLite.SQLiteDatabase>;
    /** Who does not want it neither downloads nor keeps it. */
    isWanted?: () => boolean;
  }
> = {
  course: {
    label: "Course",
    isInstalled: hasInstalledCourseDb,
    open: openCourseDb,
    isWanted: () => isFeatureOn("rtk"),
  },
  audio: { label: "Audio", isInstalled: hasInstalledAudioDb, open: openAudioDb },
  strokes: { label: "Stroke order", isInstalled: hasInstalledStrokesDb, open: openStrokesDb },
  extended: {
    label: "Names and counters",
    isInstalled: hasInstalledExtendedDb,
    open: openExtendedDb,
  },
};

/** The files with a version of their own in the manifest. */
const PARTS = {
  course: { isReady: isCourseReady, download: downloadCourseDb, setVersion: setCourseVersion },
  strokes: { isReady: isStrokesReady, download: downloadStrokesDb, setVersion: setStrokesVersion },
  extended: {
    isReady: isExtendedReady,
    download: downloadExtendedDb,
    setVersion: setExtendedVersion,
  },
};

const PENDING_COURSE: BackgroundDownloadItem = {
  key: "course",
  label: "Course",
  state: "pending",
  progress: 0,
};

const PENDING_FULL_DICT: BackgroundDownloadItem = {
  key: "full-dict",
  label: "Full dictionary",
  state: "pending",
  progress: 0,
};

/** The files that are not here, as failed. Not one that cannot be looked at. */
async function missingFiles(): Promise<BackgroundDownloadItem[]> {
  const isMissing = (isThere: Promise<boolean>) =>
    isThere.then(
      (there) => !there,
      () => false,
    );
  const missing = (await isMissing(hasFull())) ? [PENDING_FULL_DICT] : [];
  for (const file of ["audio", "strokes", "extended"] as const) {
    // A page can have them in packs.
    if (file === "audio" && !(await isMissing(knownAudioPacks().then(Boolean)))) continue;
    const { label, isInstalled } = OPTIONAL_FILES[file];
    if (await isMissing(isInstalled())) missing.push({ ...PENDING_FULL_DICT, key: file, label });
  }
  return missing.map((item) => ({ ...item, state: "error" }));
}

export function DatabaseProvider({ children }: { children: React.ReactNode }) {
  const [dictDb, setDictDb] = useState<SQLite.SQLiteDatabase | null>(null);
  const [audioDb, setAudioDb] = useState<SQLite.SQLiteDatabase | null>(null);
  const [audioPacks, setAudioPacks] = useState<AudioPacks | null>(null);
  /** Undefined until the file with all recordings, if it is here, is open or has failed to. */
  const [hasAudioFile, setHasAudioFile] = useState<boolean>();
  /** As the manifest comes, and not at each run: that of an old window would bring back old ones. */
  const takeAudioPacks = useCallback((m: DictManifest) => {
    if (Platform.OS !== "web") return;
    const packs = m.audioPacks ?? null;
    setAudioPacks((before) => (before?.url === packs?.url ? before : packs));
    rememberAudioPacks(packs).catch((err) =>
      console.warn("[DB] Could not note where the recordings are:", err),
    );
  }, []);
  const [strokesDb, setStrokesDb] = useState<SQLite.SQLiteDatabase | null>(null);
  const [extendedDb, setExtendedDb] = useState<SQLite.SQLiteDatabase | null>(null);
  const hasRtk = useFeature("rtk");
  const [openCourse, setOpenCourse] = useState<Course | null>(null);
  const openCourseRef = useRef<Course | null>(null);
  const showCourse = useCallback((next: Course | null) => {
    openCourseRef.current = next;
    setOpenCourse(next);
  }, []);
  // At once, whatever still becomes of the file.
  const course = hasRtk ? openCourse : null;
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
  /** Whoever is opening the file, or did, until it fails or hands it over. */
  const dictOpenRef = useRef<DictOpen | null>(null);
  /** The open of each installed file. Dropped when that file is replaced or its handle closed. */
  const optionalOpensRef = useRef<Partial<Record<OptionalFile, Promise<SQLite.SQLiteDatabase>>>>(
    {},
  );
  const runInitRef = useRef(() => {});
  /** While a downloaded dictionary, small or full, takes the place of the installed one. */
  const isReplacingDict = useRef<"update" | "full" | false>(false);
  /** One at a time: a course on its way is whole or gone before it is taken away. */
  const lastCourseTurn = useRef<Promise<unknown>>(Promise.resolve());
  const inCourseTurn = useCallback((work: () => Promise<void>): Promise<void> => {
    const turn = lastCourseTurn.current.then(work);
    lastCourseTurn.current = turn.catch(() => {});
    return turn;
  }, []);
  /** Of the run under way, once that has begun to download: the course need not wait for its end. */
  const takeCourseNow = useRef<(() => Promise<void>) | null>(null);
  /** The same for the full dictionary. */
  const takeFullNow = useRef<(() => Promise<void>) | null>(null);
  /** The user asked for it without Wi-Fi. Until it is there, so that a try that failed goes on. */
  const isCourseAskedFor = useRef(false);
  const isFullAskedFor = useRef(false);
  /** Counts the requests of the start-up screen, and their answers. */
  const firstOffers = useRef(0);
  /** The first download was begun here, and there is no dictionary yet. */
  const isFirstAskedFor = useRef(false);
  const [isDictOutdated, setIsDictOutdated] = useState(false);
  /** Beside the stored note, which a phone without any room may refuse. */
  const toldOfNoRoom = useRef(false);
  const openRetryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const openRetryAttempt = useRef(0);
  /** Times in a row that the stored dictionary itself was why it did not open. */
  const failedOpens = useRef(0);

  const isDictOpening = useCallback(
    () => !dictDbRef.current && !!dictOpenRef.current && !dictOpenRef.current.overdue,
    [],
  );

  /** For a dictionary in place of the one that is open, if any. */
  const claimDictOpen = useCallback(() => {
    const claim: DictOpen = { overdue: false };
    dictOpenRef.current = claim;
    if (Platform.OS !== "web") return claim;
    // In steps, as a page that is frozen meanwhile has not had the time.
    void (async () => {
      for (let step = 0; step < DICT_OPEN_LIMIT_S; step++) {
        await sleep(1000);
        if (dictDbRef.current || dictOpenRef.current !== claim) return;
      }
      claim.overdue = true;
    })();
    return claim;
  }, []);

  /** Kept once the dictionary is open, so that a later failure still knows of a hand-over. */
  const releaseDictOpen = useCallback((claim: DictOpen | null) => {
    if (dictOpenRef.current === claim && !dictDbRef.current) dictOpenRef.current = null;
  }, []);

  /**
   * Who has the file open, once an open under way has ended or was given up as overdue,
   * so that whatever it still opens is dropped. A download asks before it
   * replaces the file on web, where a later open waits for that and reads the new one.
   * Native replaces it at any time, so there it asks afterwards.
   */
  const openedOldDict = useCallback(async () => {
    while (isDictOpening()) await sleep(OPEN_ENDED_POLL_MS);
    releaseDictOpen(dictOpenRef.current);
    return dictOpenRef.current;
  }, [isDictOpening, releaseDictOpen]);

  /** Opens the file for whoever holds `claim`, and keeps no copy if that was lost meanwhile. */
  const openClaimedDict = useCallback(async (claim: DictOpen, onlyFull = false) => {
    const db = knowErrorsOf(await openDictDb(onlyFull), "dictionary");
    if (dictOpenRef.current === claim) return db;
    discard(db);
    throw new DatabaseElsewhereError();
  }, []);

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
    /** Not of one that another has replaced meanwhile. */
    const noteDamage = () => {
      if (optionalOpensRef.current[file] !== opening) return;
      noteDamaged(file).catch((err) => console.warn("[DB] Could not note the damage:", err));
    };
    const opening = (optionalOpensRef.current[file] ??= OPTIONAL_FILES[file]
      .open()
      .then((db) => knowErrorsOf(db, file, noteDamage)));
    try {
      const db = await opening;
      // The same course stays the same object: an open lesson starts over with another one.
      const isOpenCourse = file === "course" && openCourseRef.current?.db === db;
      const frames = file === "course" && !isOpenCourse ? await loadFrames(db) : null;
      if (optionalOpensRef.current[file] !== opening) return false;
      if (frames) {
        isCourseAskedFor.current = false;
        showCourse({ frames, db });
      } else if (file === "course") return true;
      else if (file === "audio") setAudioDb(db);
      else if (file === "strokes") setStrokesDb(db);
      else setExtendedDb(db);
      return true;
    } catch (err) {
      if (isDamage(err)) noteDamage();
      if (optionalOpensRef.current[file] === opening) delete optionalOpensRef.current[file];
      throw err;
    }
  }, []);

  // Background data init — full dict upgrade + audio + extended DB. True if some of it is still to come.
  const initBackgroundData = useCallback(
    async (m?: DictManifest) => {
      let failed = false;
      const hasPacks = Platform.OS === "web" && !!m?.audioPacks;
      const plannedItems: BackgroundDownloadItem[] = [];
      // Full dict upgrade (highest priority — unlocks all entries)
      // If that cannot be known, `takeFull()` looks again, and tells of it.
      const isFull = await hasFull().catch(() => false);
      if (!isFull && m?.url) plannedItems.push(PENDING_FULL_DICT);
      // Then existing items — audio, strokes, extended
      if (m?.audioUrl && !hasPacks) {
        plannedItems.push({ key: "audio", label: "Audio", state: "pending", progress: 0 });
      }
      for (const file of ["strokes", "extended"] as const) {
        const { label } = OPTIONAL_FILES[file];
        if (m?.[file]) plannedItems.push({ key: file, label, state: "pending", progress: 0 });
      }
      /** With the course if it is wanted by then, as this waits for the network state. */
      const planned = () => (isFeatureOn("rtk") ? [PENDING_COURSE, ...plannedItems] : plannedItems);
      if (planned().length === 0) {
        setBackgroundStatus([]);
        return failed;
      }

      const onWifi = await isOnWifi();
      const isAskedFor = ({ key }: BackgroundDownloadItem) =>
        key === "course"
          ? isCourseAskedFor.current && isFeatureOn("rtk")
          : key === "full-dict" && isFullAskedFor.current;
      const hasAskedFor = !onWifi && planned().some(isAskedFor);
      if (!onWifi) console.log("[DB] Not on WiFi, skipping background downloads");
      setBackgroundStatus(
        planned().map((item) =>
          onWifi || isAskedFor(item) ? item : { ...item, state: "deferred" },
        ),
      );
      if (!onWifi && !hasAskedFor) return failed;

      /** By key, what each of them is called. */
      const withoutRoom = new Map<string, string>();
      const fetchFile = async (
        key: string,
        version: number,
        fetchIt: (onProgress: (progress: number) => void) => Promise<void>,
      ) => {
        const reason = Platform.OS === "web" && whyNotStored(key);
        if (reason) throw new Error(reason);
        await requireTryLeft(key, version);
        withoutRoom.delete(key);
        updateBgItem(key, { state: "downloading", reason: undefined });
        console.log(`[DB] Downloading ${key} in background...`);
        try {
          await fetchIt((progress) => updateBgItem(key, { state: "downloading", progress }));
          if (Platform.OS === "web") noteStored(key);
        } catch (err) {
          if (err instanceof NotStoredError) {
            const { label } =
              key === "full-dict" ? plannedItems[0] : OPTIONAL_FILES[key as OptionalFile];
            noteNotStored(key, label, err);
          }
          if (err instanceof NoRoomError) withoutRoom.set(key, err.file);
          if (err instanceof DamagedDownloadError) await noteDamagedArrival(key, version);
          throw err;
        }
      };

      const tellOfNoRoom = async () => {
        if (Platform.OS === "web") return;
        const lacksRoom = withoutRoom.size > 0;
        const wasTold = toldOfNoRoom.current;
        toldOfNoRoom.current = lacksRoom;
        // If its note cannot be read, it is told once until the app is closed.
        const isNew = await isNewlyFull(lacksRoom).catch(() => lacksRoom);
        if (isNew && !wasTold) {
          alert(
            "Not enough room",
            `This device has no room for: ${[...withoutRoom.values()].join(", ")}. Free up some space, and Jiten will download it when you come back.`,
          );
        }
      };

      // Full dictionary upgrade (replaces mini DB)
      const takeFull = async () => {
        if (!m?.url || isReplacingDict.current) return;
        try {
          isReplacingDict.current = "full";
          let openedMini = dictOpenRef.current;
          try {
            // It can have come beside an earlier run since this one looked.
            if (await hasFull()) return updateBgItem("full-dict", { state: "ready", progress: 1 });
            await fetchFile("full-dict", m.version, (onProgress) =>
              downloadFullDictionary(
                m,
                onProgress,
                async () => void (openedMini = await openedOldDict()),
              ),
            );
            if (Platform.OS !== "web") openedMini = await openedOldDict();

            // Mark as full before opening so openDictDb() picks the right file
            await setDictFull();
            didFullFail = false;
          } finally {
            isReplacingDict.current = false;
          }
          isFullAskedFor.current = false;
          // It is the published one, so there is no other update to offer.
          if (await checkForUpdate(m)) {
            await setLocalVersion(m.version);
            setIsDictOutdated(false);
            if (dictDbRef.current) setDownloadStatus({ state: "ready" });
          }

          // Open the full DB as a new handle (dictionary-full.db on native,
          // fresh in-memory copy on web). The old mini handle is never closed
          // to avoid native SIGSEGV from closeAsync during in-flight queries.
          // It leaks ~32MB for this session only; next launch opens one DB.
          // Whoever has opened it since the full one was stored has that one.
          if (openedMini && dictOpenRef.current === openedMini) {
            const newDb = await openClaimedDict(openedMini);
            dictDbRef.current = newDb;
            setDictDb(newDb);
            // No longer one that opens at the next start.
            setDownloadStatus((status) => (status.state === "ready" ? { state: "ready" } : status));
          } else if (!dictOpenRef.current && !isDatabaseElsewhere()) {
            // Its open was given up, which only a start makes good in full.
            runInitRef.current();
          }

          updateBgItem("full-dict", { state: "ready", progress: 1 });
          console.log("[DB] Full dictionary ready");
        } catch (err) {
          console.warn("[DB] Full dict download failed (non-blocking):", err);
          const reason = err instanceof NoRoomError ? err.message : damageOf(err);
          updateBgItem("full-dict", { state: "error", progress: 0, reason });
          failed = true;
        }
      };
      // Beside whatever is on its way by then, as the recordings can take long.
      takeFullNow.current = async () => {
        // The run may have begun on another network.
        const onWifi = await isOnWifi();
        if (isReplacingDict.current || (await hasFull().catch(() => false))) return;
        if (!onWifi && !isFullAskedFor.current)
          return updateBgItem("full-dict", { state: "deferred", progress: 0 });
        await takeFull();
        await tellOfNoRoom();
      };

      /** False if it could not be had. */
      const takePart = async (file: keyof typeof PARTS, part: PartManifest | undefined) => {
        if (!part?.url) return true;
        const { url, sizeBytes, version } = part;
        const { isReady, download, setVersion } = PARTS[file];
        const { label, isWanted = () => true } = OPTIONAL_FILES[file];
        try {
          if (!(await isReady(version))) {
            await fetchFile(file, version, (onProgress) => download(url, sizeBytes, onProgress));
            // What has no version does not count, and whoever stopped wanting it takes it away.
            if (!isWanted()) return true;
            await setVersion(version);
            // Whatever is open predates the file just written.
            delete optionalOpensRef.current[file];
            await noteFetchedAnew(file, version);
          }
          if (await ensureOptionalDb(file)) {
            if (file !== "course")
              setOptionalDataSource((prev) => ({ ...prev, [file]: "manifest" }));
            updateBgItem(file, { state: "ready", progress: 1 });
            console.log(`[DB] ${label} ready`);
          }
        } catch (err) {
          console.warn(`[DB] ${label} init failed (non-blocking):`, err);
          updateBgItem(file, { state: "error", progress: 0, reason: damageOf(err) });
          failed = true;
          return false;
        }
        return true;
      };

      const isCourseWanted = OPTIONAL_FILES.course.isWanted!;
      let couldTakeCourse = true;
      const takeCourse = async () => {
        // Not even in turn: whoever has no course does not wait for one to be deleted.
        if (!couldTakeCourse || !isCourseWanted()) return;
        await inCourseTurn(async () => {
          if (!isCourseWanted()) return;
          couldTakeCourse = !!m?.course && (await takePart("course", m.course));
          if (!couldTakeCourse) updateBgItem("course", { state: "error", progress: 0 });
        });
      };

      // It is small, so whoever starts to want it, or wants it tried again, gets it at once.
      takeCourseNow.current = async () => {
        // The run may have begun on another network.
        const onWifi = await isOnWifi();
        // It can have come in the meantime.
        if (openCourseRef.current) return;
        if (!onWifi && !isCourseAskedFor.current)
          return updateBgItem("course", { state: "deferred", progress: 0 });
        couldTakeCourse = true;
        updateBgItem("course", { state: "pending", progress: 0 });
        await takeCourse();
      };
      // Only now, as the course can be asked for while this is on its way.
      if (!isFull && (onWifi || isFullAskedFor.current)) await takeFull();
      if (onWifi || isCourseAskedFor.current) await takeCourse();
      if (!onWifi) {
        // Without a word on the others, which had no turn.
        if (withoutRoom.size > 0) await tellOfNoRoom();
        // The rest is still to come, if there was a return to the app meanwhile: perhaps on Wi-Fi.
        return true;
      }

      // Audio download first (smaller, immediately useful). With packs a page takes what it plays,
      // and a file that is there from before was opened with the others.
      const takeAudio = async () => {
        // Newer audio comes with the dictionary, if there is an update of that.
        const awaitsUpdate =
          !!m &&
          (await checkForUpdate(m)) &&
          (await hasInstalledAudioDb()) &&
          !(await isToFetchAnew("audio", publishedAudio(m)));
        if (m?.audioUrl && !awaitsUpdate && !(await isAudioReady(m))) {
          await fetchFile("audio", publishedAudio(m), (onProgress) => downloadAudio(m, onProgress));
          // Whatever is open predates the file just written.
          delete optionalOpensRef.current.audio;
          await noteFetchedAnew("audio", publishedAudio(m));
        }
        if (await ensureOptionalDb("audio")) {
          setOptionalDataSource((prev) => ({ ...prev, audio: "manifest" }));
          updateBgItem("audio", { state: "ready", progress: 1 });
          console.log("[DB] Audio DB ready");
        }
      };
      try {
        if (!hasPacks) await takeAudio();
      } catch (err) {
        console.warn("[DB] Audio init failed (non-blocking):", err);
        updateBgItem("audio", { state: "error", progress: 0, reason: damageOf(err) });
        failed = true;
      }

      await takePart("strokes", m?.strokes);
      await takePart("extended", m?.extended);
      if (isCourseWanted()) await lastCourseTurn.current;
      // An alert holds the page, and with it the databases that another window may ask for.
      // A page out of view tells of it in the run that the return to it starts.
      if (Platform.OS === "web" && document.visibilityState === "visible") {
        const untold = takeUntold();
        if (untold.length > 0) alert("Download not stored", untold.join("\n"));
      }
      await tellOfNoRoom();
      // The full one can have been lost since this one looked.
      const lacksCourse =
        couldTakeCourse &&
        isCourseWanted() &&
        !!m?.course &&
        !(await isCourseReady(m.course.version));
      return failed || lacksCourse || (!!m?.url && !(await hasFull()));
    },
    [ensureOptionalDb, inCourseTurn, openClaimedDict, openedOldDict, updateBgItem],
  );

  /** Does not throw: a file that does not open must not keep the others from it. */
  const initInstalledOptionalData = useCallback(async () => {
    const items: BackgroundDownloadItem[] = [];
    const handedOver = watchHandOver();

    for (const file of Object.keys(OPTIONAL_FILES) as OptionalFile[]) {
      const { label, isInstalled, isWanted = () => true } = OPTIONAL_FILES[file];
      try {
        if (!isWanted() || !(await isInstalled())) continue;
        if ((await ensureOptionalDb(file)) && file !== "course") {
          setOptionalDataSource((prev) => ({ ...prev, [file]: prev[file] ?? "local" }));
        }
        items.push({ key: file, label, state: "ready", progress: 1 });
        console.log(`[DB] ${label} ready from local install`);
      } catch (err) {
        items.push({ key: file, label, state: "error", progress: 0 });
        console.warn(`[DB] ${label} open failed from local install:`, err);
      } finally {
        if (file === "audio") {
          const isStored = await hasStoredAudio().catch(() => false);
          // Another window has it then, and the next open finds out anew.
          if (!handedOver()) setHasAudioFile(isStored);
        }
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
    initBackgroundData(manifestForBg.current)
      .catch((err) => {
        console.warn("[DB] The background downloads ended early:", err);
        // Else what had no turn would be on its way for ever.
        const isOver = ({ state }: BackgroundDownloadItem) =>
          state === "ready" || state === "error" || state === "deferred";
        setBackgroundStatus((prev) =>
          prev.map((item) => (isOver(item) ? item : { ...item, state: "error" })),
        );
        return true;
      })
      .finally(() => {
        // Reset so next visibility reacquire can re-trigger if needed
        bgInitStarted.current = false;
        takeCourseNow.current = null;
        takeFullNow.current = null;
      })
      .then((isUnfinished) => {
        // A hand-over, a return or an update during this run may have asked for what it lacks.
        if (isUnfinished) maybeStartBackgroundDownloads();
      });
  }, [initBackgroundData]);

  const retryBackgroundDownloads = useCallback(() => {
    // Allow re-trigger on each app launch / visibility reacquire —
    // background downloads (including full dict) must retry if interrupted.
    bgInitEverRequested.current = true;
    bgInitRequested.current = true;
    if (isFeatureOn("rtk") && !openCourseRef.current) void takeCourseNow.current?.();
    maybeStartBackgroundDownloads();
  }, [maybeStartBackgroundDownloads]);

  // Each account's SyncProvider asks. These files are no account's, and one more
  // run would check them all again, so only the first counts.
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

  /** What is published, or undefined if that is not to be had now: the next return asks again. */
  const askForManifest = useCallback(
    () =>
      fetchManifest().catch((e) => {
        // Silently, this would leave the app without its background tiers. Name the
        // usual dev cause loudly so this isn't rediscovered from scratch (see README
        // "Dev Server": web dev needs `yarn serve:dev` on :3001).
        console.warn(
          "[DB] Manifest fetch failed — using cached DBs, skipping background data upgrades. " +
            "On web dev this usually means `yarn serve:dev` (localhost:3001) isn't running.",
          e,
        );
        return undefined;
      }),
    [],
  );

  /** Else the course would be on its way for ever, and nothing would say why the others are not. */
  const tellOfMissing = useCallback(async () => {
    const missing = await missingFiles();
    // A later request has brought the manifest, and its run says what becomes of each file.
    if (manifestForBg.current) return;
    setBackgroundStatus((prev) => [
      ...prev.map((item) =>
        item === PENDING_COURSE ? { ...item, state: "error" as const } : item,
      ),
      ...missing.filter(({ key }) => !prev.some((item) => item.key === key)),
    ]);
  }, []);

  /** Starts the background downloads, and offers an update beside the open dictionary. */
  const receiveManifest = useCallback(
    async (m: DictManifest) => {
      const isNewer = await checkForUpdate(m).catch(() => false);
      manifestForBg.current = m;
      setManifest(m);
      takeAudioPacks(m);
      maybeStartBackgroundDownloads();
      // The full one may still fail to come, and the offer waits for it (`DictUpdateOffer`).
      if (isNewer && dictDbRef.current && isReplacingDict.current !== "update")
        setDownloadStatus({ state: "needs-download", manifest: m, update: m });
    },
    [maybeStartBackgroundDownloads, takeAudioPacks],
  );

  /** For the start-up screen, without a dictionary that this version can open. */
  const offerFirstDownload = useCallback(async (): Promise<DictManifest | null> => {
    // Not in the place of a downloaded one that is being opened. Retry leaves "preparing", so
    // it always gets its answer.
    const show = (next: DownloadStatus) =>
      setDownloadStatus((status) => (status.state === "preparing" ? status : next));
    const request = ++firstOffers.current;
    try {
      const m = await fetchManifest();
      firstOffers.current++;
      if (dictDbRef.current || isReplacingDict.current) return null;
      setManifest(m);
      takeAudioPacks(m);
      setIsReady(true);
      show({
        state: "needs-download",
        manifest: m,
      });
      return m;
    } catch (err) {
      // A newer request has yet to answer, or one that came through already did.
      if (request !== firstOffers.current) return null;
      if (dictDbRef.current || isReplacingDict.current) return null;
      console.error("[DB] Manifest fetch error:", err);
      show({
        state: "error",
        message: err instanceof RefusedError ? err.message : NOT_REACHED,
      });
    }
    setIsReady(true);
    return null;
  }, [takeAudioPacks]);

  // Full init sequence — used on mount and on visibility reacquire
  const runInit = useCallback(async () => {
    let opening: DictOpen | null = null;
    // Handed over while it was opening, or given up as it took too long. The SQLite worker
    // takes one message at a time, so a hand-over, sent after the open, closes that copy too.
    const lostClaim = () => !!opening && dictOpenRef.current !== opening;
    try {
      const { installed, action } = await neededAtStart();

      // Only here must the user wait for the network: there is nothing to open.
      if (action.type === "full-download") {
        await offerFirstDownload();
        return;
      }

      // There is one by now, also if another window downloaded it.
      isFirstAskedFor.current = false;
      setIsDictOutdated(installed !== null && installed < DICT_BASE_VERSION);
      const published = askForManifest();
      if (!dictDbRef.current && !isDictOpening()) {
        const claim = (opening = claimDictOpen());
        if (action.type === "client-migration") setDownloadStatus({ state: "preparing" });
        const db = await openClaimedDict(claim);
        if (action.type === "client-migration") {
          console.log(
            `[DB] Running client migrations: v${action.fromVersion} → v${action.toVersion}`,
          );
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
          if (Platform.OS !== "web")
            await setLocalVersion(finalVersion).catch((err) =>
              // On a full phone. The dictionary is open, and the next start goes by the file itself.
              console.warn("[DB] Could not note the version of the dictionary:", err),
            );
          if (lostClaim()) return discard(db);
          // The file can be newer than the record, as after an app that ended before it noted that.
          setIsDictOutdated(finalVersion < DICT_BASE_VERSION);
        }

        openRetryAttempt.current = 0;
        failedOpens.current = 0;
        dictDbRef.current = db;
        maybeStartBackgroundDownloads();
        setDictDb(db);
        setIsDownloaded(true);
        setDownloadStatus({ state: "ready" });
        setIsReady(true);

        await initInstalledOptionalData();
      }

      // Deferred — SyncProvider calls triggerBackgroundDownloads() after sync
      const m = (await published) ?? manifestForBg.current;
      if (m) await receiveManifest(m);
      // Only now, as the full dictionary can be there and not open.
      else await tellOfMissing();
    } catch (err) {
      if (lostClaim() || err instanceof DatabaseElsewhereError) return;
      if (dictDbRef.current || (dictOpenRef.current && !opening)) {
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

      console.error("[DB] Init error:", err, (err as Partial<Error> | null)?.cause ?? "");
      if (kind === "fatal") failedOpens.current += 1;
      // In a browser these mean that another tab has it.
      if (Platform.OS !== "web" || (kind !== "lock" && kind !== "io")) reportInit(err);
      setIsReady(true);
      setDownloadStatus({
        state: "error",
        message:
          Platform.OS === "web" && (kind === "lock" || kind === "io")
            ? "opfs-lock"
            : kind === "not-loaded"
              ? whyNotLoaded(err)
              : err instanceof Error
                ? err.message
                : "Failed to initialize",
        mustReload: kind === "not-loaded",
      });
    } finally {
      if (opening) releaseDictOpen(opening);
    }
  }, [
    askForManifest,
    claimDictOpen,
    initInstalledOptionalData,
    isDictOpening,
    maybeStartBackgroundDownloads,
    offerFirstDownload,
    openClaimedDict,
    receiveManifest,
    releaseDictOpen,
    tellOfMissing,
  ]);

  /** True if an edit was refused while another window had the databases. */
  const takeAndReopen = useCallback(() => {
    const editRefused = takeDatabase();
    if (!dictDbRef.current && !isDictOpening()) {
      console.log("[DB] Reacquiring dict DB...");
      cancelOpenRetry();
      runInit();
    }
    return editRefused;
  }, [cancelOpenRetry, isDictOpening, runInit]);

  // The screen this is pressed on has already told of a refused edit.
  const takeDatabaseHere = useCallback(() => void takeAndReopen(), [takeAndReopen]);

  // Before the network, as for the installed files.
  useEffect(() => {
    knownAudioPacks().then(
      (known) => known && setAudioPacks((packs) => packs ?? known),
      (err) => console.warn("[DB] Could not read where the recordings are:", err),
    );
  }, []);

  const recordings = useMemo(() => {
    if (audioDb) return recordingsInFile(audioDb);
    // Not before it is known whether they are all here.
    if (hasAudioFile === undefined || !audioPacks || !dictDb) return null;
    return recordingsInPacks(audioPacks, dictDb);
  }, [audioDb, audioPacks, dictDb, hasAudioFile]);

  const deleteAudioFile = useCallback(async () => {
    await removeAudio();
    delete optionalOpensRef.current.audio;
    setAudioDb(null);
    setHasAudioFile(false);
    setOptionalDataSource((prev) => ({ ...prev, audio: null }));
    setBackgroundStatus((prev) => prev.filter(({ key }) => key !== "audio"));
  }, []);

  /** Not if a start asks for it anyway. The request of the last start may still be under way. */
  const askAgainForManifest = useCallback(async () => {
    if (manifestForBg.current || !(dictDbRef.current || isDictOpening())) return;
    const m = await askForManifest();
    await (m ? receiveManifest(m) : tellOfMissing());
  }, [askForManifest, isDictOpening, receiveManifest, tellOfMissing]);

  const goOnWithDownloads = useCallback(() => {
    askAgainForManifest();
    // Before the line below, whose new run would take it as well.
    void takeFullNow.current?.();
    retryBackgroundDownloads();
  }, [askAgainForManifest, retryBackgroundDownloads]);

  /** For the user, who may have what arrived damaged once more. */
  const retryDownloadsNow = useCallback(() => {
    Promise.all([allowFetchingAnew(), forgetDamagedArrivals()])
      .catch((err) => console.warn("[DB] Could not forget which files arrived damaged:", err))
      .then(goOnWithDownloads);
  }, [goOnWithDownloads]);

  const fullSize = manifest?.url ? manifest.sizeBytes : undefined;
  const fullDownload = useMemo(() => {
    if (!fullSize) return null;
    const startNow = () => {
      isFullAskedFor.current = true;
      retryDownloadsNow();
    };
    return { sizeBytes: fullSize, startNow };
  }, [fullSize, retryDownloadsNow]);

  const courseSize = manifest?.course?.sizeBytes;
  const courseDownload = useMemo(() => {
    if (!courseSize) return null;
    const startNow = () => {
      isCourseAskedFor.current = true;
      retryDownloadsNow();
    };
    return { sizeBytes: courseSize, startNow };
  }, [courseSize, retryDownloadsNow]);

  // The course comes and goes with its flag, which can change with the account and at any time.
  useEffect(() => {
    if (hasRtk) {
      setBackgroundStatus((prev) =>
        prev.some(({ key }) => key === "course") ? prev : [...prev, PENDING_COURSE],
      );
      if (bgInitEverRequested.current) goOnWithDownloads();
      return;
    }
    delete optionalOpensRef.current.course;
    isCourseAskedFor.current = false;
    showCourse(null);
    setBackgroundStatus((prev) => prev.filter(({ key }) => key !== "course"));
    inCourseTurn(async () => {
      if (!isFeatureOn("rtk")) await removeCourseDb();
    }).catch((err) => console.warn("[DB] Could not delete the course:", err));
  }, [hasRtk, inCourseTurn, goOnWithDownloads]);

  useEffect(() => {
    runInitRef.current = runInit;
    runInit();

    if (Platform.OS !== "web") {
      const sub = AppState.addEventListener("change", (next) => {
        if (next !== "active") return;
        if (!dictDbRef.current && !isDictOpening()) {
          console.log("[DB] App active, reacquiring dict DB...");
          cancelOpenRetry();
          runInit();
        } else {
          askAgainForManifest();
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
      setHasAudioFile(undefined);
      setStrokesDb(null);
      setExtendedDb(null);
      showCourse(null);
      cancelOpenRetry();
    });
    const stopTaking = onDatabaseOffered(takeDatabaseHere);

    // Reacquire DB when tab becomes visible again, and retry background downloads
    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        askAgainForManifest();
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
  }, [
    runInit,
    askAgainForManifest,
    retryBackgroundDownloads,
    takeAndReopen,
    takeDatabaseHere,
    cancelOpenRetry,
    isDictOpening,
  ]);

  const download = useCallback(
    async (m: DictManifest) => {
      if (isReplacingDict.current) return;
      isFirstAskedFor.current = !dictDbRef.current;

      let opening: DictOpen | null = null;
      const lostClaim = () => !!opening && dictOpenRef.current !== opening;
      let isStored = false;
      try {
        setDownloadStatus({ state: "downloading", progress: 0 });

        let openedOld = dictOpenRef.current;
        isReplacingDict.current = "update";
        // Who has one open does not wait for the small one, which would take its place.
        const isUpdate = dictDbRef.current !== null;
        const fetchUpdate: typeof downloadUpdate = async (...args) => {
          // One begun before the app was drawn anew may have brought it since it was offered.
          if (await checkForUpdate(m)) await downloadUpdate(...args);
          didFullFail = false;
        };
        const coming = (isUpdate ? fetchUpdate : downloadDictionary)(
          m,
          (progress) => setDownloadStatus({ state: "downloading", progress }),
          async (status) => {
            if (status !== "saving") return;
            setDownloadStatus({ state: "preparing", isStoring: true });
            openedOld = await openedOldDict();
          },
        ).finally(() => (isReplacingDict.current = false));
        await (isUpdate ? coming : asFirstDownload(coming));
        isStored = true;
        if (isUpdate) updateBgItem("full-dict", { state: "ready", progress: 1 });
        setIsDictOutdated(false);
        isFirstAskedFor.current = false;
        if (Platform.OS !== "web") openedOld = await openedOldDict();

        setDownloadStatus((status) =>
          status.state === "preparing" ? { state: "preparing" } : status,
        );
        // Whoever came back meanwhile opens the new file, and says when it is ready.
        if (dictOpenRef.current && dictOpenRef.current !== openedOld) {
          manifestForBg.current = m;
          return;
        }
        setDownloadStatus({ state: "preparing" });
        opening = claimDictOpen();
        const db = await openClaimedDict(opening, isUpdate);
        openRetryAttempt.current = 0;

        // After a fresh download, run client migrations if DICT_VERSION > base
        if (m.version < DICT_VERSION) {
          console.log(`[DB] Post-download client migrations: v${m.version} → v${DICT_VERSION}`);
          const finalVersion = await runClientDictMigrations(db, m.version, DICT_VERSION, {
            inMemory: Platform.OS === "web",
          });

          // Same as the client-migration path above: web re-applies rather than
          // serializing 120 MB back into IndexedDB.
          if (Platform.OS !== "web") await setLocalVersion(finalVersion);
          if (lostClaim()) return discard(db);
        }

        failedOpens.current = 0;
        dictDbRef.current = db;
        setDictDb(db);
        setIsDownloaded(true);
        setDownloadStatus({ state: "ready" });

        // An update leaves these as they were, and on mobile data nothing else opens them.
        await initInstalledOptionalData();

        // Deferred — SyncProvider calls triggerBackgroundDownloads() after sync
        manifestForBg.current = m;
      } catch (err) {
        // Whoever takes the databases back starts from what was downloaded.
        if (err instanceof DatabaseElsewhereError || lostClaim() || isDatabaseElsewhere()) return;
        console.error("[DB] Download error:", err);
        const kind = classifyOpenError(err);
        if (isStored && dictDbRef.current) {
          setDownloadStatus({ state: "ready", opensAtNextStart: true });
          return;
        }
        if (isStored && kind === "fatal") failedOpens.current += 1;
        setDownloadStatus({
          state: "error",
          message: isOpfsLockError(err)
            ? "opfs-lock"
            : kind === "not-loaded"
              ? whyNotLoaded(err)
              : err instanceof Error
                ? err.message
                : "Download failed",
          mustReload: kind === "not-loaded",
          // The one in use stays, so this is told beside the app.
          update: dictDbRef.current ? m : undefined,
        });
        // Here and not where it is shown, which comes and goes with the start page of the search.
        if (dictDbRef.current) announce("The dictionary was not updated.");
      } finally {
        if (opening) releaseDictOpen(opening);
        // What waited for this, such as the full dictionary, is due now.
        if (bgInitEverRequested.current) bgInitRequested.current = true;
        maybeStartBackgroundDownloads();
      }
    },
    [
      claimDictOpen,
      initInstalledOptionalData,
      maybeStartBackgroundDownloads,
      openClaimedDict,
      openedOldDict,
      releaseDictOpen,
      updateBgItem,
    ],
  );

  const startDownload = useCallback(async () => {
    if (manifest) await download(manifest);
  }, [manifest, download]);

  const retryManifest = useCallback(async () => {
    if (isReplacingDict.current === "full") {
      // It is on its way, so only the installed one can be opened meanwhile. If that is being
      // tried already, the error stays, as an open that never ends would tell of nothing.
      if (!isDictOpening()) setDownloadStatus({ state: "checking" });
      return runInit();
    }
    setDownloadStatus({ state: "checking" });
    // Another window beside this one may have brought one, and this one was never told. If that
    // cannot be known, the start tells why.
    const isBrought = () =>
      neededAtStart().then(
        ({ action }) => action.type !== "full-download",
        () => true,
      );
    // In a browser one that is stored may well open now, as after a reload. A phone has tried that.
    const mayOpen = Platform.OS === "web" && failedOpens.current < 2;
    if ((isFirstAskedFor.current || mayOpen) && (await isBrought())) return runInit();
    // One that does not open may have to be downloaded anew.
    setIsDownloaded(false);
    const m = await offerFirstDownload();
    // Whoever had begun the download has pressed its button already.
    if (!m || !isFirstAskedFor.current) return;
    // Or while the list of the files was on its way.
    await ((await isBrought()) ? runInit() : download(m));
  }, [isDictOpening, offerFirstDownload, runInit, download]);

  return (
    <DatabaseContext.Provider
      value={{
        dictDb,
        audioDb,
        recordings,
        deleteAudioFile: hasAudioFile && audioPacks ? deleteAudioFile : null,
        strokesDb,
        extendedDb,
        course,
        courseDownload,
        fullDownload,
        optionalDataSource,
        isReady,
        isDownloaded,
        isDictOutdated,
        downloadStatus,
        backgroundStatus,
        startDownload,
        retryManifest,
        triggerBackgroundDownloads,
        retryBackgroundDownloads: retryDownloadsNow,
        takeDatabaseHere,
      }}
    >
      {children}
    </DatabaseContext.Provider>
  );
}
