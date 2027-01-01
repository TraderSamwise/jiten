import type { WrappedUserDb } from "@/db/user-db";
import { type BackupOutcome, readTables } from "@/lib/data-backup";

/** All that a backup of this database holds, by table. */
export async function attemptBackup(db: WrappedUserDb) {
  const outcome: BackupOutcome = { succeeded: [], failed: [] };
  const tables: Record<string, any[]> = {};
  for await (const { table, rows } of readTables(db, outcome))
    for (const row of ((tables[table] ??= []), rows)) tables[table].push(row);
  return { tables, ...outcome };
}
