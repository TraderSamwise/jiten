import { generateId } from "@/db/helpers";
import type { WordList } from "@/db/types";
import type { WrappedUserDb } from "@/db/user-db";
import { parseListRow, useListsStore } from "@/stores/lists";

let creating = false;

/** Null for a blank name, or while the last tap on Create is still being written. */
export async function createList(userDb: WrappedUserDb, name: string): Promise<WordList | null> {
  const trimmed = name.trim();
  if (!trimmed || creating) return null;
  creating = true;
  try {
    const id = generateId();
    const now = new Date().toISOString();
    await userDb.runAsync(
      "INSERT OR IGNORE INTO lists (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)",
      [id, trimmed, now, now],
    );
    const row = await userDb.getFirstAsync("SELECT * FROM lists WHERE id = ?", [id]);
    const list: WordList = { ...parseListRow(row), entryCount: 0 };
    useListsStore.getState().addList(list);
    return list;
  } finally {
    creating = false;
  }
}
