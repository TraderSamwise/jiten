import React, { useEffect, useState } from "react";
import { open } from "@op-engineering/op-sqlite";
import type { DB } from "@op-engineering/op-sqlite";
import { wrapUserDb, type WrappedUserDb } from "./user-db";
import { UserDbContext } from "./user-db-context";
import { waitForLastAccount } from "./last-account";
import { USER_DB_MIGRATIONS } from "./user-migrations";
import { repairRatchetedIntervals } from "./simple-repair";
import { migrateLegacyMnemonics } from "./mnemonic-migration";
import { makeDefaultListId } from "@/lib/seed-default-lists";
import { cleanupOrphanedSmartLists } from "@/lib/smart-review";
import { captureException } from "@/lib/sentry";
import { setRecoveryDb } from "@/components/DbRecoveryScreen";

export { useUserDb } from "./user-db-context";

interface UserDbState {
  userDb: WrappedUserDb | null;
  isReady: boolean;
}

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

  useEffect(() => {
    let db: DB | null = null;
    let wrapped: WrappedUserDb | null = null;
    let cancelled = false;
    const live = { current: true };

    async function init() {
      await waitForLastAccount(lastClosed);
      if (cancelled) return;
      console.log("[UserDB Native] Opening user.db...");
      db = open({ name: "user.db" });

      // Run only pending migrations (tracked via PRAGMA user_version)
      const vr = await db.execute("PRAGMA user_version");
      const currentVersion = (vr.rows?.[0] as any)?.user_version ?? 0;
      const pending = USER_DB_MIGRATIONS.slice(currentVersion);
      console.log(
        `[UserDB Native] Version ${currentVersion}, ${pending.length} pending migrations`,
      );
      for (const sql of pending) {
        try {
          await db.execute(sql);
        } catch (err) {
          if (!String(err).includes("duplicate column")) throw err;
        }
      }
      if (pending.length > 0) {
        await db.execute(`PRAGMA user_version = ${USER_DB_MIGRATIONS.length}`);
        console.log(`[UserDB Native] Migrated to version ${USER_DB_MIGRATIONS.length}`);
      }

      wrapped = wrapUserDb(db, { shouldNotifyError: () => live.current });

      // Once per device, flag-keyed rather than `user_version`-keyed — see
      // db/simple-repair.ts for why it is neither a migration nor per-launch.
      const lifted = await repairRatchetedIntervals(wrapped);
      if (lifted > 0) console.log(`[UserDB Native] Lifted ${lifted} ratcheted cards`);

      // Programmatic migration: rename random default IDs → deterministic slugs
      const migrated = await wrapped.getFirstAsync<{ value: string }>(
        "SELECT value FROM app_flags WHERE key = 'default_ids_migrated'",
      );
      if (!migrated) {
        // Disable FKs during migration — UPDATE on PK internally does DELETE+INSERT
        // which triggers CASCADE and destroys the FK references we just updated.
        await db.execute("PRAGMA foreign_keys = OFF");
        try {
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
            // Of two defaults with one name, the second keeps its own id.
            await wrapped.runAsync("UPDATE OR IGNORE lists SET id = ? WHERE id = ?", [
              newId,
              list.id,
            ]);
          }
          // Also migrate default books
          const defaultBooks = await wrapped.getAllAsync<{ id: string; title: string }>(
            "SELECT id, title FROM books WHERE is_default = 1",
          );
          for (const book of defaultBooks) {
            const newId = makeDefaultListId("yume-juuya");
            if (book.id === newId) continue;
            await wrapped.runAsync("UPDATE OR IGNORE books SET id = ? WHERE id = ?", [
              newId,
              book.id,
            ]);
          }
          await wrapped.runAsync(
            "INSERT OR REPLACE INTO app_flags (key, value) VALUES ('default_ids_migrated', '1')",
          );
        } catch (err) {
          // Not worth the launch: the flag is written last, so the next one tries again.
          console.warn("[UserDB Native] default id migration failed:", String(err));
        } finally {
          await db.execute("PRAGMA foreign_keys = ON");
        }
      }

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
      captureException(err, { tags: { type: "database", source: "native_init" } });
      setState({ userDb: null, isReady: true });
    });

    return () => {
      cancelled = true;
      live.current = false;
      setRecoveryDb(null);
      const close = async () => db?.close();
      // Opening ends first, then a page of a sync, and then the saves that wait for it.
      lastClosed = opening.then(() => (wrapped ? wrapped.alone(close) : close())).catch(() => {});
    };
  }, [userId]);

  return <UserDbContext.Provider value={state.userDb}>{children}</UserDbContext.Provider>;
}
