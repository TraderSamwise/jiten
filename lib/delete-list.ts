import { COMPARED_VERSION_KEY, shifted, writeForSure } from "@/db/sync-local";
import { softDelete } from "@/db/sync-helpers";
import type { WrappedUserDb } from "@/db/user-db";
import { startsEdit } from "@/db/web-lock";
import { UNTOUCHED_DATE } from "./seed-default-lists";
import { noteKey } from "./study-place";

/**
 * Whether a restore made this list for words without one (`findLostLists()`), and nobody has used
 * it since: it was not renamed or set up, and no word or card of it is newer than the restore.
 */
async function isUntouchedRecovery(tx: WrappedUserDb, id: string): Promise<boolean> {
  const isNewer = (table: string) =>
    `EXISTS (SELECT 1 FROM ${table} WHERE list_id = lists.id AND updated_at > lists.created_at)`;
  return !!(await tx.getFirstAsync(
    `SELECT 1 FROM lists WHERE id = ? AND is_default = 0 AND updated_at = ?
       AND NOT ${isNewer("list_entries")} AND NOT ${isNewer("srs_cards")}`,
    [id, UNTOUCHED_DATE],
  ));
}

/** As a whole or not at all: cut off half way, a list would be left without its cards. */
export function deleteList(userDb: WrappedUserDb, id: string): Promise<void> {
  const deletion = writeForSure(userDb, async (tx) => {
    // It has the id of the real list, which another device may still have. So the deletion is newer
    // than the recovered list, and older than the real one, which comes back with its words. No
    // date tells the sync of it, so the next one compares.
    const isRecovery = await isUntouchedRecovery(tx, id);
    const at = isRecovery ? shifted(UNTOUCHED_DATE, 1) : new Date().toISOString();
    await softDelete(tx, "srs_cards", "list_id = ?", [id], at);
    await softDelete(tx, "list_entries", "list_id = ?", [id], at);
    await softDelete(tx, "lists", "id = ?", [id], at);
    if (isRecovery)
      await tx.runAsync("DELETE FROM sync_meta WHERE key = ?", [COMPARED_VERSION_KEY]);
    await tx.runAsync("DELETE FROM app_flags WHERE key = ?", [noteKey(id)]);
  });
  // Another window refuses the BEGIN, which is not reported as an edit by itself.
  return startsEdit(deletion);
}
