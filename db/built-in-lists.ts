/**
 * The built-in lists in the cloud. Every device makes them from its dictionary, so their rows in
 * `lists` and `list_entries` stay where they are. What the user has changed goes through a table
 * of its own, `built_in_lists`, with one row for each such list: its settings, the place in it,
 * and the words up to there. The place is a number of words, and the dictionary of another
 * device can have them in another order. So a device that takes the row puts those words first,
 * and keeps its own order for the rest. See "Built-in lists" in docs/ARCHITECTURE.md.
 */
import type { Client } from "@libsql/client/web";
import { IN_ORDER, putWordsFirst, type Word } from "@/lib/list-order";
import { isStorageFullError } from "./db-errors";
import {
  COMPARED_VERSION_KEY,
  EPOCH,
  getSyncMeta,
  LAST_PUSHED_AT_KEY,
  NotStoredError,
  placeholdersFor,
  shifted,
  writeForSure,
} from "./sync-local";
import type { WrappedUserDb } from "./user-db";
import { isUpToDate } from "./user-migrations";

/** The columns of `lists` that are settings. */
const SETTINGS = [
  ...["flashcard_mode", "front_faces", "back_faces", "configured", "auto_play_audio"],
  ...["confusion_detection", "voice_mode", "typing_mode", "mnemonic_cloze", "new_per_session"],
  ...["disable_flip_animation", "disable_swipe_animation", "learning_steps", "relearning_steps"],
];

/** SQL for a built-in list that the user has changed. Until then its date is when it was made. */
export const IS_CHANGED_BUILT_IN = `is_default = 1 AND id LIKE 'default-%' AND deleted_at IS NULL
  AND updated_at NOT IN (created_at, '${EPOCH}')`;

/** One whose last change is not noted for the cloud. */
const IS_TO_NOTE = `${IS_CHANGED_BUILT_IN} AND NOT EXISTS (
  SELECT 1 FROM built_in_lists b WHERE b.id = lists.id AND b.updated_at >= lists.updated_at)`;

const WORDS = `(SELECT json_group_array(word) FROM (
  SELECT word FROM (
    SELECT COALESCE(kanji_literal, entry_id) AS word, ROW_NUMBER() OVER (ORDER BY ${IN_ORDER}) AS n
    FROM list_entries WHERE list_id = lists.id AND deleted_at IS NULL)
  WHERE n <= lists.study_position ORDER BY n))`;

interface CloudList {
  id: string;
  place: number;
  words: string | null;
  settings: string;
  updated_at: string;
  deleted_at: string | null;
}

/** Writes what has changed in these lists for the next push, the place and its words at once. */
export async function noteChangedLists(db: WrappedUserDb): Promise<void> {
  await db.runAsync(
    `INSERT INTO built_in_lists (id, place, words, settings, updated_at)
     SELECT id, study_position, ${WORDS},
       json_object(${SETTINGS.map((column) => `'${column}', ${column}`).join(", ")}), updated_at
     FROM lists WHERE ${IS_TO_NOTE}
     ON CONFLICT(id) DO UPDATE SET place = excluded.place, words = excluded.words,
       settings = excluded.settings, updated_at = excluded.updated_at, deleted_at = NULL`,
  );
}

/** Those of its settings that this build knows. */
function settingsOf({ settings }: CloudList): Record<string, string | number | null> {
  const all = JSON.parse(settings) as Record<string, string | number | null>;
  return Object.fromEntries(
    SETTINGS.filter((column) => column in all).map((column) => [column, all[column]]),
  );
}
const wordsOf = ({ words }: CloudList) => JSON.parse(words ?? "[]") as Word[];

const updateList = (
  db: WrappedUserDb,
  id: string,
  values: Record<string, string | number | null>,
) =>
  db.runAsync(
    `UPDATE lists SET ${Object.keys(values)
      .map((column) => `${column} = ?`)
      .join(", ")} WHERE id = ?`,
    [...Object.values(values), id],
  );

/**
 * Takes over what the cloud has newer of these lists, where they are made already: after a pull,
 * and once they are made. One that was deleted elsewhere stays, as every device has it, but as
 * one that nobody has changed, with the place at its beginning.
 */
export async function takeListsOfCloud(tx: WrappedUserDb): Promise<void> {
  const newer = await tx.getAllAsync<CloudList>(
    `SELECT b.* FROM built_in_lists b JOIN lists ON lists.id = b.id
     WHERE lists.is_default = 1 AND lists.deleted_at IS NULL AND EXISTS (SELECT 1 FROM list_entries WHERE list_id = b.id)
       AND CASE WHEN lists.id IN (SELECT id FROM lists WHERE ${IS_CHANGED_BUILT_IN})
         THEN lists.updated_at < b.updated_at ELSE b.deleted_at IS NULL END`,
  );
  for (const list of newer) {
    const { id, place, updated_at } = list;
    if (list.deleted_at) {
      await tx.runAsync(
        "UPDATE lists SET study_position = 0, updated_at = created_at WHERE id = ?",
        [id],
      );
      continue;
    }
    await putWordsFirst(tx, id, wordsOf(list));
    await updateList(tx, id, { ...settingsOf(list), study_position: place, updated_at });
  }
}

/**
 * Before each sync. A list that was changed here, and of which this device has neither sent nor
 * taken anything, may have another place in the cloud. Then the larger one stays, as neither
 * device knew of the other, with the settings that were changed last. From then on the newer row
 * wins, as with any other. Returns how many lists it changed here.
 */
export async function joinBuiltInLists(db: WrappedUserDb, turso: Client): Promise<number> {
  // On a phone the table can come with the next launch.
  if (!(await isUpToDate(db))) return 0;
  const isNew = "id NOT IN (SELECT id FROM built_in_lists)";
  const changed = await db.getAllAsync<{ id: string; is_new: number }>(
    `SELECT id, ${isNew} AS is_new FROM lists WHERE ${IS_TO_NOTE}`,
  );
  // A device without any room can still send the rest.
  if (changed.length === 0) return 0;
  const ids = changed.filter((list) => list.is_new).map(({ id }) => id);
  const { rows } =
    ids.length > 0
      ? await turso.execute({
          sql: `SELECT * FROM built_in_lists WHERE deleted_at IS NULL AND id IN (${placeholdersFor(ids)})`,
          args: ids,
        })
      : { rows: [] };
  let joined = 0;
  const join = async (tx: WrappedUserDb) => {
    for (const theirs of rows as unknown as CloudList[]) {
      const ours = await tx.getFirstAsync<{ place: number; updated_at: string }>(
        `SELECT study_position AS place, updated_at FROM lists WHERE id = ? AND ${isNew}`,
        [theirs.id],
      );
      if (!ours) continue;
      const isOursNewer = ours.updated_at > theirs.updated_at;
      const isOursFurther = ours.place > theirs.place;
      // Else the newer row has the larger place too.
      if (ours.place === theirs.place || isOursNewer === isOursFurther) continue;
      // Newer than both, but not than what another device has changed since.
      const updated_at = shifted(isOursNewer ? ours.updated_at : theirs.updated_at, 1);
      if (isOursNewer) await putWordsFirst(tx, theirs.id, wordsOf(theirs));
      const taken = isOursNewer ? { study_position: theirs.place } : settingsOf(theirs);
      await updateList(tx, theirs.id, { ...taken, updated_at });
      joined++;
    }
    // What was changed before the last push only a compare finds.
    await tx.runAsync(
      `DELETE FROM sync_meta WHERE key = ? AND EXISTS (
         SELECT 1 FROM lists WHERE ${IS_TO_NOTE} AND updated_at <= ?)`,
      [COMPARED_VERSION_KEY, (await getSyncMeta(tx, LAST_PUSHED_AT_KEY)) ?? ""],
    );
    await noteChangedLists(tx);
  };
  try {
    await writeForSure(db, join);
  } catch (err) {
    // Without room it waits for a later sync, unless a pull could then take the place from here.
    const isFull = err instanceof NotStoredError || isStorageFullError(err);
    if (!isFull || rows.length > 0) throw err;
    return 0;
  }
  return joined;
}

/** For lists that a backup brings back: newer than the note that they were deleted. */
export async function outliveDeletion(db: WrappedUserDb, ids: unknown[]): Promise<void> {
  const deleted = await db.getAllAsync<CloudList>(
    `SELECT b.* FROM built_in_lists b JOIN lists ON lists.id = b.id
     WHERE b.deleted_at IS NOT NULL AND b.updated_at >= lists.updated_at
       AND b.id IN (SELECT value FROM json_each(?))
       AND b.id IN (SELECT id FROM lists WHERE ${IS_CHANGED_BUILT_IN})`,
    [JSON.stringify(ids)],
  );
  for (const { id, updated_at } of deleted)
    await db.runAsync("UPDATE lists SET updated_at = ? WHERE id = ?", [shifted(updated_at, 1), id]);
}
