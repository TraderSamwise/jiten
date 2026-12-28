import React, { useEffect, useState, useCallback, useRef } from "react";
import * as SQLite from "expo-sqlite";
import type { WrappedUserDb } from "./user-db";
import { UserDbContext } from "./user-db-context";
import { USER_DB_MIGRATIONS } from "./user-migrations";
import { repairRatchetedIntervals } from "./simple-repair";
import { migrateLegacyMnemonics } from "./mnemonic-migration";
import { makeDefaultListId } from "@/lib/seed-default-lists";
import { cleanupOrphanedSmartLists } from "@/lib/smart-review";
import { DATABASE_INIT, setRecoveryDb, DbRecoveryScreen } from "@/components/DbRecoveryScreen";
import { notifyDbError } from "@/components/GlobalErrorHandler";
import { captureException } from "@/lib/sentry";
import { DamagedDatabaseError, repairOnce } from "./damage";
import { classifyOpenError, isDamageError, isStorageFullError } from "./db-errors";
import { withTurns } from "./save-turns";
import { reportStorageFull, STORAGE_FULL_MESSAGE } from "./storage-full";
import {
  DatabaseElsewhereError,
  ensureLockAvailable,
  isDatabaseElsewhere,
  onReleaseRequested,
  reportRefusedEdit,
  reportRefusedWrite,
  trackTransaction,
  trackWork,
  watchClose,
} from "./web-lock";

// Retries re-run the whole open, and openAndMigrateUserDb() re-calls
// ensureLockAvailable() each time — so every attempt re-asks the holder to
// release, giving a busy tab (mid heavy work) more chances to hand off.
const OPEN_RETRY_LIMIT = 6;

/** A transaction with no statement for this long was given up. */
const TRANSACTION_PAUSE_LIMIT_MS = 2000;
const CHECK_EVERY_MS = 20;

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
  let lastStatementAt = 0;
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
      if (report && isStorageFullError(err)) reportStorageFull(err, sql);
      else if (report && !leaving) notifyDbError(err, sql);
      throw err;
    } finally {
      if (work) running.delete(work);
      lastStatementAt = Date.now();
    }
  };

  // A transaction is under way until it ends, however long its statements are apart.
  let endTransaction: (() => void) | null = null;
  const followTransaction = (sql: string) => {
    if (BEGINS.test(sql)) {
      endTransaction = trackTransaction();
    } else if (/^\s*(COMMIT|END|ROLLBACK)\b/i.test(sql)) {
      endTransaction?.();
      endTransaction = null;
      left = leaving;
    }
  };

  const letGo = async () => {
    // A restore ends first, and then the saves that were waiting for it.
    await wrapped.noTurn();
    leaving = true;
    // The screens close after this, in the same step, and what they save is among these.
    await Promise.allSettled(running);
    // An edit already reported as saved may be in a sync's transaction, so that ends first.
    const isUnderWay = () =>
      running.size > 0 || Date.now() - lastStatementAt < TRANSACTION_PAUSE_LIMIT_MS;
    while (endTransaction && isUnderWay())
      await new Promise((resolve) => setTimeout(resolve, CHECK_EVERY_MS));
    left = true;
    await Promise.allSettled(running);
    if (endTransaction && !handedOver()) {
      await db.execAsync("ROLLBACK").catch(() => {});
      reportRefusedEdit();
    }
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

async function openAndMigrateUserDb(evenIfDamaged: boolean): Promise<OpenUserDb> {
  await lastClosed;
  // Proactively ask other windows to release OPFS locks before opening.
  await ensureLockAvailable();
  return trackWork(openUserDb(evenIfDamaged));
}

async function openUserDb(evenIfDamaged: boolean): Promise<OpenUserDb> {
  const handedOver = watchClose();
  const db = await SQLite.openDatabaseAsync("user.db");
  try {
    return await migrateUserDb(db, handedOver, evenIfDamaged);
  } catch (err) {
    if (!isDamageError(err) && !(err instanceof DamagedDatabaseError)) throw err;
    // A cut-off write can leave the file shorter than its first page says, and SQLite
    // then reads nothing of it unless this is on.
    await db.execAsync("PRAGMA writable_schema = ON");
    const forRecovery = accountHandle(db, handedOver).wrapped;
    throw new NeedsRecoveryError(err, { raw: db, forRecovery });
  }
}

async function migrateUserDb(
  db: SQLite.SQLiteDatabase,
  handedOver: () => boolean,
  evenIfDamaged: boolean,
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
      if (!String(err).includes("duplicate column")) throw err;
    }
  }
  if (pending.length > 0) {
    await db.execAsync(`PRAGMA user_version = ${USER_DB_MIGRATIONS.length}`);
  }

  const { wrapped, close } = accountHandle(db, handedOver);

  // Once per device, flag-keyed rather than `user_version`-keyed — see
  // db/simple-repair.ts for why it is neither a migration nor per-launch. The
  // flag also stops it firing mid-session, since this runs again whenever the
  // web lock is reacquired.
  const lifted = await repairRatchetedIntervals(wrapped);
  if (lifted > 0) console.log(`[UserDB Web] Lifted ${lifted} ratcheted cards`);

  // Programmatic migration: rename random default IDs → deterministic slugs
  // Disable FKs during migration — UPDATE on PK internally does DELETE+INSERT
  // which triggers CASCADE and destroys the FK references we just updated.
  const migrated = await wrapped.getFirstAsync<{ value: string }>(
    "SELECT value FROM app_flags WHERE key = 'default_ids_migrated'",
  );
  if (!migrated) {
    await db.execAsync("PRAGMA foreign_keys = OFF");
    const defaults = await wrapped.getAllAsync<{ id: string; name: string }>(
      "SELECT id, name FROM lists WHERE is_default = 1",
    );
    for (const list of defaults) {
      const newId = makeDefaultListId(list.name);
      if (list.id === newId) continue;
      await wrapped.runAsync("UPDATE list_entries SET list_id = ? WHERE list_id = ?", [
        newId,
        list.id,
      ]);
      await wrapped.runAsync("UPDATE srs_cards SET list_id = ? WHERE list_id = ?", [
        newId,
        list.id,
      ]);
      await wrapped.runAsync("UPDATE lists SET id = ? WHERE id = ?", [newId, list.id]);
    }
    // Also migrate default books
    const defaultBooks = await wrapped.getAllAsync<{ id: string; title: string }>(
      "SELECT id, title FROM books WHERE is_default = 1",
    );
    for (const book of defaultBooks) {
      const newId = makeDefaultListId("yume-juuya");
      if (book.id === newId) continue;
      await wrapped.runAsync("UPDATE books SET id = ? WHERE id = ?", [newId, book.id]);
    }
    await wrapped.runAsync(
      "INSERT OR REPLACE INTO app_flags (key, value) VALUES ('default_ids_migrated', '1')",
    );
    await db.execAsync("PRAGMA foreign_keys = ON");
  }

  // One-time conversion of legacy mnemonic markup (**x**/*x*) to the new grammar.
  // Best-effort: a failure must not brick init; the flag is set last so it retries.
  await migrateLegacyMnemonics(wrapped).catch((e) =>
    console.warn("[UserDB Web] legacy mnemonic migration failed:", String(e)),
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
  /** The user chose to go on with a damaged database, until the page is loaded again. */
  const evenIfDamaged = useRef(false);

  const cancelRetry = useCallback(() => {
    if (retryTimer.current) {
      clearTimeout(retryTimer.current);
      retryTimer.current = null;
    }
  }, []);

  const runInit = useCallback(async (attempt = 0, gen = generation.current) => {
    if (gen !== generation.current) return; // superseded before we even started
    try {
      const { raw, wrapped, close, forRecovery } = await openAndMigrateUserDb(
        evenIfDamaged.current,
      );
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
        // A lock that never released stays silent (waits for release/visibility);
        // a persistent I/O or fatal error surfaces the recovery screen.
        error:
          kind === "lock"
            ? "opfs-lock"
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

  if (state.error && state.error !== "opfs-lock") {
    return (
      <DbRecoveryScreen
        error={{ message: state.error, source: DATABASE_INIT }}
        onDismiss={() => {
          setState({ userDb: null, isReady: true });
          if (!state.isDamaged || evenIfDamaged.current) return;
          evenIfDamaged.current = true;
          runInit(0, generation.current);
        }}
      />
    );
  }

  return <UserDbContext.Provider value={state.userDb}>{children}</UserDbContext.Provider>;
}
