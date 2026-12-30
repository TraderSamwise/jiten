import type * as SQLite from "expo-sqlite";
import type { WrappedUserDb } from "./user-db";
import { BACKFILL_FLAG, rebuildAllAssociations } from "./primitive-associations";

/**
 * Population of the personal primitive-association index from all existing mnemonics, once
 * and after stories were saved without the primitives of the course. It needs them, so it
 * no-ops until they are there, and only marks itself done once a real rebuild ran.
 */
export async function runAssociationBackfill(
  userDb: WrappedUserDb,
  strokesDb: SQLite.SQLiteDatabase | null,
): Promise<void> {
  if (!strokesDb) return;
  const done = await userDb.getFirstAsync<{ value: string }>(
    "SELECT value FROM app_flags WHERE key = ?",
    [BACKFILL_FLAG],
  );
  if (done) return;
  await rebuildAllAssociations(userDb, strokesDb);
  await userDb.runAsync("INSERT OR REPLACE INTO app_flags (key, value) VALUES (?, '1')", [
    BACKFILL_FLAG,
  ]);
}
