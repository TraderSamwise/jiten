import type { BackupResult } from "./data-backup";
import { saveAndShareFile } from "@/lib/file-transfer";
import { jsonPieces } from "./json-pieces";

/** Give the user a backup as the file that `importBackup` reads. */
export async function saveBackupFile({ tables, succeeded, failed }: BackupResult): Promise<void> {
  const exportedAt = new Date().toISOString();
  await saveAndShareFile(
    `jiten-backup-${exportedAt.slice(0, 10)}.json`,
    jsonPieces({ version: 1, exportedAt, tables, succeeded, failed }),
    "application/json",
  );
}
