import React, { useEffect, useState, useCallback, useRef } from "react";
import * as SQLite from "expo-sqlite";
import type { WrappedUserDb } from "./user-db";
import { IsUserDbOpeningContext, UserDbContext } from "./user-db-context";
import { indexDroppedBy, isForSpeed, partAddedBy, USER_DB_MIGRATIONS } from "./user-migrations";
import { repairRatchetedIntervals } from "./simple-repair";
import { giveDefaultsFixedIds } from "./default-ids";
import { migrateLegacyMnemonics } from "./mnemonic-migration";
import { makeMissingSummaries } from "./missing-summaries";
import { cleanupOrphanedSmartLists } from "@/lib/smart-review";
import { DATABASE_INIT, setRecoveryDb, DbRecoveryScreen } from "@/components/DbRecoveryScreen";
import { FullScreenGate } from "@/components/FullScreenGate";
import { notifyDbError } from "@/components/GlobalErrorHandler";
import { LockedByTab } from "@/components/LockedByTab";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { CoverApp } from "@/components/CoverApp";
import { captureException } from "@/lib/sentry";
import { DamagedDatabaseError, repairOnce } from "./damage";
import { classifyOpenError, isDamageError, isStorageFullError, noteUserDbError } from "./db-errors";
import { noteNewLibrary } from "@/lib/website-library";
import { waitForLastAccount } from "./last-account";
import { withTurns } from "./save-turns";
import { reportStorageFull, STORAGE_FULL_MESSAGE } from "./storage-full";
import {
  DatabaseElsewhereError,
  ensureLockAvailable,
  isDatabaseElsewhere,
  onReleaseRequested,
  reportRefusedWrite,
  trackTransaction,
  trackWork,
  watchClose,
} from "./web-lock";

// Retries re-run the whole open, and openAndMigrateUserDb() re-calls
// ensureLockAvailable() each time — so every attempt re-asks the holder to
// release, giving a busy tab (mid heavy work) more chances to hand off.
const OPEN_RETRY_LIMIT = 6;

export { useUserDb } from "./user-db-context";

interface UserDbState {
  userDb: WrappedUserDb | null;
  isReady: boolean;
  error?: string;
  isDamaged?: boolean;
}

const BEGINS = /^\s*BEGIN\b/i;

interface AccountHandle {
  wrapped: WrappedUserDb;
  close: () => void;
}

interface OpenUserDb extends AccountHandle {
  raw: SQLite.SQLiteDatabase;
  /** For the error screen: it takes the place of the whole app, the account's handle included. */
  forRecovery: WrappedUserDb;
}

/** Settles once the last account's handle has let go of the connection. */
let lastClosed: Promise<void> = Promise.resolve();

/**
 * One account's use of the connection, which stays open for the next one. Once the
 * account has left it fails as a closed native connection does, so that a sync or an
 * import still running cannot write into another account's data.
 */
function accountHandle(db: SQLite.SQLiteDatabase, handedOver: () => boolean): AccountHandle {
  let leaving = false;
  let left = false;
  const running = new Set<Promise<unknown>>();

  // A statement after the hand-over must not reach the worker, which would take
  // the database back for it. Nor is it a database error to recover from.
  const run = async <T,>(
    name: string,
    sql: string,
    report: boolean,
    statement: () => Promise<T>,
  ): Promise<T> => {
    if (left || (leaving && BEGINS.test(sql)))
      throw new Error("Null connection: the account has changed");
    let work: Promise<T> | null = null;
    try {
      if (handedOver()) throw new DatabaseElsewhereError();
      work = trackWork(statement());
      running.add(work);
      return await work;
    } catch (err) {
      if (handedOver() || isDatabaseElsewhere()) {
        if (name === "runAsync") reportRefusedWrite(sql);
        throw handedOver() ? new DatabaseElsewhereError() : err;
      }
      console.error(`[UserDB Web] ${name} FAILED:`, String(err), "\n  SQL:", sql.slice(0, 200));
      noteUserDbError(err);
      if (report && isStorageFullError(err)) reportStorageFull(err);
      else if (report && !leaving) notifyDbError(err, sql);
      throw err;
    } finally {
      if (work) running.delete(work);
    }
  };

  // For another window that wants the databases, which waits for it to end.
  let endTransaction: (() => void) | null = null;
  const followTransaction = (sql: string) => {
    if (BEGINS.test(sql)) {
      endTransaction = trackTransaction();
    } else if (/^\s*(COMMIT|END|ROLLBACK)\b/i.test(sql)) {
      endTransaction?.();
      endTransaction = null;
    }
  };

  const letGo = async () => {
    // A transaction ends first, and then the saves that were waiting for it.
    await wrapped.noTurn();
    leaving = true;
    // The screens close after this, in the same step, and what they save is among these.
    await Promise.allSettled(running);
    left = true;
    await Promise.allSettled(running);
    // One that began just then holds nothing of the user's.
    if (endTransaction && !handedOver()) await db.execAsync("ROLLBACK").catch(() => {});
    followTransaction("ROLLBACK");
  };

  const statements = (report: boolean) => ({
    getAllAsync: <T,>(sql: string, params?: any[]) =>
      run("getAllAsync", sql, report, () => db.getAllAsync<T>(sql, params ?? [])),

    getFirstAsync: <T,>(sql: string, params?: any[]) =>
      run("getFirstAsync", sql, report, () => db.getFirstAsync<T>(sql, params ?? [])),

    runAsync: (sql: string, params?: any[]) =>
      run("runAsync", sql, report, async () => {
        const { changes, lastInsertRowId } = await db.runAsync(sql, params ?? []).catch((err) => {
          // SQLite undoes a transaction itself if it cannot store it. That is no error, as on native.
          if (/no transaction is active/i.test(String(err)) && /^\s*ROLLBACK\b/i.test(sql))
            return { changes: 0, lastInsertRowId: 0 };
          throw err;
        });
        followTransaction(sql);
        return { changes, lastInsertRowId };
      }),

    sync: () => {},
  });

  const wrapped = withTurns(statements(true), statements(false));
  return {
    wrapped,
    close: () => {
      lastClosed = letGo();
    },
  };
}

/** The database cannot be used as it is, but maybe read for a backup. */
class NeedsRecoveryError extends Error {
  constructor(
    reason: unknown,
    readonly db: Pick<OpenUserDb, "raw" | "forRecovery">,
  ) {
    super(new DamagedDatabaseError().message, { cause: reason });
  }
}

/** The user chose to go on with a damaged database, until the page is loaded again. */
let evenIfDamaged = false;

/** Settles once the last open is over, whether or not it worked. */
let lastOpened: Promise<void> = Promise.resolve();

/** One at a time: opens share a connection, and must not start inside another's transaction. */
function openAndMigrateUserDb(): Promise<OpenUserDb> {
  const opened = lastOpened.then(async () => {
    await waitForLastAccount(lastClosed);
    // Proactively ask other windows to release OPFS locks before opening.
    await ensureLockAvailable();
    return trackWork(openUserDb());
  });
  lastOpened = opened.then(
    () => {},
    () => {},
  );
  return opened;
}

async function openUserDb(): Promise<OpenUserDb> {
  const handedOver = watchClose();
  const db = await SQLite.openDatabaseAsync("user.db");
  try {
    return await migrateUserDb(db, handedOver);
  } catch (err) {
    if (!isDamageError(err) && !(err instanceof DamagedDatabaseError)) throw err;
    // A cut-off write can leave the file shorter than its first page says, and SQLite
    // then reads nothing of it unless this is on.
    await db.execAsync("PRAGMA writable_schema = ON");
    const forRecovery = accountHandle(db, handedOver).wrapped;
    throw new NeedsRecoveryError(err, { raw: db, forRecovery });
  }
}

const warnOfIndex = (sql: string, err: unknown) =>
  console.warn("[UserDB Web] Opened, but this failed:", sql.slice(0, 60), String(err));

/** Those that could not be made or dropped before, as of a full disk or a damaged text. */
async function catchUpOnIndexes(db: SQLite.SQLiteDatabase, steps: string[]) {
  const made = new Set(
    (
      await db.getAllAsync<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'index'")
    ).map(({ name }) => name),
  );
  for (const sql of steps) {
    const dropped = indexDroppedBy(sql);
    const isDone = dropped ? !made.has(dropped) : made.has(partAddedBy(sql)!);
    if (!isForSpeed(sql) || isDone) continue;
    await db.execAsync(sql).catch((err) => warnOfIndex(sql, err));
  }
}

async function migrateUserDb(
  db: SQLite.SQLiteDatabase,
  handedOver: () => boolean,
): Promise<OpenUserDb> {
  await db.execAsync("PRAGMA writable_schema = OFF");
  // On disk: a journal in memory is lost with the page, and leaves what it was writing
  // damaged for good. See "The journal of user.db on web" in docs/ARCHITECTURE.md.
  await db.execAsync("PRAGMA journal_mode = TRUNCATE");
  await db.execAsync("PRAGMA temp_store = MEMORY");
  if (!evenIfDamaged) await repairOnce(db);
  await db.execAsync("PRAGMA foreign_keys = ON");

  // Run only pending migrations (tracked via PRAGMA user_version)
  const vr = await db.getFirstAsync<{ user_version: number }>("PRAGMA user_version");
  const currentVersion = vr?.user_version ?? 0;
  const pending = USER_DB_MIGRATIONS.slice(currentVersion);
  for (const sql of pending) {
    try {
      await db.execAsync(sql);
    } catch (err) {
      if (isForSpeed(sql)) warnOfIndex(sql, err);
      else if (!String(err).includes("duplicate column")) throw err;
    }
  }
  if (pending.length > 0) {
    await db.execAsync(`PRAGMA user_version = ${USER_DB_MIGRATIONS.length}`).catch((err) => {
      // On a full disk even this has no room. Nothing else is missing, and each launch tries again.
      if (!pending.every(isForSpeed)) throw err;
    });
  }
  await catchUpOnIndexes(db, USER_DB_MIGRATIONS.slice(0, currentVersion));
  if (currentVersion === 0) noteNewLibrary();

  const { wrapped, close } = accountHandle(db, handedOver);

  // Once per device, flag-keyed rather than `user_version`-keyed — see
  // db/simple-repair.ts for why it is neither a migration nor per-launch. The
  // flag also stops it firing mid-session, since this runs again whenever the
  // web lock is reacquired.
  const lifted = await repairRatchetedIntervals(wrapped);
  if (lifted > 0) console.log(`[UserDB Web] Lifted ${lifted} ratcheted cards`);

  await giveDefaultsFixedIds(wrapped);

  // One-time conversion of legacy mnemonic markup (**x**/*x*) to the new grammar.
  // Best-effort: a failure must not brick init; the flag is set last so it retries.
  await migrateLegacyMnemonics(wrapped).catch((e) =>
    console.warn("[UserDB Web] legacy mnemonic migration failed:", String(e)),
  );

  // Without it other devices lack a session, and nothing else here.
  await makeMissingSummaries(wrapped).catch((e) =>
    console.warn("[UserDB Web] could not make the missing summaries:", String(e)),
  );

  return { raw: db, wrapped, close, forRecovery: accountHandle(db, handedOver).wrapped };
}

export function UserDatabaseProvider({
  userId,
  children,
}: {
  userId: string;
  children: React.ReactNode;
}) {
  const [state, setState] = useState<UserDbState>({
    userDb: null,
    isReady: false,
  });
  const rawDbRef = useRef<SQLite.SQLiteDatabase | null>(null);
  const closeRef = useRef<(() => void) | null>(null);
  const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Bumped whenever a fresh init lifecycle starts (mount, userId change,
  // visibility reacquire, release) or on unmount. Every runInit attempt captures
  // its generation and no-ops after an await if a newer lifecycle superseded it,
  // so a stale retry can never clobber an already-working session.
  const generation = useRef(0);

  const cancelRetry = useCallback(() => {
    if (retryTimer.current) {
      clearTimeout(retryTimer.current);
      retryTimer.current = null;
    }
  }, []);

  const runInit = useCallback(async (attempt = 0, gen = generation.current) => {
    if (gen !== generation.current) return; // superseded before we even started
    try {
      const { raw, wrapped, close, forRecovery } = await openAndMigrateUserDb();
      if (gen !== generation.current) return; // superseded while opening
      rawDbRef.current = raw;
      closeRef.current = close;
      // Cleanup old temporary marked-for-review lists (>24h old) and old review marks (>90 days)
      wrapped
        .runAsync(
          `DELETE FROM lists WHERE id LIKE '_marked_%' AND created_at < datetime('now', '-1 day')`,
        )
        .catch(() => {});
      wrapped
        .runAsync(`DELETE FROM review_marks WHERE marked_at < datetime('now', '-90 days')`)
        .catch(() => {});
      // Smart-review sub-lists are device-local; sweep idle (>30d) and source-missing.
      cleanupOrphanedSmartLists(wrapped).catch(() => {});
      setRecoveryDb(forRecovery);
      setState({ userDb: wrapped, isReady: true });
      console.log("[UserDB Web] Initialized successfully");
    } catch (err) {
      if (gen !== generation.current) return; // superseded while failing
      if (err instanceof DatabaseElsewhereError) return; // the gate says so
      const kind = classifyOpenError(err);
      // Transient OPFS contention — retry with backoff (each attempt re-asks the
      // holder to release) before surfacing anything. Suppress the recovery
      // screen meanwhile by parking in the benign "opfs-lock" state. The retry
      // carries the same generation so a superseded lifecycle stops retrying.
      if ((kind === "lock" || kind === "io") && attempt < OPEN_RETRY_LIMIT) {
        const delay = Math.min(2000, 250 * 2 ** attempt);
        console.warn(
          `[UserDB Web] OPFS ${kind} on open — retry ${attempt + 1}/${OPEN_RETRY_LIMIT} in ${delay}ms:`,
          String(err),
        );
        setState({ userDb: null, isReady: true, error: "opfs-lock" });
        retryTimer.current = setTimeout(() => runInit(attempt + 1, gen), delay);
        return;
      }
      console.error("[UserDB Web] Init error:", err);
      captureException(err, { tags: { type: "database", source: "web_init" } });
      if (err instanceof NeedsRecoveryError) {
        rawDbRef.current = err.db.raw; // open, so coming back into view does not open it again
        setRecoveryDb(err.db.forRecovery);
      }
      setState({
        userDb: null,
        isReady: true,
        // A lock that never released is told as such, as there is nothing to recover;
        // a persistent I/O or fatal error surfaces the recovery screen.
        error:
          kind === "lock"
            ? "opfs-lock-stays"
            : isStorageFullError(err)
              ? STORAGE_FULL_MESSAGE
              : err instanceof NeedsRecoveryError
                ? err.message
                : String(err),
        isDamaged: err instanceof NeedsRecoveryError,
      });
    }
  }, []);

  useEffect(() => {
    generation.current += 1;
    cancelRetry();
    runInit(0, generation.current);

    // Register pre-release callback to null out refs/state.
    // The actual VFS close (OPFS handle release) is handled by web-lock.ts.
    // provider.tsx takes the databases back; its gate then mounts this again.
    const stopReleasing = onReleaseRequested(() => {
      console.log("[UserDB Web] Releasing user DB for another window");
      // Invalidate any in-flight/scheduled init: we're giving up the DB.
      generation.current += 1;
      cancelRetry();
      rawDbRef.current = null;
      // The work under way may finish, so the handle ends with the hand-over instead.
      closeRef.current = null;
      setRecoveryDb(null);
      setState({ userDb: null, isReady: true });
    });

    // Reacquire DB when tab becomes visible again — starts a fresh generation so
    // it can't race a still-pending retry from the previous lifecycle.
    const onVisibility = () => {
      if (document.visibilityState === "visible" && !rawDbRef.current) {
        console.log("[UserDB Web] Tab visible, reacquiring user DB...");
        generation.current += 1;
        cancelRetry();
        runInit(0, generation.current);
      }
    };
    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      generation.current += 1; // invalidate any in-flight/scheduled work
      closeRef.current?.();
      closeRef.current = null;
      stopReleasing();
      cancelRetry();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [userId, runInit, cancelRetry]);

  const dismiss = () => {
    setState({ userDb: null, isReady: true });
    if (!state.isDamaged || evenIfDamaged) return;
    evenIfDamaged = true;
    runInit(0, generation.current);
  };
  const cover =
    state.error === "opfs-lock-stays" ? (
      <FullScreenGate>
        <Card className="w-full max-w-sm items-center p-6 mx-6">
          <LockedByTab />
          <Button
            className="mt-2"
            variant="ghost"
            label="Go on without my library"
            onPress={dismiss}
          />
        </Card>
      </FullScreenGate>
    ) : state.error && state.error !== "opfs-lock" ? (
      <DbRecoveryScreen
        error={{ message: state.error, source: DATABASE_INIT }}
        onRetry={state.error === STORAGE_FULL_MESSAGE ? () => window.location.reload() : undefined}
        onDismiss={dismiss}
      />
    ) : null;

  return (
    <UserDbContext.Provider value={state.userDb}>
      <IsUserDbOpeningContext.Provider value={!state.isReady || state.error === "opfs-lock"}>
        <CoverApp cover={cover}>{children}</CoverApp>
      </IsUserDbOpeningContext.Provider>
    </UserDbContext.Provider>
  );
}
