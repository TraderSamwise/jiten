import { writeForSure } from "@/db/sync-local";
import { softDelete } from "@/db/sync-helpers";
import type { WrappedUserDb } from "@/db/user-db";
import { noteKey } from "./study-place";

/** As a whole or not at all: cut off half way, a list would be left without its cards. */
export function deleteList(userDb: WrappedUserDb, id: string): Promise<void> {
  return userDb.alone((db) =>
    writeForSure(db, async (tx) => {
      await softDelete(tx, "srs_cards", "list_id = ?", [id]);
      await softDelete(tx, "list_entries", "list_id = ?", [id]);
      await softDelete(tx, "lists", "id = ?", [id]);
      await tx.runAsync("DELETE FROM app_flags WHERE key = ?", [noteKey(id)]);
    }),
  );
}
