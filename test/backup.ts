import type { WrappedUserDb } from "@/db/user-db";
import { newOutcome, readTables } from "@/lib/data-backup";
import { withShortFile } from "@/lib/read-around-damage";

/** All that a backup of this database holds, by table. */
export async function attemptBackup(db: WrappedUserDb) {
  const outcome = newOutcome();
  const tables: Record<string, any[]> = {};
  for await (const { table, rows } of readTables(db, outcome))
    for (const row of ((tables[table] ??= []), rows)) tables[table].push(row);
  return { tables, ...outcome };
}

/** The same as the recovery screen does it, also of a file that was cut off. */
export const rescueBackup = (own: WrappedUserDb) => withShortFile(own, attemptBackup);
