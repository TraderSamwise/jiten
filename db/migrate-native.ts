import { captureException } from "@/lib/sentry";
import { COMPARED_VERSION_KEY } from "./sync-local";
import { RefusedWriteError, type WrappedUserDb } from "./user-db";
import {
  DATE_UNDATED_ROWS,
  FIND_UNDATED_ROWS,
  indexDroppedBy,
  isForSpeed,
  partAddedBy,
  USER_DB_MIGRATIONS,
} from "./user-migrations";

const REPAIRED_FLAG = "skipped_steps_repaired";

const isDuplicateColumn = (err: unknown) => String(err).includes("duplicate column");

const compareAtNextSync = (db: WrappedUserDb) =>
  db.runAsync("DELETE FROM sync_meta WHERE key = ?", [COMPARED_VERSION_KEY]);

/** Every table, index, trigger and `table.column` the database has. */
async function readParts(db: WrappedUserDb): Promise<Set<string>> {
  const rows = await db.getAllAsync<{ part: string }>(
    `SELECT name AS part FROM sqlite_master UNION ALL
     SELECT t.name || '.' || c.name FROM sqlite_master t, pragma_table_info(t.name) c
     WHERE t.type = 'table'`,
  );
  return new Set(rows.map((row) => row.part));
}

/**
 * Runs the migrations on a phone, where the driver hides a statement that was refused.
 *
 * So a table, column, index or trigger counts as added once it is there, whatever version was
 * recorded: what is missing is added at every launch, also if it was skipped long ago. A
 * step that changes rows says itself whether it worked. If not, those after it wait with it
 * for the next launch, as they may delete what it was to keep. The app opens all the same.
 * An index that is not wanted any more goes at any launch.
 *
 * Returns whether every step that changes rows has run.
 */
export function migrateNative(db: WrappedUserDb): Promise<boolean> {
  // Alone, as an error there does not bring up the recovery screen.
  return db.alone(async (own) => {
    const row = await own.getFirstAsync<{ user_version: number }>("PRAGMA user_version");
    const version = row?.user_version ?? 0;
    const parts = await readParts(own);
    const added: string[] = [];
    let reached = USER_DB_MIGRATIONS.length;

    for (const [step, sql] of USER_DB_MIGRATIONS.entries()) {
      const part = partAddedBy(sql);
      const dropped = indexDroppedBy(sql);
      if (dropped) {
        // At any launch, as an older release that was open meanwhile makes it again. Nothing
        // waits for it: with the index the app is right too.
        if (parts.has(dropped))
          await own
            .runAsync(sql)
            .catch((err) => console.warn(`[UserDB Native] Could not drop ${dropped}:`, err));
      } else if (part) {
        if (parts.has(part)) continue;
        added.push(part);
        await own.runAsync(sql).catch((err) => {
          // The app has opened without this one until now, or a newer release did away with it.
          if (step >= version && !isDuplicateColumn(err) && !isForSpeed(sql)) throw err;
        });
      } else if (step >= version && step < reached) {
        try {
          // What it changes keeps its old date, so only a sync that compares everything
          // sends it, and one may have done so while this step waited.
          if (parts.has("sync_meta")) await compareAtNextSync(own);
          await own.runAsync(sql);
        } catch (err) {
          if (!(err instanceof RefusedWriteError)) throw err;
          reached = step;
        }
      }
    }

    if (added.length > 0) {
      const now = await readParts(own);
      const missing = added.filter((part) => !now.has(part));
      if (missing.length > 0) {
        console.warn("[UserDB Native] Could not add", missing.join(", "));
        captureException(new Error(`The user database is missing ${missing.join(", ")}`), {
          tags: { type: "database", source: "native_migration" },
        });
      }
    }
    if (reached > version) {
      await own.runAsync(`PRAGMA user_version = ${reached}`);
      console.log(`[UserDB Native] Migrated from version ${version} to ${reached}`);
    }
    if (reached < USER_DB_MIGRATIONS.length) return false;
    await repairSkippedSteps(own);
    return true;
  });
}

/** Once, and again after a hard sync, which clears the flag. It finds nothing then. */
async function repairSkippedSteps(db: WrappedUserDb) {
  try {
    const done = await db.getFirstAsync("SELECT 1 FROM app_flags WHERE key = ?", [REPAIRED_FLAG]);
    if (done) return;
    if (await db.getFirstAsync(FIND_UNDATED_ROWS)) {
      await compareAtNextSync(db);
      for (const sql of DATE_UNDATED_ROWS) await db.runAsync(sql);
    }
    await db.runAsync("INSERT OR REPLACE INTO app_flags (key, value) VALUES (?, '1')", [
      REPAIRED_FLAG,
    ]);
  } catch (err) {
    // Not worth the launch: without the flag, the next one tries again.
    console.warn("[UserDB Native] skipped steps not repaired:", String(err));
  }
}
