import React, { createContext, useContext, useEffect, useRef, useCallback, useState } from "react";
import { AppState, Platform } from "react-native";
import { useUserDb } from "./user-provider";
import { IsUserDbOpeningContext, UserDbContext } from "./user-db-context";
import {
  isClosedUserDbConnectionError,
  isServerFullError,
  isStorageFullError,
  serverRefusalMessage,
} from "./db-errors";
import { reportStorageFull } from "./storage-full";
import { useDatabase } from "./provider";
import { addStudiedWords } from "@/lib/studied-words";
import { createTursoClient, isSyncEnabled } from "./turso-client";
import { requireKnownCloud } from "./lost-cloud";
import { emptyCloud } from "./empty-cloud";
import { forgetTursoToken, getCloudAccess, type CloudAccess } from "@/lib/turso-token";
import { env } from "@/lib/env";
import { NoDatabaseYetError } from "@/lib/no-database";
import { SYNC_UNAVAILABLE } from "@/lib/sync-unavailable";
import {
  forgetNothingElsewhere,
  isNothingElsewhere,
  noteNothingElsewhere,
} from "@/lib/nothing-elsewhere";
import { withLimit } from "@/lib/with-limit";
import { sync, isNetworkError, noteClockSetBack, type SyncResult } from "./sync-engine";
import {
  changeDataOwner,
  getDataOwner,
  mayBeAnothers,
  requireOwner,
  setDataOwner,
} from "./data-owner";
import { moveCardsInCloud } from "./moved-cards";
import {
  hasLocalData,
  resetLocalUserData,
  takeNothingAsSent,
  wipeAccountData,
} from "./sync-helpers";
import { forgetPutAside } from "./phone-recovery";
import { getSyncMeta, setSyncMeta, writeForSure } from "./sync-local";
import { isTooEarly, nextBackoff, noteBackoff, readBackoff, type Backoff } from "./sync-backoff";
import { pauseSync, requireNoSyncPause, SyncPausedError } from "./sync-pause";
import {
  hasChangedSince,
  thisMoment,
  hasRefusedChanges,
  hasUnsentChanges,
  needsCloud,
  noteRemovedBooks,
  queueUnsentChanges,
} from "./unsent-changes";
import { captureException } from "@/lib/sentry";
import { hydrateUserStores } from "@/lib/hydrate-user-stores";
import type { Client } from "@libsql/client/web";

/** What becomes of this device's data when the cloud has some too. */
export type SyncChoice = "merge" | "use-cloud";
/** To the same question after the first sign-in, which can also be left without an answer. */
export type FirstSyncAnswer = SyncChoice | "sign-out";

interface SyncContextType {
  syncStatus: "disabled" | "idle" | "syncing" | "error";
  syncProgress: number;
  syncLabel: string;
  lastSyncAt: string | null;
  /** When a sync last brought rows, or failed and may have. Can come before `lastSyncAt`. */
  lastPullAt: string | null;
  lastError: string | null;
  /** Whether it is told now: for 15 seconds, or until the next sync starts. */
  isErrorShown: boolean;
  /** `compareNow` when the user asked for a sync, rather than changed something. */
  triggerSync: (compareNow?: boolean) => Promise<SyncResult>;
  markDirty: () => void;
  /** For a change that a later `markDirty()` announces, as the clock may be right by then. */
  noteClock: () => void;
  isDirty: boolean;
  syncWithChoice: (choice: SyncChoice) => Promise<void>;
  /**
   * Clear this device and download everything again. Throws if the cloud does not answer, or
   * something is changed here meanwhile, and nothing is cleared then. Or the download fails.
   */
  replaceWithCloud: (options?: ReplaceOptions) => Promise<void>;
  withoutSync: <T>(task: () => Promise<T>) => Promise<T>;
  /**
   * Remove all that the cloud has of this account, for good. Throws if some of it may be left.
   * Call it inside `withoutSync()`. After a pause (`endSyncPause()` ends it) the next sync sends
   * this device's data again, if the account still exists by then. False if the cloud is
   * not available at the moment: what it still has then goes once the account is deleted.
   */
  clearCloud: () => Promise<boolean>;
  isSilentSync: boolean;
  tursoClient: Client | null;
  needsReconciliation: boolean;
  /** With `needsReconciliation`: the other account may have changes the cloud lacks. */
  hasUnsentChanges: boolean;
  /** Why the last answer to either question could not be carried out. */
  switchError: string | null;
  resolveReconciliation: (proceed: boolean) => void;
  needsFirstSyncChoice: boolean;
  resolveFirstSyncChoice: (answer: FirstSyncAnswer) => void;
  /** What an answer to either question sets off, while the screens still have no database. */
  answering: "sign-out" | "prepare" | null;
  /** The screens have waited for the database longer than any sound one takes to open. */
  isLibraryLate: boolean;
  /** A sync has failed, and none has brought this account's data to this device. */
  isFirstSyncLate: boolean;
}

interface ReplaceOptions {
  /** Aborted if the user has thought better of it. */
  signal?: AbortSignal;
  /** Given, what is unsent is sent first, and this asked if that did not work for all of it. */
  mayLose?: (reason?: string) => Promise<boolean>;
}

interface SyncRequest {
  /** The user asked for it, so they are also told if there is no connection. */
  asked?: boolean;
  silent?: boolean;
  /** Look for other devices' changes now, though it can read the whole library. */
  compareNow?: boolean;
  /** Find all that was never sent, as this device is cleared next. */
  beforeClearing?: boolean;
}

/** The requests made during a sync, as one, and what becomes of it. */
interface QueuedSync {
  request: Required<SyncRequest>;
  result: Promise<SyncResult>;
  settle: (result: Promise<SyncResult>) => void;
}

/** Why a request to the cloud failed, for the user. */
const reasonOf = (err: unknown) => {
  if (/timed out/i.test(String(err)))
    return "The cloud did not answer in time. The connection may be too slow.";
  if (isNetworkError(err)) return "There is no connection to the cloud.";
  // The client wraps what came instead of a new token.
  if (String(err).includes(SYNC_UNAVAILABLE)) return SYNC_UNAVAILABLE;
  return serverRefusalMessage(err) ?? (err instanceof Error ? err.message : String(err));
};

/** Whether somebody can read the banner. A sync also begins as the app is left. */
const isInView = () =>
  Platform.OS === "web"
    ? document.visibilityState === "visible"
    : AppState.currentState !== "background" && AppState.currentState !== "inactive";

const noopResult: SyncResult = { ok: true, pulled: 0, pushed: 0 };
export const SYNC_INTERVAL_MS = 30_000; // Sync loop cadence (30s)
const CONNECT_LIMIT_MS = 10_000; // Clerk alone can go on trying for minutes
export const FORCE_SYNC_EVERY_N = 10; // Every Nth tick, sync unconditionally (10 × 30s = 5 min)
const LAST_SYNC_COMPLETED_AT_KEY = "last_sync_completed_at";
/** That what the cloud had is on this device, though no sync may have got to its end since. */
const HAS_PULLED_KEY = "has_pulled_all";

/** Pure decision: should the sync loop fire on this tick? */
export function shouldSyncOnTick(tick: number, isDirty: boolean, forceEveryN: number): boolean {
  return isDirty || tick >= forceEveryN;
}

/** Less than no time has passed if the clock was set back, and then nobody knows how much. */
const isRecent = (elapsedMs: number, withinMs = SYNC_INTERVAL_MS) =>
  elapsedMs >= 0 && elapsedMs < withinMs;

/** Pure decision: what should happen on app state change? */
export function getStateChangeAction(
  state: "active" | "background",
  isDirty: boolean,
  elapsedMs: number,
  syncIntervalMs: number,
): "visible" | "silent" | "skip" {
  if (state === "active") {
    return isDirty || !isRecent(elapsedMs, syncIntervalMs) ? "visible" : "skip";
  }
  // Going to background
  return isDirty ? "silent" : "skip";
}

const SyncContext = createContext<SyncContextType>({
  syncStatus: "disabled",
  syncProgress: 0,
  syncLabel: "",
  lastSyncAt: null,
  lastPullAt: null,
  lastError: null,
  isErrorShown: false,
  triggerSync: async () => noopResult,
  markDirty: () => {},
  noteClock: () => {},
  isDirty: false,
  syncWithChoice: async () => {},
  replaceWithCloud: async () => {},
  withoutSync: (task) => task(),
  clearCloud: async () => true,
  isSilentSync: false,
  tursoClient: null,
  needsReconciliation: false,
  hasUnsentChanges: false,
  switchError: null,
  resolveReconciliation: () => {},
  needsFirstSyncChoice: false,
  resolveFirstSyncChoice: () => {},
  answering: null,
  isLibraryLate: false,
  isFirstSyncLate: false,
});

/**
 * Two years of data took 18 seconds, on a busy disk and with every index and both repairs still to
 * be made. To start again then loses little of that: each step that is done stays done.
 */
const LATE_AFTER_S = 30;

/** Counts the seconds rather than look at the clock, as a phone stops the app in the background. */
function useIsLate(isOpening: boolean): boolean {
  const [isLate, setIsLate] = useState(false);
  useEffect(() => {
    if (!isOpening) return;
    let seconds = 0;
    const timer = setInterval(() => ++seconds === LATE_AFTER_S && setIsLate(true), 1000);
    return () => {
      clearInterval(timer);
      setIsLate(false);
    };
  }, [isOpening]);
  return isOpening && isLate;
}

export function useSync() {
  return useContext(SyncContext);
}

interface SyncProviderProps {
  userId: string;
  /** `useIsAccountConfirmed()`: until then nothing is decided about data that is not known as theirs. */
  isAccountConfirmed: boolean;
  onSignOut?: () => Promise<void>;
  getToken: (options?: { skipCache?: boolean }) => Promise<string | null>;
  children: React.ReactNode;
}

/**
 * Holds one account's sync state. Mount it with a `key` per account: whether the
 * device's data is this account's must never carry over to the next one.
 */
export function SyncProvider({
  userId,
  isAccountConfirmed,
  onSignOut,
  getToken,
  children,
}: SyncProviderProps) {
  const userDb = useUserDb();
  const userDbRef = useRef(userDb);
  userDbRef.current = userDb;
  const { dictDb, triggerBackgroundDownloads } = useDatabase();
  const dictDbRef = useRef(dictDb);
  dictDbRef.current = dictDb;
  const isRealUser = userId !== "local" && isSyncEnabled();
  const [syncStatus, setSyncStatus] = useState<SyncContextType["syncStatus"]>(
    isRealUser ? "idle" : "disabled",
  );
  const [lastSyncAt, setLastSyncAt] = useState<string | null>(null);
  const [lastPullAt, setLastPullAt] = useState<string | null>(null);
  const [syncProgress, setSyncProgress] = useState(0);
  const [syncLabel, setSyncLabel] = useState("");
  const [lastError, setLastError] = useState<string | null>(null);
  const [needsReconciliation, setNeedsReconciliation] = useState(false);
  const [unsentChanges, setUnsentChanges] = useState(false);
  const [switchError, setSwitchError] = useState<string | null>(null);
  const [accountChecks, setAccountChecks] = useState(0);
  const checkFailedRef = useRef(false);
  const [needsFirstSyncChoice, setNeedsFirstSyncChoice] = useState(false);
  const [answering, setAnswering] = useState<SyncContextType["answering"]>(null);
  // The database found to hold this account's data. Until then the screens get none:
  // what they showed and wrote could be another account's.
  const [settledDb, setSettledDb] = useState<typeof userDb>(null);
  const reconciled = !!userDb && settledDb === userDb;
  // It stays so for as long as this account is here, as a question may be open.
  const wasConfirmedRef = useRef(false);
  wasConfirmedRef.current ||= isAccountConfirmed;
  const isConfirmed = wasConfirmedRef.current;
  // The database found to hold no data of this account, which is not confirmed yet. Until it
  // is, everything goes on as if nobody was signed in.
  const [waitingDb, setWaitingDb] = useState<typeof userDb>(null);
  const isWaiting = !isConfirmed && !!userDb && waitingDb === userDb;
  const hasWaited = isConfirmed && waitingDb !== null;
  const isAsking = needsFirstSyncChoice || needsReconciliation;
  const isSettling = isRealUser && !!userDb && !reconciled && !isWaiting && !isAsking;
  const isLibraryLate = useIsLate(useContext(IsUserDbOpeningContext) || isSettling);

  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const syncingRef = useRef(false);
  const queuedUnsentRef = useRef(false);
  const tursoRef = useRef<Client | null>(null);
  const [tursoClient, setTursoClient] = useState<Client | null>(null);
  /** Raised by each try to remove all from the cloud, whether or not it was told or that worked. */
  const clearingsRef = useRef(0);
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const loopTickRef = useRef(0);
  const dirtyRef = useRef(false);
  /** Counts changes, so that a sync can tell whether one was made while it ran. */
  const changesRef = useRef(0);
  /** A sync waits for its connection. Unlike `syncingRef` it holds nothing else up. */
  const connectingRef = useRef(false);
  /** A sync that did not get through, to be tried again at the next tick. */
  const retryRef = useRef<SyncRequest | null>(null);
  /** The last failure, so that the loop does not announce it again at every tick. */
  const failureRef = useRef<{ error: string; told: boolean } | null>(null);
  /** Since the cloud had nothing for the account, until a sync gets through or a deletion reaches it. */
  const backoffRef = useRef<Backoff | null>(null);
  const lastSyncCompletedRef = useRef(0);
  /** Whether this device has had all that the cloud has, or knows that it has nothing. */
  const hasPulledRef = useRef(true);
  const [isFirstSyncLate, setIsFirstSyncLate] = useState(false);
  const [isDirtyState, setIsDirtyState] = useState(false);
  const [isSilentSync, setIsSilentSync] = useState(false);
  // Len-1 sync queue: if a sync is requested while one is in progress, queue it.
  // If the queued entry was ever non-silent, it stays non-silent (sticky).
  const pendingSyncRef = useRef<QueuedSync | null>(null);
  const runQueuedSync = useCallback(() => {
    const queued = pendingSyncRef.current;
    pendingSyncRef.current = null;
    queued?.settle(doSyncRef.current(queued.request));
  }, []);

  // Keep getToken in a ref to avoid re-running effects when its identity changes
  const getTokenRef = useRef(getToken);
  getTokenRef.current = getToken;

  /** Whether the last try to get a token failed. */
  const lacksTokenRef = useRef(false);
  /** Also asked for during a sync, if the server refuses the token in use. */
  const requestAccess = useCallback(
    async (refused?: string, mustExist = false): Promise<CloudAccess> => {
      lacksTokenRef.current = true;
      // A token that comes too late is stored, and the next sync finds it.
      const access = await withLimit(
        getCloudAccess(
          userId,
          (options) => getTokenRef.current(options),
          env.API_BASE_URL!,
          refused,
          mustExist,
        ),
        CONNECT_LIMIT_MS,
      );
      lacksTokenRef.current = false;
      return access;
    },
    [userId],
  );

  /**
   * The account's database in the cloud. Each sync asks for a token until it has one. Without a
   * database one is made, or `NoDatabaseYetError` thrown if it `mustExist`.
   */
  const connect = useCallback(
    async (mustExist = false): Promise<Client> => {
      if (tursoRef.current) return tursoRef.current;
      const clearings = clearingsRef.current;
      const access = await requestAccess(undefined, mustExist);
      const client = createTursoClient(access, (refused) => requestAccess(refused));
      // Asked for before the pause, it could sync during it, or outlive the account.
      if (clearings !== clearingsRef.current) throw new SyncPausedError();
      tursoRef.current = client;
      setTursoClient(client);
      return client;
    },
    [requestAccess],
  );

  /** Throws unless the cloud does this for the account now. For before anything is cleared. */
  const requireCloud = useCallback(
    async (work: (turso: Client) => Promise<unknown> = (turso) => turso.execute("SELECT 1")) => {
      try {
        await withLimit(connect().then(work), CONNECT_LIMIT_MS);
      } catch (err) {
        // Without that cause, or the server's lack of space would pass for this device's.
        const cause = isServerFullError(err) ? undefined : err;
        throw new Error(`Nothing on this device was cleared. ${reasonOf(err)}`, { cause });
      }
    },
    [connect],
  );

  // Check dirty flag and trigger initial sync (waits for reconciliation)
  useEffect(() => {
    if (!isRealUser || !reconciled || !userDb) return;
    let cancelled = false;
    (async () => {
      let dirtyRow: { value: string } | null = null;
      let lastSyncRow: { value: string } | null = null;
      let hasPulled: string | null = null;
      const hasNothing = await isNothingElsewhere(userId);
      try {
        [dirtyRow, lastSyncRow, backoffRef.current, hasPulled] = await Promise.all([
          userDb.getFirstAsync<{ value: string }>("SELECT value FROM sync_meta WHERE key = ?", [
            "sync_dirty",
          ]),
          userDb.getFirstAsync<{ value: string }>("SELECT value FROM sync_meta WHERE key = ?", [
            LAST_SYNC_COMPLETED_AT_KEY,
          ]),
          readBackoff(userDb),
          getSyncMeta(userDb, HAS_PULLED_KEY),
        ]);
      } catch (err) {
        if (cancelled || userDbRef.current !== userDb || isClosedUserDbConnectionError(err)) return;
        console.error("[SyncProvider] Initial dirty check failed:", err);
        setSyncStatus("error");
        setLastError(String(err));
        return;
      }
      if (cancelled) return;
      hasPulledRef.current = !!lastSyncRow || !!hasPulled || hasNothing;
      const wasDirty = !!dirtyRow;
      if (wasDirty) {
        dirtyRef.current = true;
        setIsDirtyState(true);
        doSyncRef.current({ compareNow: true });
      } else {
        // Skip if last sync was within the sync interval
        const elapsed = lastSyncRow ? Date.now() - new Date(lastSyncRow.value).getTime() : Infinity;
        if (isRecent(elapsed)) {
          // Deleting data needs the client before the next sync does.
          requireNoSyncPause(userDb)
            .then(() => connect())
            .catch(() => (retryRef.current ??= { silent: true }));
          return;
        }
        doSyncRef.current({ compareNow: true });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [connect, isRealUser, reconciled, userDb, userId]);

  // Check for account change before first sync
  useEffect(() => {
    if (!isRealUser || !userDb) return;

    let cancelled = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const check = async () => {
      const currentDb = userDb;
      const owner = await getDataOwner(currentDb);
      if (cancelled || userDbRef.current !== currentDb) return;

      if (owner === userId) {
        // Same user — proceed
        setSettledDb(currentDb);
      } else if (!isConfirmed) {
        // Asked again as soon as it is
        setWaitingDb(currentDb);
      } else if (!owner) {
        // First sign-in — check for local data
        const localData = (await hasLocalData(currentDb)) || (await mayBeAnothers(currentDb));
        if (cancelled || userDbRef.current !== currentDb) return;
        if (localData) {
          setNeedsFirstSyncChoice(true);
        } else {
          await setDataOwner(currentDb, userId);
          setSettledDb(currentDb);
        }
      } else {
        // Different user — need reconciliation
        const unsent = await hasUnsentChanges(currentDb).catch(() => true);
        if (cancelled || userDbRef.current !== currentDb) return;
        setUnsentChanges(unsent);
        setNeedsReconciliation(true);
      }
      setAnswering(null);
      if (!checkFailedRef.current) return;
      checkFailedRef.current = false;
      setSyncStatus("idle");
      setLastError(null);
    };
    check().catch((err) => {
      if (cancelled || isClosedUserDbConnectionError(err)) return;
      if (!checkFailedRef.current) captureException(err, { tags: { type: "account_switch" } });
      checkFailedRef.current = true;
      setAnswering(null);
      setSyncStatus("error");
      setLastError(err instanceof Error ? err.message : String(err));
      // The screens get no database before this has worked. There may be room again soon.
      retry = setTimeout(() => setAccountChecks((n) => n + 1), SYNC_INTERVAL_MS);
    });

    return () => {
      cancelled = true;
      clearTimeout(retry);
    };
  }, [userId, isRealUser, isConfirmed, userDb, accountChecks]);

  const resolveReconciliation = useCallback(
    async (proceed: boolean) => {
      // The session can end while the question is on screen.
      if (!mountedRef.current) return;
      setNeedsReconciliation(false);
      setAnswering(proceed ? "prepare" : "sign-out");
      try {
        if (!proceed) {
          // Clerk waits for its server without end.
          if (onSignOut) await withLimit(onSignOut(), CONNECT_LIMIT_MS);
          return;
        }
        // Not the database of the render that asked: it may be closed by now.
        const db = userDbRef.current;
        if (!db) throw new Error("The database is not open.");
        await changeDataOwner(db, userId, wipeAccountData);
        forgetPutAside();
        await hydrateUserStores(db);
        setSettledDb(db);
        setAnswering(null);
      } catch (err) {
        if (!mountedRef.current) return;
        captureException(err, { tags: { type: "account_switch" } });
        const reason = err instanceof Error ? err.message : String(err);
        const noAnswer = "there was no answer. Check your connection.";
        setSwitchError(
          proceed
            ? `The data could not be cleared: ${reason}`
            : `Could not sign out: ${isNetworkError(err) ? noAnswer : reason}`,
        );
        setAccountChecks((n) => n + 1);
      }
    },
    [userId, onSignOut],
  );

  const resolveFirstSyncChoice = useCallback(
    async (choice: FirstSyncAnswer) => {
      if (!userDb) return;
      setNeedsFirstSyncChoice(false);
      if (choice === "sign-out") return resolveReconciliation(false);
      setAnswering("prepare");
      try {
        if (choice === "use-cloud") await requireCloud();
        await changeDataOwner(userDb, userId, async (tx) => {
          // Wipe local, pull from cloud
          if (choice === "use-cloud") await wipeAccountData(tx);
          // "merge" — just proceed with normal sync (LWW + append)
        });
        if (choice === "use-cloud") await hydrateUserStores(userDb);
        setSettledDb(userDb);
        setAnswering(null);
      } catch (err) {
        if (!mountedRef.current) return;
        if (!isNetworkError((err as Error).cause))
          captureException(err, { tags: { type: "first_sync_choice" } });
        // What failed came after the answer was carried out, so it must not be asked again.
        if ((await getDataOwner(userDb).catch(() => null)) === userId) {
          if (!mountedRef.current) return;
          setSettledDb(userDb);
          setAnswering(null);
          return;
        }
        if (!mountedRef.current) return;
        const reason = err instanceof Error ? err.message : String(err);
        setSwitchError(`That did not work: ${reason}`);
        setNeedsFirstSyncChoice(true);
        setAnswering(null);
      }
    },
    [userId, userDb, requireCloud, resolveReconciliation],
  );

  const noteClock = useCallback(() => {
    if (userDb) noteClockSetBack(userDb, tursoRef.current).catch(() => {});
  }, [userDb]);

  const markDirty = useCallback(() => {
    changesRef.current++;
    // Now, as the clock can be right again before a sync is tried.
    noteClock();
    if (!userDb || dirtyRef.current) return;
    dirtyRef.current = true;
    setIsDirtyState(true);
    userDb
      .runAsync("INSERT OR REPLACE INTO sync_meta (key, value) VALUES (?, ?)", ["sync_dirty", "1"])
      .catch(() => {});
  }, [userDb, noteClock]);

  // Run a task that rewrites the tables with no sync before it is over. A sync
  // asked for meanwhile is queued, as it is behind another sync.
  const withoutSync = useCallback(
    async <T,>(task: () => Promise<T>): Promise<T> => {
      while (syncingRef.current) await new Promise((r) => setTimeout(r, 100));
      syncingRef.current = true;
      try {
        return await task();
      } finally {
        syncingRef.current = false;
        runQueuedSync();
      }
    },
    [runQueuedSync],
  );

  const replaceWithCloud = useCallback(
    async ({ signal, mayLose }: ReplaceOptions = {}) => {
      // Until then the data may be another account's, and no sync would send or fetch any.
      if (!userDb || !reconciled)
        throw new Error(
          "Nothing on this device was cleared, as its data is not ready for this account yet.",
        );
      await requireNoSyncPause(userDb).catch((err) => {
        throw new Error(`Nothing on this device was cleared. ${reasonOf(err)}`, { cause: err });
      });
      // Nobody waits for it any more, and it must not speak to the next account.
      const isOver = () => !!signal?.aborted || !mountedRef.current;
      let cleared = false;
      try {
        let asked = await thisMoment(userDb);
        // Before waiting for any sync, as one takes minutes to give up if the cloud never answers.
        await requireCloud();
        if (mayLose) {
          const sent = await doSyncRef.current({
            asked: true,
            compareNow: true,
            beforeClearing: true,
          });
          if (isOver()) return;
          // Outside withoutSync(), as the answer can take any time.
          if (!sent.ok || (await hasRefusedChanges(userDb))) {
            // That sync may have dated rows itself, and the user can lose what it left unsent.
            asked = await thisMoment(userDb);
            if (!(await mayLose(sent.error))) return;
          }
        }
        // A sync still running would record as compared what is wiped here.
        await withoutSync(async () => {
          // Again, as all of that may have taken long.
          await requireCloud();
          await requireCloud((turso) => moveCardsInCloud(userDb, turso));
          await requireCloud((turso) => requireKnownCloud(userDb, turso));
          if (isOver()) return;
          await resetLocalUserData(userDb, async (tx) => {
            await requireNoSyncPause(tx);
            if (await hasChangedSince(tx, asked))
              throw new Error(
                "Nothing on this device was cleared, as something was changed on it meanwhile. Please try again.",
              );
          });
          cleared = true;
          hasPulledRef.current = false;
          dirtyRef.current = false;
          setIsDirtyState(false);
          await hydrateUserStores(userDb);
        });
      } catch (err) {
        if (isOver() && !cleared) return;
        throw err;
      }
      if (!cleared) return;
      const { ok, error } = await doSyncRef.current({ asked: true, compareNow: true });
      if (ok || !mountedRef.current) return;
      retryRef.current ??= { silent: true };
      throw new Error(
        `This device was cleared, but the download failed: ${error} It is tried again while the app is open.`,
      );
    },
    [userDb, reconciled, withoutSync, requireCloud],
  );

  const endBackoff = useCallback(() => {
    if (userDb && backoffRef.current) noteBackoff(userDb, null).catch(() => {});
    backoffRef.current = null;
  }, [userDb]);

  const clearCloud = useCallback(async () => {
    if (!isRealUser) throw new Error("This app does not sync, so it cannot clear the cloud.");
    if (!userDb || !reconciled)
      throw new Error("The data on this device is not ready for this account yet.");
    // First, or the device would go on as if the cloud had it all, should the app end now.
    const noteCleared = () =>
      writeForSure(userDb, async (tx) => {
        await takeNothingAsSent(tx);
        await pauseSync(tx);
        clearingsRef.current += 1;
        // The cloud may lack everything from now on, whether or not something is changed here.
        retryRef.current ??= { silent: true };
      });
    let isEmptied = true;
    try {
      const turso = await withLimit(connect(true), CONNECT_LIMIT_MS).catch((err) => {
        if (err instanceof NoDatabaseYetError) return null;
        throw new Error(`Nothing on this device was cleared. ${reasonOf(err)}`, { cause: err });
      });
      if (turso) await requireCloud();
      // If the account stays after all, what goes now is not to wait for hours to be sent again.
      endBackoff();
      await (turso ? emptyCloud(turso, noteCleared) : noteCleared());
    } catch (err) {
      const reason = reasonOf(err);
      if (!reason.includes(SYNC_UNAVAILABLE)) throw new Error(reason, { cause: err });
      // That can last for weeks, and nobody has to wait so long to delete an account.
      isEmptied = false;
      await noteCleared();
    }
    // From here on only an account that still exists gets to the cloud.
    tursoRef.current = null;
    setTursoClient(null);
    await forgetTursoToken(userId);
    return isEmptied;
  }, [connect, endBackoff, isRealUser, reconciled, requireCloud, userDb, userId]);

  const syncWithChoice = useCallback(
    async (choice: SyncChoice) => {
      if (!userDb) return;
      if (choice === "use-cloud") return replaceWithCloud();
      // "merge" — trigger a visible sync
      await doSyncRef.current({ asked: true, compareNow: true });
    },
    [userDb, replaceWithCloud],
  );

  // Periodic sync loop (30s), started anew after a sync that succeeded or whose failure
  // was announced. Dirty-gated, with an unconditional sync every Nth tick.
  const resetInterval = useCallback(() => {
    if (intervalRef.current) clearInterval(intervalRef.current);
    loopTickRef.current = 0;
    intervalRef.current = setInterval(() => {
      // A sync queued here would start as the running one fails, and hide the reason.
      if (syncingRef.current || connectingRef.current) return;
      loopTickRef.current += 1;
      const due = dirtyRef.current || !!retryRef.current;
      if (shouldSyncOnTick(loopTickRef.current, due, FORCE_SYNC_EVERY_N)) {
        loopTickRef.current = 0;
        doSyncRef.current(retryRef.current ?? { silent: true });
      }
    }, SYNC_INTERVAL_MS);
  }, []);

  // We need a ref to doSync so resetInterval and the interval callback
  // always call the latest version without a circular dep.
  const doSyncRef = useRef<(request: SyncRequest) => Promise<SyncResult>>(async () => noopResult);

  const doSync = useCallback(
    async ({
      asked = false,
      silent = false,
      compareNow = false,
      beforeClearing = false,
    }: SyncRequest): Promise<SyncResult> => {
      if (!isRealUser || !userDb || !reconciled || !mountedRef.current) return noopResult;
      if (!asked && isTooEarly(backoffRef.current)) {
        retryRef.current ??= { silent: true, compareNow };
        // Settings says so, and the downloads wait for how the first sync ends.
        setLastError(SYNC_UNAVAILABLE);
        if (!hasPulledRef.current) setIsFirstSyncLate(true);
        return { ok: false, error: SYNC_UNAVAILABLE, pulled: 0, pushed: 0 };
      }

      // If sync in progress, queue this request (len-1 queue, sticky non-silent)
      if (syncingRef.current || connectingRef.current) {
        const prev = pendingSyncRef.current;
        const request = {
          asked: asked || (prev?.request.asked ?? false),
          silent: silent && (prev?.request.silent ?? true),
          compareNow: compareNow || (prev?.request.compareNow ?? false),
          beforeClearing: beforeClearing || (prev?.request.beforeClearing ?? false),
        };
        if (prev) {
          prev.request = request;
          return prev.result;
        }
        let settle!: QueuedSync["settle"];
        const result = new Promise<SyncResult>((resolve) => (settle = resolve));
        pendingSyncRef.current = { request, result, settle };
        return result;
      }

      setIsSilentSync(silent);
      setSyncStatus("syncing");
      setSyncProgress(0);
      setSyncLabel("");

      const fail = (err: unknown): SyncResult => {
        const offline = isNetworkError(err);
        const error = reasonOf(err);
        const unreached = offline || !tursoRef.current;
        // One that waited shares the failure, or it would fail at once and take the message
        // away. Unless the user waits for it and not for this one: it may get through now.
        let waited = unreached ? pendingSyncRef.current : null;
        if (waited && ((waited.request.asked && !asked) || (!waited.request.silent && silent)))
          waited = null;
        if (waited) {
          pendingSyncRef.current = null;
          compareNow ||= waited.request.compareNow;
        }
        // A comparison can read the whole library, so only one more try makes it at once.
        // Without a token that is taken (401) too, as nothing says when one can be had.
        const isRefused = lacksTokenRef.current || /HTTP status 401/.test(error);
        if (unreached || err instanceof SyncPausedError || isRefused)
          retryRef.current = { silent: true, compareNow: compareNow && !silent };
        const before = failureRef.current?.error === error ? failureRef.current : null;
        // No access is announced only if it lasts: a new account's database takes a moment.
        const hasLasted = !!tursoRef.current || !!backoffRef.current;
        const worthTelling = before ? !before.told || !silent : hasLasted;
        const isUnavailable = error === SYNC_UNAVAILABLE;
        const wasTold = isUnavailable && !!backoffRef.current?.isTold;
        const tell = asked || (!offline && worthTelling && !wasTold);
        const isRead = tell && (!isUnavailable || isInView());
        if (isUnavailable && mountedRef.current) {
          backoffRef.current = nextBackoff(backoffRef.current, isRead, asked);
          noteBackoff(userDb, backoffRef.current).catch(() => {});
        }
        if (asked || !offline) failureRef.current = { error, told: isRead || !!before?.told };
        // Being offline is no news by itself, but it replaces an older reason.
        setLastError((last) => (asked || !offline || last ? error : null));
        setSyncStatus(tell ? "error" : "idle");
        if (!hasPulledRef.current && (offline || tell || backoffRef.current))
          setIsFirstSyncLate(true);
        if (isStorageFullError(err)) reportStorageFull(err);
        // The next try takes the banner away, so it must not come at once.
        if (tell && mountedRef.current) resetInterval();
        const failed: SyncResult = { ok: false, error, pulled: 0, pushed: 0 };
        waited?.settle(Promise.resolve(failed));
        return failed;
      };

      const clearDirty = (changesBefore: number) => {
        // A change made since the sync began may have come too late for it
        if (changesRef.current === changesBefore) {
          dirtyRef.current = false;
          setIsDirtyState(false);
          userDb.runAsync("DELETE FROM sync_meta WHERE key = ?", ["sync_dirty"]).catch(() => {});
        }
      };
      const notePulled = () => {
        hasPulledRef.current = true;
        setIsFirstSyncLate(false);
      };
      const noteSuccess = () => {
        setSyncStatus("idle");
        failureRef.current = null;
        notePulled();
        endBackoff();
        setLastError(null);
        setLastSyncAt(new Date().toISOString());
        lastSyncCompletedRef.current = Date.now();
        // Reset the periodic interval so 1min countdown starts fresh
        if (mountedRef.current) resetInterval();
      };

      retryRef.current = null;
      connectingRef.current = true;
      const changesBeforeConnecting = changesRef.current;
      let turso: Client;
      try {
        // Now, as there may be no connection for as long as the clock is behind.
        await noteClockSetBack(userDb, tursoRef.current);
        await requireNoSyncPause(userDb);
        // That can wait for a long write, and the next account may be here by now.
        if (!mountedRef.current) {
          connectingRef.current = false;
          runQueuedSync();
          return noopResult;
        }
        turso = await connect(!(await needsCloud(userDb)));
      } catch (err) {
        connectingRef.current = false;
        setIsSilentSync(false);
        // No device has sent anything, and this one has nothing to send: all is in sync.
        const isNothingYet = err instanceof NoDatabaseYetError;
        if (isNothingYet && mountedRef.current) {
          clearDirty(changesBeforeConnecting);
          noteSuccess();
          void noteNothingElsewhere(userId);
        }
        const failed = isNothingYet ? noopResult : fail(err);
        if (!syncingRef.current) runQueuedSync();
        return failed;
      }
      connectingRef.current = false;
      // Work in withoutSync() does not wait for a connection, so it may have begun.
      if (syncingRef.current)
        return doSyncRef.current({ asked, silent, compareNow, beforeClearing });

      syncingRef.current = true;
      try {
        const changesBefore = changesRef.current;
        if (!mountedRef.current) return noopResult;
        await requireOwner(userDb, userId);
        try {
          if (!queuedUnsentRef.current) await queueUnsentChanges(userDb, turso);
          await noteRemovedBooks(userDb, turso);
        } catch (err) {
          if (isNetworkError(err) || isClosedUserDbConnectionError(err)) throw err;
          // Anything else must not stop the sync, which may be what repairs it.
          console.warn("[SyncProvider] Preparing the sync failed:", err);
          captureException(err, { tags: { type: "sync" } });
        }
        queuedUnsentRef.current = true;
        let pulledRowsAppliedDuringSync = 0;
        const result = await sync(userDb, turso, {
          userId,
          background: !compareNow,
          beforeClearing,
          onProgress: setSyncProgress,
          onLabel: setSyncLabel,
          onCardsPulled: async () => {
            if (dictDbRef.current)
              await addStudiedWords(userDb, dictDbRef.current).catch((err) =>
                console.warn("[SyncProvider] Adding studied words to the lists failed:", err),
              );
          },
          onPullApplied: async (pulledRows) => {
            pulledRowsAppliedDuringSync = pulledRows;
            setLastPullAt(new Date().toISOString());
            await noteRemovedBooks(userDb, turso).catch((err) =>
              console.warn("[SyncProvider] Noting removed books failed:", err),
            );
            await hydrateUserStores(userDb);
          },
          onAllPulled: async () => {
            if (hasPulledRef.current) return;
            notePulled();
            // A device without room can still send what it has.
            await setSyncMeta(userDb, HAS_PULLED_KEY, "1").catch(() => {});
          },
        });
        // The push takes a row instead of sending its own if the cloud has a newer one, and a
        // sync that failed does not say whether it did.
        if (!result.ok || result.pulled > pulledRowsAppliedDuringSync)
          setLastPullAt(new Date().toISOString());
        if (result.ok) {
          clearDirty(changesBefore);
          // Let the progress bar fill to 100% before hiding
          await new Promise((r) => setTimeout(r, 500));
          noteSuccess();
          // Not in noteSuccess(): without a database the next start has to know that nothing is to come.
          void forgetNothingElsewhere(userId);
          // Blob pulls happen later in the sync cycle, so do one final reload only if
          // more rows were pulled after the initial download-phase refresh.
          if (result.pulled > pulledRowsAppliedDuringSync) {
            await hydrateUserStores(userDb);
          }
        } else return fail(result.error ?? "Unknown sync error");
        return result;
      } catch (err) {
        return fail(err);
      } finally {
        syncingRef.current = false;
        setIsSilentSync(false);
        runQueuedSync();
      }
    },
    [userDb, userId, isRealUser, reconciled, connect, endBackoff, resetInterval, runQueuedSync],
  );

  // Public triggerSync: always marks dirty before syncing
  const triggerSync = useCallback(
    (compareNow = false): Promise<SyncResult> => {
      markDirty();
      return doSync({ asked: compareNow, compareNow });
    },
    [markDirty, doSync],
  );

  // Keep doSyncRef up to date
  useEffect(() => {
    doSyncRef.current = doSync;
  }, [doSync]);

  // Foreground/background listener
  useEffect(() => {
    if (!isRealUser || !reconciled) return;

    const handleStateChange = (state: "active" | "background") => {
      const elapsed = Date.now() - lastSyncCompletedRef.current;
      const action = getStateChangeAction(state, dirtyRef.current, elapsed, SYNC_INTERVAL_MS);
      if (action === "visible") doSync({ compareNow: true });
      else if (action === "silent") doSync({ silent: true });
    };

    if (Platform.OS === "web") {
      const onVisibility = () => {
        handleStateChange(document.visibilityState === "visible" ? "active" : "background");
      };
      document.addEventListener("visibilitychange", onVisibility);
      return () => document.removeEventListener("visibilitychange", onVisibility);
    } else {
      const sub = AppState.addEventListener("change", (next) => {
        if (next === "active") handleStateChange("active");
        else if (next === "background" || next === "inactive") handleStateChange("background");
      });
      return () => sub.remove();
    }
  }, [doSync, isRealUser, reconciled]);

  useEffect(() => {
    if (!isRealUser || !userDb || !reconciled) return;
    resetInterval();
    return () => {
      if (intervalRef.current) clearInterval(intervalRef.current);
    };
  }, [userDb, isRealUser, reconciled, resetInterval]);

  // Start background downloads (audio, extended DB) after initial sync completes.
  // This ensures sync data is available before large downloads begin.
  const bgDownloadsTriggered = useRef(false);

  useEffect(() => {
    if (bgDownloadsTriggered.current) return;
    if (!isRealUser || isWaiting) {
      bgDownloadsTriggered.current = true;
      triggerBackgroundDownloads();
      return;
    }
    // Wait until first sync attempt has actually completed
    if (
      (syncStatus === "idle" || syncStatus === "error") &&
      (lastSyncAt !== null || lastError !== null)
    ) {
      bgDownloadsTriggered.current = true;
      triggerBackgroundDownloads();
    }
  }, [syncStatus, lastSyncAt, lastError, triggerBackgroundDownloads, isRealUser, isWaiting]);

  const shownStatus = isWaiting ? "disabled" : syncStatus;
  // Here and not in the banner, as that is in two places and comes back with the tabs.
  const [isErrorShown, setIsErrorShown] = useState(false);
  useEffect(() => {
    setIsErrorShown(shownStatus === "error");
    if (shownStatus !== "error") return;
    const timer = setTimeout(() => setIsErrorShown(false), 15_000);
    return () => clearTimeout(timer);
  }, [shownStatus]);

  return (
    <SyncContext.Provider
      value={{
        syncStatus: shownStatus,
        syncProgress,
        syncLabel,
        lastSyncAt,
        lastPullAt,
        lastError,
        isErrorShown,
        triggerSync,
        markDirty,
        noteClock,
        isDirty: isDirtyState,
        syncWithChoice,
        replaceWithCloud,
        withoutSync,
        clearCloud,
        isSilentSync,
        tursoClient,
        needsReconciliation,
        hasUnsentChanges: unsentChanges,
        switchError,
        resolveReconciliation,
        needsFirstSyncChoice,
        resolveFirstSyncChoice,
        answering,
        isLibraryLate,
        isFirstSyncLate,
      }}
    >
      {/* The screens start afresh after the wait, as they do after a sign-in. */}
      <UserDbContext.Provider
        key={String(hasWaited)}
        value={isRealUser && !reconciled && !isWaiting ? null : userDb}
      >
        {children}
      </UserDbContext.Provider>
    </SyncContext.Provider>
  );
}
