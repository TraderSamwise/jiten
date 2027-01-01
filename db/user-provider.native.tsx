import React, { useCallback, useEffect, useState } from "react";
import { open } from "@op-engineering/op-sqlite";
import type { DB } from "@op-engineering/op-sqlite";
import { wrapUserDb, type WrappedUserDb } from "./user-db";
import { UserDbContext } from "./user-db-context";
import { waitForLastAccount } from "./last-account";
import { migrateNative } from "./migrate-native";
import { repairRatchetedIntervals } from "./simple-repair";
import { giveDefaultsFixedIds } from "./default-ids";
import { migrateLegacyMnemonics } from "./mnemonic-migration";
import { cleanupOrphanedSmartLists } from "@/lib/smart-review";
import { captureException } from "@/lib/sentry";
import {
  DATABASE_INIT,
  DbRecoveryScreen,
  setDeleteOnPhone,
  setRecoveryDb,
} from "@/components/DbRecoveryScreen";

export { useUserDb } from "./user-db-context";

interface UserDbState {
  userDb: WrappedUserDb | null;
  isReady: boolean;
  /** Why it did not open. */
  error?: string;
}

/** What is in its way may be gone by then, such as another connection that is still at work. */
const RETRY_AFTER_MS = [250, 1000];

setDeleteOnPhone(() => open({ name: "user.db" }).delete());

/** Settles once the last account's connection is closed. */
let lastClosed: Promise<void> = Promise.resolve();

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
    const live = { current: true };

    async function init() {
      await waitForLastAccount(lastClosed);
      if (cancelled) return;
      console.log("[UserDB Native] Opening user.db...");
      db = open({ name: "user.db" });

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
      setRecoveryDb(wrapped);
      setState({ userDb: wrapped, isReady: true });
    }

    const opening = init().catch((err) => {
      if (cancelled) return;
      console.error("[UserDB Native] Init error:", err);
      if (attempt < RETRY_AFTER_MS.length) {
        retry = setTimeout(tryAgain, RETRY_AFTER_MS[attempt]);
        return;
      }
      captureException(err, { tags: { type: "database", source: "native_init" } });
      // Some of it can still be read if only a migration failed, so a backup may work.
      setRecoveryDb(wrapped);
      setState({ userDb: null, isReady: true, error: String(err) });
    });

    return () => {
      cancelled = true;
      clearTimeout(retry);
      live.current = false;
      setRecoveryDb(null);
      const close = async () => db?.close();
      // Opening ends first, then a page of a sync, and then the saves that wait for it.
      lastClosed = opening.then(() => (wrapped ? wrapped.alone(close) : close())).catch(() => {});
    };
  }, [userId, attempt, tryAgain]);

  if (state.error) {
    return (
      <DbRecoveryScreen
        error={{ message: state.error, source: DATABASE_INIT }}
        onRetry={tryAgain}
        onDismiss={() => setState({ userDb: null, isReady: true })}
      />
    );
  }

  return <UserDbContext.Provider value={state.userDb}>{children}</UserDbContext.Provider>;
}
