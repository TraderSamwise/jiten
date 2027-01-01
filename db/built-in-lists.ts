/**
 * The built-in lists in the cloud. Every device makes them from its dictionary, so their rows in
 * `lists` and `list_entries` stay where they are. What the user has changed goes through a table
 * of its own, `built_in_lists`, with one row for each such list: its settings, the place in it,
 * and the words up to there. The place is a number of words, and the dictionary of another
 * device can have them in another order. So a device that takes the row puts those words first,
 * and keeps its own order for the rest. See "Built-in lists" in docs/ARCHITECTURE.md.
 */
import type { Client } from "@libsql/client/web";
import { dropDoubledWords } from "@/lib/doubled-words";
import { IN_ORDER, putWordsFirst, type Word } from "@/lib/list-order";
import { inTurn } from "@/lib/study-place";
import { isStorageFullError } from "./db-errors";
import type { Sent } from "./receipts";
import {
  COMPARED_VERSION_KEY,
  DATA_OWNER_KEY,
  EPOCH,
  getSyncMeta,
  KNOWN_VERSIONS,
  LAST_PUSHED_AT_KEY,
  NotStoredError,
  placeholdersFor,
  ROWS_OF,
  setSyncMeta,
  SETTINGS_HAD_KEY,
  shifted,
  VERSIONS_KEPT,
  writeForSure,
} from "./sync-local";
import type { WrappedUserDb } from "./user-db";

/**
 * The columns of `lists` that are settings, each with what a new list has. A new one needs more than
 * a line here: see "A new setting of a list" in docs/ARCHITECTURE.md.
 */
const DEFAULTS: Values = {
  ...{ flashcard_mode: "add_order", front_faces: '["kanji"]', back_faces: '["english"]' },
  ...{ configured: 0, auto_play_audio: 0, confusion_detection: 1, voice_mode: 0 },
  ...{ typing_mode: 0, mnemonic_cloze: 0, new_per_session: 10, disable_flip_animation: 0 },
  ...{ disable_swipe_animation: 0, learning_steps: null, relearning_steps: null },
};
const SETTINGS = Object.keys(DEFAULTS);
/** What is chosen at once, and so goes from one device to another together. */
const TOGETHER = [
  ["voice_mode", "typing_mode", "mnemonic_cloze"],
  ["front_faces", "back_faces"],
];
const CHOICES = [
  ...TOGETHER,
  ...SETTINGS.filter((column) => !TOGETHER.flat().includes(column)).map((column) => [column]),
];

/** SQL for a built-in list that the user has changed. Until then its date is when it was made. */
export const IS_CHANGED_BUILT_IN = `is_default = 1 AND id LIKE 'default-%' AND deleted_at IS NULL
  AND updated_at NOT IN (created_at, '${EPOCH}')`;

/** SQL for one whose last change is not in `built_in_lists` yet. */
export const IS_NOT_NOTED = `${IS_CHANGED_BUILT_IN} AND NOT EXISTS (
  SELECT 1 FROM built_in_lists b WHERE b.id = lists.id AND b.updated_at = lists.updated_at)`;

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
type Values = Record<string, string | number | null>;

/** Those of its settings that this build knows. */
function settingsOf({ settings }: { settings: string }): Values {
  const all = JSON.parse(settings) as Values;
  return Object.fromEntries(
    SETTINGS.filter((column) => column in all).map((column) => [
      column,
      all[column] ?? DEFAULTS[column],
    ]),
  );
}
const isAlike = (a: Values, b: Values, columns = SETTINGS) =>
  columns.every((column) => a[column] === b[column]);

/**
 * The settings of two devices that both go back to `base`: each as the one has it that changed it
 * since. If both did, as it is on the one where the list was changed last. Studying
 * saves the settings as they are, so the date alone does not say that one was changed. What they
 * have from `sent`, which may or may not have got there from here, they did not change.
 */
function mergeSettings(
  ours: Values,
  theirs: Values,
  base: Values,
  sent: Values[],
  isOursNewer: boolean,
): Values {
  const merged: Values = {};
  for (const columns of CHOICES) {
    const haveWe = !isAlike(ours, base, columns);
    const haveThey = ![base, ...sent].some((version) => isAlike(theirs, version, columns));
    const from = haveThey && !(haveWe && isOursNewer) ? theirs : ours;
    for (const column of columns) merged[column] = from[column];
  }
  return merged;
}
const wordsOf = ({ words }: { words: string | null }) => JSON.parse(words ?? "[]") as Word[];

/** Those of a list that this device has no column for, which it may have had no room to add. */
async function readLacking(db: WrappedUserDb): Promise<Set<string>> {
  const columns = await db.getAllAsync<{ name: string }>("PRAGMA table_info(lists)");
  return new Set(SETTINGS.filter((column) => !columns.some(({ name }) => name === column)));
}

async function updateList(db: WrappedUserDb, id: string, values: Values): Promise<void> {
  const lacking = await readLacking(db);
  const columns = Object.keys(values).filter((column) => !lacking.has(column));
  await db.runAsync(
    `UPDATE lists SET ${columns.map((column) => `${column} = ?`).join(", ")} WHERE id = ?`,
    [...columns.map((column) => values[column]), id],
  );
}

/** What a row of a list would say now. */
async function readOwn(
  db: WrappedUserDb,
  id: string,
): Promise<{ settings: string; words: string }> {
  const lacking = await readLacking(db);
  const settings = SETTINGS.filter((column) => !lacking.has(column));
  const row = await db.getFirstAsync<{ settings: string; words: string }>(
    `SELECT json_object(${settings.map((column) => `'${column}', ${column}`).join(", ")}) AS settings,
       ${WORDS} AS words FROM lists WHERE id = ?`,
    [id],
  );
  return row!;
}

async function readKnown(db: WrappedUserDb): Promise<Map<string, string[]>> {
  const rows = await db.getAllAsync<{ key: string; value: string }>(
    `SELECT key, value FROM sync_meta WHERE key LIKE '${KNOWN_VERSIONS}%'`,
  );
  return new Map(rows.map((row) => [row.key.slice(KNOWN_VERSIONS.length), JSON.parse(row.value)]));
}

/** What is kept of a version of a list, with a short mark of its words, which are too many. */
type Version = Pick<CloudList, "updated_at" | "place" | "settings"> & { mark?: number };

/** A number that two sets of words have in common only by a rare chance, whatever their order. */
const markOf = (words: Word[]): number =>
  words.reduce<number>((sum, word) => {
    const n = typeof word === "string" ? 1e8 + word.codePointAt(0)! : word;
    return (sum + (((n * 1000003) % 94906249) ** 2 % 94906249)) % 94906249;
  }, 0);

const readVersions = async (db: WrappedUserDb, id: string): Promise<Version[]> =>
  JSON.parse((await getSyncMeta(db, VERSIONS_KEPT + id)) ?? "[]");

/**
 * Notes the versions, and what each of them was. Their row here is written over with the next
 * change, which may not get to the cloud, and by a pull. `rows` are those that are not kept yet.
 */
async function setKnown(
  db: WrappedUserDb,
  id: string,
  versions: string[],
  rows: (CloudList | null | undefined)[] = [],
): Promise<void> {
  const kept = new Map((await readVersions(db, id)).map((row) => [row.updated_at, row]));
  for (const row of rows) {
    if (!row || row.deleted_at) continue;
    const { updated_at, place, settings } = row;
    kept.set(updated_at, { updated_at, place, settings, mark: markOf(wordsOf(row)) });
  }
  const left = versions.flatMap((version) => kept.get(version) ?? []);
  await setSyncMeta(db, KNOWN_VERSIONS + id, JSON.stringify(versions));
  await setSyncMeta(db, VERSIONS_KEPT + id, JSON.stringify(left));
}

/** Whether they are of the owner of the data here, which nobody is without one. */
async function areOfOwner(db: WrappedUserDb): Promise<boolean> {
  const row = await db.getFirstAsync<{ yes: number }>(
    `SELECT EXISTS (SELECT 1 FROM sync_meta a JOIN sync_meta b ON a.value = b.value
       WHERE a.key = ? AND b.key = ?) AS yes`,
    [ROWS_OF, DATA_OWNER_KEY],
  );
  // Native gives no row for a read that failed.
  if (!row) throw new Error("The database could not be read.");
  return !!row.yes;
}

/**
 * Before anything reads the rows or sends them. Builds that do not know the table leave it as it
 * is when the data gets another owner, or none. So the rows count only with a note of whose they
 * are, which those builds clear or leave, and then it names another one.
 *
 * `sync()` refuses data without an owner, so a sync comes here once for each owner. Without one,
 * as where the lists are made or deleted before the first sign-in, there is nothing to keep.
 */
export async function dropRowsOfOthers(tx: WrappedUserDb): Promise<void> {
  if (await areOfOwner(tx)) return;
  const rows = await tx.runAsync("DELETE FROM built_in_lists");
  const known = await tx.runAsync(`DELETE FROM sync_meta WHERE key LIKE '${KNOWN_VERSIONS}%'`);
  await tx.runAsync(`DELETE FROM sync_meta WHERE key LIKE '${VERSIONS_KEPT}%'`);
  // The next compare brings those that the cloud has of this owner.
  if (rows.changes + known.changes > 0)
    await tx.runAsync("DELETE FROM sync_meta WHERE key = ?", [COMPARED_VERSION_KEY]);
  await tx.runAsync("DELETE FROM sync_meta WHERE key = ?", [ROWS_OF]);
  await tx.runAsync(
    "INSERT INTO sync_meta (key, value) SELECT ?, value FROM sync_meta WHERE key = ?",
    [ROWS_OF, DATA_OWNER_KEY],
  );
}

/**
 * Writes a list as it is here for the next push, the place and its words at once. Settings that
 * this device does not have stay as they were in `before`.
 */
async function noteList(
  db: WrappedUserDb,
  id: string,
  before: (CloudList | null | undefined)[] = [],
): Promise<void> {
  const all = [...before, await readOwn(db, id)].map((row) => JSON.parse(row?.settings ?? "{}"));
  await db.runAsync(
    `INSERT INTO built_in_lists (id, place, words, settings, updated_at)
     SELECT id, study_position, ${WORDS}, ?, updated_at FROM lists WHERE id = ?
     ON CONFLICT(id) DO UPDATE SET place = excluded.place, words = excluded.words,
       settings = excluded.settings, updated_at = excluded.updated_at, deleted_at = NULL`,
    [JSON.stringify(Object.assign({}, ...all)), id],
  );
}

/** Stores a row as the cloud has it, which the push then leaves out. */
const storeRow = (db: WrappedUserDb, row: CloudList) =>
  db.runAsync(
    `INSERT OR REPLACE INTO built_in_lists (id, place, words, settings, updated_at, deleted_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [row.id, row.place, row.words, row.settings, row.updated_at, row.deleted_at],
  );

/** Takes a row of the cloud for what is here. */
async function takeList(tx: WrappedUserDb, list: CloudList): Promise<void> {
  const { id, place, updated_at } = list;
  if (list.deleted_at) {
    // Every device has the list. So it stays, as one that nobody has changed.
    await tx.runAsync("UPDATE lists SET study_position = 0, updated_at = created_at WHERE id = ?", [
      id,
    ]);
  } else {
    await putWordsFirst(tx, id, wordsOf(list));
    await updateList(tx, id, { ...settingsOf(list), study_position: place, updated_at });
  }
  await setKnown(tx, id, [updated_at], [list]);
}

/**
 * Takes over what has come from the cloud of these lists, where they are made already: after a
 * pull, and once they are made. One that was changed here since is left to `mergeBuiltInLists()`
 * of the next sync, as the change can be from during this one. To be called `inTurn()` with the
 * answers of a study session, each of which reads the place and then writes it.
 */
export async function takeListsOfCloud(tx: WrappedUserDb): Promise<void> {
  await dropRowsOfOthers(tx);
  const lists = await tx.getAllAsync<CloudList & { here: string; is_changed: number }>(
    `SELECT b.*, lists.updated_at AS here,
       lists.id IN (SELECT id FROM lists WHERE ${IS_CHANGED_BUILT_IN}) AS is_changed
     FROM built_in_lists b JOIN lists ON lists.id = b.id
     WHERE lists.is_default = 1 AND lists.deleted_at IS NULL
       AND EXISTS (SELECT 1 FROM list_entries WHERE list_id = b.id)`,
  );
  const known = await readKnown(tx);
  for (const list of lists) {
    const isAsInCloud = list.here === known.get(list.id)?.[0];
    if (list.is_changed ? isAsInCloud && list.updated_at > list.here : !list.deleted_at)
      await takeList(tx, list);
  }
}

/**
 * A setting that this device did not have at the last sync, as after an update, holds its default
 * here, which nobody chose. So it gets what the cloud had. Returns how many lists that changed.
 */
async function fillNewSettings(db: WrappedUserDb): Promise<number> {
  const lacking = await readLacking(db);
  const have = SETTINGS.filter((column) => !lacking.has(column));
  const noted = await getSyncMeta(db, SETTINGS_HAD_KEY);
  if (noted === JSON.stringify(have)) return 0;
  const had = noted ? (JSON.parse(noted) as string[]) : have;
  const added = have.filter((column) => !had.includes(column));
  return writeForSure(db, async (tx) => {
    let filled = 0;
    for (const id of added.length > 0 ? (await readKnown(tx)).keys() : []) {
      const last = (await readVersions(tx, id)).at(-1);
      const settings = last ? settingsOf(last) : {};
      for (const column of added.filter((name) => name in settings)) {
        const { changes } = await tx.runAsync(
          `UPDATE lists SET ${column} = ? WHERE id = ? AND ${column} IS ? AND ${column} IS NOT ?`,
          [settings[column], id, DEFAULTS[column], settings[column]],
        );
        filled += changes;
      }
    }
    await setSyncMeta(tx, SETTINGS_HAD_KEY, JSON.stringify(have));
    return filled;
  });
}

const isNoRoom = (err: unknown) => err instanceof NotStoredError || isStorageFullError(err);

/**
 * Whether a version in the cloud is not the one with this date here. Two devices that merge the
 * same row give theirs the same date.
 */
function isOther(theirs: CloudList, find: (at: string) => Version | undefined): boolean {
  const ours = find(theirs.updated_at);
  if (!ours || theirs.deleted_at) return false;
  const settings = settingsOf(ours);
  return (
    ours.place !== theirs.place ||
    (ours.mark ?? markOf(wordsOf(theirs))) !== markOf(wordsOf(theirs)) ||
    !isAlike(settings, { ...settings, ...settingsOf(theirs) })
  );
}

/** A list as it is here, and whether `built_in_lists` has it. */
interface Here {
  id: string;
  place: number;
  updated_at: string;
  has_row: number;
}

/**
 * The state of a list that was changed here and, without knowing of it, on another device: the
 * words of both, those of the larger place first, and each setting as it was changed since the
 * version that both go back to. Returns its version, or null if the row of the cloud was taken as
 * it is.
 */
async function mergeList(
  tx: WrappedUserDb,
  ours: Here & { settings: string; words: string },
  theirs: CloudList,
  base: Values,
  sent: Values[],
): Promise<string | null> {
  const isOursNewer = ours.updated_at > theirs.updated_at;
  const isOurPlace = ours.place === theirs.place ? isOursNewer : ours.place > theirs.place;
  // A setting that the other build does not know was not changed there.
  const [own, others] = [ours, theirs].map((list) => ({ ...base, ...settingsOf(list) }));
  const settings = mergeSettings(own, others, base, sent, isOursNewer);
  const [words, lesser] = (isOurPlace ? [ours, theirs] : [theirs, ours]).map(wordsOf);
  const counted = new Set(words);
  const more = lesser.filter((word) => !counted.has(word));
  const isTheirs = !isOurPlace && more.length === 0 && isAlike(settings, others);
  if (!isOursNewer && (theirs.deleted_at || isTheirs)) {
    await takeList(tx, theirs);
    return null;
  }
  const isOurs = isOurPlace && more.length === 0 && isAlike(settings, own);
  if (theirs.deleted_at || (isOursNewer && isOurs)) return ours.updated_at;
  const all = [...words, ...more];
  await putWordsFirst(tx, theirs.id, all);
  // Newer than both, but not than what a third device has changed since. Two devices can merge
  // the same row at once, and then the one with the larger place has the later date.
  const place = all.length;
  const updated_at = shifted(isOursNewer ? ours.updated_at : theirs.updated_at, 1 + place);
  await updateList(tx, theirs.id, { ...settings, study_position: place, updated_at });
  return updated_at;
}

/**
 * Before each sync, for the lists that were changed here since the cloud was last seen to have
 * them: looks what it has now, brings the two together, and writes the result for the push.
 * Returns how many lists that changed here.
 */
export async function mergeBuiltInLists(db: WrappedUserDb, turso: Client): Promise<number> {
  const readChanged = async (from: WrappedUserDb) => {
    const known = await readKnown(from);
    const lists = await from.getAllAsync<Here>(
      `SELECT id, study_position AS place, updated_at,
         id IN (SELECT id FROM built_in_lists) AS has_row
       FROM lists WHERE ${IS_CHANGED_BUILT_IN}`,
    );
    // After a hard sync there is no row, and the cloud can have lost its own.
    const changed = lists.filter(
      (list) => !list.has_row || known.get(list.id)?.[0] !== list.updated_at,
    );
    return { known, changed: new Map(changed.map((list) => [list.id, list])) };
  };
  if (!(await areOfOwner(db)))
    await writeForSure(db, dropRowsOfOthers).catch(async (err) => {
      // Without room the sync can go on only if there are none.
      if (await db.getFirstAsync("SELECT 1 FROM built_in_lists LIMIT 1")) throw err;
      if (!isNoRoom(err)) throw err;
    });
  let filled = 0;
  try {
    filled = await inTurn(() => fillNewSettings(db));
  } catch (err) {
    // Nor are the lists sent then, as that would send the defaults.
    if (!isNoRoom(err)) throw err;
    return 0;
  }
  const ids = [...(await readChanged(db)).changed.keys()];
  // A device without any room can still send the rest.
  if (ids.length === 0) return filled;
  const { rows } = await turso.execute({
    sql: `SELECT id, place, words, settings, updated_at, deleted_at FROM built_in_lists
      WHERE id IN (${placeholdersFor(ids)})`,
    args: ids,
  });
  const inCloud = new Map((rows as unknown as CloudList[]).map((row) => [row.id, { ...row }]));
  let merged = 0;
  const merge = async (tx: WrappedUserDb) => {
    merged = 0;
    const { known, changed } = await readChanged(tx);
    const pushedAt = (await getSyncMeta(tx, LAST_PUSHED_AT_KEY)) ?? "";
    for (const id of ids) {
      const here = changed.get(id);
      const theirs = inCloud.get(id);
      if (!here) continue;
      const ours = { ...here, ...(await readOwn(tx, id)) };
      let versions = known.get(id) ?? [];
      const isSame =
        theirs?.updated_at === ours.updated_at &&
        theirs.place === ours.place &&
        markOf(wordsOf(theirs)) === markOf(wordsOf(ours)) &&
        isAlike({ ...settingsOf(ours), ...settingsOf(theirs) }, settingsOf(ours));
      if (isSame) {
        await storeRow(tx, theirs);
        await setKnown(tx, id, [ours.updated_at], [theirs]);
        continue;
      }
      // Not changed here since it was seen there, so what is newer there comes with the pull.
      if (theirs && versions[0] === ours.updated_at && theirs.updated_at > ours.updated_at)
        continue;
      const noted = await tx.getFirstAsync<CloudList>("SELECT * FROM built_in_lists WHERE id = ?", [
        id,
      ]);
      let version: string | null = ours.updated_at;
      // Builds from before they were kept have only the row.
      const kept = [
        ...(await readVersions(tx, id)),
        ...(noted && !noted.deleted_at ? [noted] : []),
      ];
      const find = (at = "") => kept.find((row) => row.updated_at === at);
      const isKnown = theirs && versions.includes(theirs.updated_at) && !isOther(theirs, find);
      if (theirs && !isKnown) {
        const settings = (row?: Version): Values => ({ ...DEFAULTS, ...(row && settingsOf(row)) });
        const sent = versions.slice(1).flatMap((at) => find(at) ?? []);
        version = await mergeList(
          tx,
          ours,
          theirs,
          settings(find(versions[0])),
          sent.map(settings),
        );
        if (version !== ours.updated_at) merged++;
        if (version === null) {
          await storeRow(tx, theirs);
          continue;
        }
      }
      // The cloud takes none that is older than what it has.
      if (theirs)
        versions = isKnown
          ? versions.slice(versions.indexOf(theirs.updated_at) + 1)
          : versions.filter((at) => at > theirs.updated_at);
      // The date of a deletion, or of a clock that was ahead, must not stand against it.
      const before = [theirs?.updated_at ?? "", ...versions, noted?.updated_at ?? ""]
        .sort()
        .at(-1)!;
      if (version < before || (version === before && version !== versions.at(-1))) {
        version = shifted(before, 1);
        await updateList(tx, id, { updated_at: version });
      }
      await noteList(tx, id, [noted, theirs]);
      const sent = versions.filter((known) => known && known !== version);
      const sql = "SELECT * FROM built_in_lists WHERE id = ?";
      const next = await tx.getFirstAsync<CloudList>(sql, [id]);
      await setKnown(tx, id, [theirs?.updated_at ?? "", ...sent, version], [noted, theirs, next]);
      // The push takes what is dated after the last one. The rest only a compare finds.
      if (version <= pushedAt)
        await tx.runAsync("DELETE FROM sync_meta WHERE key = ?", [COMPARED_VERSION_KEY]);
    }
  };
  try {
    // Else the place would count words twice, which another device has once.
    await dropDoubledWords(db);
    await inTurn(() => writeForSure(db, merge));
  } catch (err) {
    // Without room it waits for a later sync. A pull takes nothing from a list changed here.
    if (!isNoRoom(err)) throw err;
    return filled;
  }
  return filled + merged;
}

/** Made from what each version says that is kept of a list, by `versionOf()` it. */
export async function readContents(db: WrappedUserDb): Promise<Map<string, number>> {
  const contents = new Map<string, number>();
  for (const id of (await readKnown(db)).keys())
    for (const { updated_at: at, place, mark, settings } of await readVersions(db, id)) {
      const text = `${place} ${mark} ${settings}`;
      const says = [...text].reduce((n, c) => (Math.imul(n, 31) + c.codePointAt(0)!) | 0, 0);
      contents.set(versionOf({ key: id, at }), says);
    }
  return contents;
}
export const versionOf = ({ key, at }: Sent) => `${key} ${at}`;

/** Once the cloud has taken these versions: what it gets from others goes back to them. */
export async function noteSentLists(db: WrappedUserDb, sent: Sent[]): Promise<void> {
  if (sent.length === 0) return;
  const known = await readKnown(db);
  for (const [key, versions] of known) {
    const taken = new Set(sent.filter((row) => row.key === key).map(({ at }) => at));
    const last = versions.findLastIndex((at) => taken.has(at));
    if (last > 0) await setKnown(db, key, versions.slice(last));
  }
}

/** With a deletion of all lists: the app makes these anew, so only this can tell the cloud. */
export async function noteDeletedLists(tx: WrappedUserDb, at: string): Promise<void> {
  await dropRowsOfOthers(tx);
  // Of nobody's data no cloud has anything.
  if (!(await areOfOwner(tx))) return;
  const changed = await tx.getAllAsync<{ id: string }>(
    `SELECT id FROM lists WHERE ${IS_CHANGED_BUILT_IN} UNION
     SELECT id FROM built_in_lists WHERE deleted_at IS NULL`,
  );
  const known = await readKnown(tx);
  await tx.runAsync(`DELETE FROM sync_meta WHERE key LIKE '${VERSIONS_KEPT}%'`);
  for (const { id } of changed) {
    await noteList(tx, id);
    await tx.runAsync("UPDATE built_in_lists SET deleted_at = ?, updated_at = ? WHERE id = ?", [
      at,
      at,
      id,
    ]);
    await setKnown(tx, id, [...(known.get(id) ?? [""]), at]);
  }
}
