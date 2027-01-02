import { generateId } from "@/db/helpers";
import type { WordList } from "@/db/types";
import type { WrappedUserDb } from "@/db/user-db";
import { parseListRow, useListsStore } from "@/stores/lists";
import { DEFAULT_NEW_PER_SESSION } from "@/stores/simple-srs";

/** Null for a blank name. */
export async function createList(userDb: WrappedUserDb, name: string): Promise<WordList | null> {
  const trimmed = name.trim();
  if (!trimmed) return null;
  const id = generateId();
  const now = new Date().toISOString();
  const newPerSession = DEFAULT_NEW_PER_SESSION;
  await userDb.runAsync(
    "INSERT OR IGNORE INTO lists (id, name, new_per_session, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
    [id, trimmed, newPerSession, now, now],
  );
  // Not read back: if that failed, the list would be there and seem not to be.
  const list = parseListRow({
    id,
    name: trimmed,
    newPerSession,
    createdAt: now,
    updatedAt: now,
    entryCount: 0,
    kanjiCount: 0,
  });
  useListsStore.getState().addList(list);
  return list;
}
