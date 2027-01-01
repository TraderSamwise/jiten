import type { WrappedUserDb } from "@/db/user-db";
import { type MadeFile, makeFile } from "@/lib/file-transfer";
import { type BackupOutcome, newOutcome, readTables } from "./data-backup";
import { withShortFile } from "./read-around-damage";

/** How many rows one piece of the file has at most. */
const ROWS_AT_ONCE = 5000;

/**
 * The file that `openBackup()` reads, as `{ version: 2, data: { lists: { columns, rows } }, counts }`.
 * Its tables are not under `tables`, so that builds which only know version 1 take nothing of it.
 */
async function* backupPieces(db: WrappedUserDb, outcome: BackupOutcome): AsyncGenerator<string> {
  const counts: Record<string, number> = {};
  const head = JSON.stringify({ version: 2, exportedAt: new Date().toISOString() });
  yield `${head.slice(0, -1)},"data":{`;
  let open = "";
  let columns: string[] = [];
  for await (const { table, rows } of readTables(db, outcome)) {
    if (table !== open) {
      if (open) yield "]},";
      open = table;
      counts[table] = 0;
      columns = Object.keys(rows[0] ?? {});
      yield `${JSON.stringify(table)}:{"columns":${JSON.stringify(columns)},"rows":[`;
    }
    for (let i = 0; i < rows.length; i += ROWS_AT_ONCE) {
      const some = rows.slice(i, i + ROWS_AT_ONCE);
      const values = JSON.stringify(some.map((row) => columns.map((column) => row[column])));
      yield `${counts[table] > 0 ? "," : ""}${values.slice(1, -1)}`;
      counts[table] += some.length;
    }
  }
  yield `${open ? "]}" : ""}},${JSON.stringify({ counts, ...outcome }).slice(1)}`;
}

/** Writes a backup of all that can be read, to be given to the user with `share()`. */
export async function makeBackupFile(db: WrappedUserDb): Promise<BackupOutcome & MadeFile> {
  const outcome = newOutcome();
  const name = `jiten-backup-${new Date().toISOString().slice(0, 10)}.json`;
  const { share } = await makeFile(name, backupPieces(db, outcome), "application/json");
  return { ...outcome, share };
}

/** The same from a file that was cut off. Only under `alone()`, as nothing else may write then. */
export const rescueBackupFile = (own: WrappedUserDb) => withShortFile(own, makeBackupFile);
