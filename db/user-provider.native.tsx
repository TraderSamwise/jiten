import React, { useCallback, useEffect, useState } from "react";
import { open } from "@op-engineering/op-sqlite";
import type { DB } from "@op-engineering/op-sqlite";
import { getFreeDiskStorageAsync } from "expo-file-system/legacy";
import { wrapUserDb, type WrappedUserDb } from "./user-db";
import { IsUserDbOpeningContext, UserDbContext } from "./user-db-context";
import { waitForLastAccount } from "./last-account";
import { migrateNative } from "./migrate-native";
import { repairRatchetedIntervals } from "./simple-repair";
import { giveDefaultsFixedIds } from "./default-ids";
import { migrateLegacyMnemonics } from "./mnemonic-migration";
import { makeMissingSummaries } from "./missing-summaries";
import { cleanupOrphanedSmartLists } from "@/lib/smart-review";
import { captureException } from "@/lib/sentry";
import { DATABASE_INIT, DbRecoveryScreen } from "@/components/DbRecoveryScreen";
import { CoverApp } from "@/components/CoverApp";
import { withShortFile } from "@/lib/read-around-damage";
import { withLimit } from "@/lib/with-limit";
import { recovery } from "./phone-recovery";
import {
  deletePutAside,
  findHalfReset,
  keepNewestAside,
  putUserDbAside,
  undoHalfReset,
  USER_DB,
} from "./put-aside";

export { useUserDb } from "./user-db-context";

interface UserDbState {
  userDb: WrappedUserDb | null;
  isReady: boolean;
  /** Why it did not open. */
  error?: string;
}

/** What is in its way may be gone by then, such as another connection that is still at work. */
const RETRY_AFTER_MS = [250, 1000];

/** Settles once the last account's connection is closed. */
let lastClosed: Promise<void> = Promise.resolve();

/** Connections that end before they let a reset wait too long. */
const CLOSE_LIMIT_MS = 10_000;

/** Nobody is kept out of the library by what a reset left behind. */
function tryOnFiles<T>(work: () => T): T | undefined {
  try {
    return work();
  } catch (err) {
    console.warn("[UserDB Native] Could not rename the files of a reset:", err);
  }
}

const makeReady = () => undoHalfReset(tryOnFiles(findHalfReset) ?? []);

/** Of the recovery screen. A reset closes them, in whatever order they came. */
const beside = new Set<() => Promise<void>>();

/** The driver drops SQLite's reason, so that a full phone can look like any other failure. */
const LITTLE_ROOM = 50 * 1024 * 1024;

recovery.phone = {
  async open() {
    await lastClosed;
    makeReady();
    const db = open({ name: USER_DB });
    let wrapped: WrappedUserDb | null = null;
    let closing: Promise<void> | undefined;
    // Among the others until it is closed, as a backup can keep it waiting.
    const close = () =>
      (closing ??= (async () => {
        await (wrapped ? wrapped.alone(async () => db.close()) : db.close());
      })().finally(() => beside.delete(close)));
    beside.add(close);
    try {
      wrapped = wrapUserDb(db, { shouldNotifyError: () => false });
      const table = await withShortFile(wrapped, (own) =>
        own.getFirstAsync("SELECT name FROM sqlite_master LIMIT 1"),
      );
      if (!table) throw new Error("There is nothing in it");
      if (closing) throw new Error("A reset has closed it");
      return { db: wrapped, close };
    } catch (err) {
      await close();
      throw err;
    }
  },
  async reset() {
    let isTooLate = false;
    const closeAll = async () => {
      await lastClosed;
      // The user was told that nothing was done, and may be at a backup.
      if (isTooLate) return;
      await Promise.all([...beside].map((close) => close()));
    };
    await withLimit(closeAll(), CLOSE_LIMIT_MS, () => (isTooLate = true));
    putUserDbAside();
  },
  forget: deletePutAside,
  async lacksRoom() {
    const free = await getFreeDiskStorageAsync().catch(() => null);
    return typeof free === "number" && free < LITTLE_ROOM;
  },
};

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
  const [attempt, setAttempt] = useState(0);
  const tryAgain = useCallback(() => {
    setState({ userDb: null, isReady: false });
    setAttempt((n) => n + 1);
  }, []);

  useEffect(() => {
    let db: DB | null = null;
    let wrapped: WrappedUserDb | null = null;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let cancelled = false;
    /** An error before is for the end of this, which tries again, and not for the error screen. */
    const live = { current: false };

    async function init() {
      await waitForLastAccount(lastClosed);
      if (cancelled) return;
      console.log("[UserDB Native] Opening user.db...");
      makeReady();
      db = open({ name: USER_DB });

      wrapped = wrapUserDb(db, { shouldNotifyError: () => live.current });
      const upToDate = await migrateNative(wrapped);

      // Once per device, flag-keyed rather than `user_version`-keyed — see
      // db/simple-repair.ts for why it is neither a migration nor per-launch.
      const lifted = await repairRatchetedIntervals(wrapped);
      if (lifted > 0) console.log(`[UserDB Native] Lifted ${lifted} ratcheted cards`);

      // Until then a list of the user's can still be marked as built in.
      if (upToDate) await giveDefaultsFixedIds(wrapped);

      // One-time conversion of legacy mnemonic markup (**x**/*x*) to the new grammar.
      // Best-effort: a failure must not brick init; the flag is set last so it retries.
      await migrateLegacyMnemonics(wrapped).catch((e) =>
        console.warn("[UserDB Native] legacy mnemonic migration failed:", String(e)),
      );

      // Without it other devices lack a session, and nothing else here.
      await makeMissingSummaries(wrapped).catch((e) =>
        console.warn("[UserDB Native] could not make the missing summaries:", String(e)),
      );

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

      if (cancelled) return;

      console.log("[UserDB Native] Initialized successfully");
      tryOnFiles(keepNewestAside);
      live.current = true;
      setState({ userDb: wrapped, isReady: true });
    }

    const close = async () => {
      db?.close();
      db = null;
    };
    const opening = init().catch(async (err) => {
      if (cancelled) return;
      // For the next try, and for the recovery screen, which has a connection of its own.
      await (wrapped ? wrapped.alone(close) : close()).catch(() => {});
      wrapped = null;
      if (cancelled) return;
      console.error("[UserDB Native] Init error:", err);
      if (attempt < RETRY_AFTER_MS.length) {
        retry = setTimeout(tryAgain, RETRY_AFTER_MS[attempt]);
        return;
      }
      captureException(err, { tags: { type: "database", source: "native_init" } });
      setState({ userDb: null, isReady: true, error: String(err) });
    });

    return () => {
      cancelled = true;
      clearTimeout(retry);
      live.current = false;
      // Opening ends first, then a page of a sync, and then the saves that wait for it.
      lastClosed = opening.then(() => (wrapped ? wrapped.alone(close) : close())).catch(() => {});
    };
  }, [userId, attempt, tryAgain]);

  const cover = state.error && (
    <DbRecoveryScreen
      error={{ message: state.error, source: DATABASE_INIT }}
      onRetry={tryAgain}
      onDismiss={() => setState({ userDb: null, isReady: true })}
    />
  );
  return (
    <UserDbContext.Provider value={state.userDb}>
      <IsUserDbOpeningContext.Provider value={!state.isReady}>
        <CoverApp cover={cover}>{children}</CoverApp>
      </IsUserDbOpeningContext.Provider>
    </UserDbContext.Provider>
  );
}
