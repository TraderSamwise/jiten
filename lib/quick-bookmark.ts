import { and, count, eq, inArray, isNull, max, sql } from "drizzle-orm";
import { createNewCard } from "@/stores/srs";
import {
  changesUnderWay,
  noteListChange,
  readBetweenChanges,
  type BookmarkChange,
} from "@/stores/bookmark-changes";
import { useBookmarkStore } from "@/stores/bookmarks";
import { useListsStore } from "@/stores/lists";
import { listEntries, lists, srsCards } from "@/db/schema";
import { generateId, notDeleted, withSoftDelete } from "@/db/helpers";
import type { UserDrizzle } from "@/db/drizzle";
import { isEphemeralListId } from "@/lib/smart-review";
import { startsEdit } from "@/db/web-lock";

// ---------------------------------------------------------------------------
// Session state (resets on app restart, shared across components)
// ---------------------------------------------------------------------------

export let lastUsedListId: string | null = null;
export let lastQuickActionEntryId: number | null = null;
export let lastQuickActionKanjiLiteral: string | null = null;

export function setLastUsedListId(id: string | null) {
  lastUsedListId = id;
}

export function setLastQuickActionEntryId(entryId: number | null) {
  lastQuickActionEntryId = entryId;
}

export function setLastQuickActionKanjiLiteral(literal: string | null) {
  lastQuickActionKanjiLiteral = literal;
}

/**
 * Show the bookmark before writing it.
 *
 * The button and the reader's highlight both read the stores, and the write
 * underneath is several statements — a MAX(position), two INSERTs, and on the
 * way out two UPDATEs. Waiting for them is what made saving a word feel slow.
 * So the stores move first, and `changeBookmark` corrects them if the write
 * does not land; nothing here swallows the error. False if it was shown already.
 */
function showBookmarkNow({ key, listId, added }: BookmarkChange): boolean {
  const held = useBookmarkStore.getState().listIdsByKey.get(key)?.has(listId) ?? false;
  if (held === added) return false;

  const lists = useListsStore.getState();
  const before = lists.lists.find((list) => list.id === listId);

  const step = added ? 1 : -1;
  if (before?.entryCount !== undefined) {
    const { entryCount, kanjiCount = 0 } = before;
    lists.updateList(listId, {
      entryCount: Math.max(0, entryCount + step),
      kanjiCount: Math.max(0, kanjiCount + (key.startsWith("k:") ? step : 0)),
    });
  }
  if (added) useBookmarkStore.getState().add(key, listId);
  else useBookmarkStore.getState().remove(key, listId);
  return true;
}

/** The latest write to each word of each list, done or under way. */
const lastWrites = new Map<string, Promise<void>>();

/**
 * Writes to one word of one list in the order they were asked for. Each takes
 * several statements, so an add overtaken by the removal after it left the word
 * in the list.
 */
async function writeInTurn(key: string, listId: string, write: () => Promise<void>) {
  const place = `${key} ${listId}`;
  const before = lastWrites.get(place);
  const turn = before ? before.catch(() => {}).then(write) : write();
  lastWrites.set(place, turn);
  try {
    await turn;
  } finally {
    if (lastWrites.get(place) === turn) lastWrites.delete(place);
  }
}

/**
 * Next append position for a list, 0 for an empty one. Entries may have come from
 * the cloud without a position, and the devices that ranked them counted those too.
 */
async function nextListPosition(db: UserDrizzle, listId: string): Promise<number> {
  const [row] = await startsEdit(
    db
      .select({ maxPos: max(listEntries.position), entries: count() })
      .from(listEntries)
      .where(eq(listEntries.listId, listId)),
  );
  return Math.max((row?.maxPos ?? -1) + 1, row?.entries ?? 0);
}

// ---------------------------------------------------------------------------
// Word entry DB operations
// ---------------------------------------------------------------------------

export async function addEntryToList(db: UserDrizzle, entryId: number, listId: string) {
  const now = new Date().toISOString();
  await changeBookmark(
    db,
    { key: `e:${entryId}`, listId, added: true },
    () => writeToList(db, { entryId, kanjiLiteral: null }, listId, now),
    () => getEntryListIds(db, entryId),
  );
}

/** Adds what is missing of a list entry and its card, and nothing twice. */
async function writeToList(
  db: UserDrizzle,
  item: { entryId: number; kanjiLiteral: string | null },
  listId: string,
  now: string,
): Promise<void> {
  const inList = (table: typeof listEntries | typeof srsCards) =>
    and(
      eq(table.listId, listId),
      eq(table.entryId, item.entryId),
      item.kanjiLiteral == null
        ? isNull(table.kanjiLiteral)
        : eq(table.kanjiLiteral, item.kanjiLiteral),
      notDeleted(table.deletedAt),
    );

  const [entry] = await startsEdit(
    db.select({ id: listEntries.id }).from(listEntries).where(inList(listEntries)).limit(1),
  );
  if (!entry) {
    await db
      .insert(listEntries)
      .values({
        id: generateId(),
        listId,
        ...item,
        addedAt: now,
        position: await nextListPosition(db, listId),
        updatedAt: now,
      })
      .onConflictDoNothing();
  }

  const [existing] = await db
    .select({ id: srsCards.id })
    .from(srsCards)
    .where(inList(srsCards))
    .limit(1);
  if (existing) return;
  const card = createNewCard();
  await db
    .insert(srsCards)
    .values({
      id: generateId(),
      ...item,
      listId,
      due: card.due.toISOString(),
      stability: card.stability,
      difficulty: card.difficulty,
      elapsedDays: card.elapsed_days,
      scheduledDays: card.scheduled_days,
      reps: card.reps,
      lapses: card.lapses,
      state: card.state,
      lastReview: card.last_review?.toISOString() ?? null,
      frontMode: "kanji",
      backMode: "english",
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing();
}

export async function removeEntryFromList(db: UserDrizzle, entryId: number, listId: string) {
  await changeBookmark(
    db,
    { key: `e:${entryId}`, listId, added: false },
    () => unwriteEntryFromList(db, entryId, listId),
    () => getEntryListIds(db, entryId),
  );
}

async function unwriteEntryFromList(db: UserDrizzle, entryId: number, listId: string) {
  await db
    .update(listEntries)
    .set(withSoftDelete())
    .where(
      and(
        eq(listEntries.listId, listId),
        eq(listEntries.entryId, entryId),
        isNull(listEntries.kanjiLiteral),
        notDeleted(listEntries.deletedAt),
      ),
    );
  await db
    .update(srsCards)
    .set(withSoftDelete())
    .where(
      and(
        eq(srsCards.entryId, entryId),
        eq(srsCards.listId, listId),
        isNull(srsCards.kanjiLiteral),
      ),
    );
}

/**
 * Put the store's idea of which lists hold a key back onto the database's.
 *
 * Reconciling against the database is only safe when nothing else is still
 * moving: tap-remove from one list and tap-add to another, and the first
 * write's reconcile would read the database before the second's insert
 * landed and delete a membership the user had just asked for.
 */
async function reconcileBookmark(key: string, readListIds: () => Promise<string[]>): Promise<void> {
  await readBetweenChanges(readListIds, (listIds) => {
    if (changesUnderWay.some((change) => change.key === key)) return;
    const { listIdsByKey, add, remove } = useBookmarkStore.getState();
    const held = listIdsByKey.get(key) ?? new Set<string>();
    for (const listId of listIds) if (!held.has(listId)) add(key, listId);
    for (const listId of held) if (!listIds.includes(listId)) remove(key, listId);
  });
}

/** Lists whose count on screen was only moved by one, and not yet read again. */
const listsToCount = new Set<string>();

/** Left to the last change under way, as the counts are not final before that. */
async function countLists(db: UserDrizzle): Promise<void> {
  if (changesUnderWay.length > 0) return;
  const listIds = [...listsToCount];
  await readBetweenChanges(
    () =>
      db
        .select({
          listId: listEntries.listId,
          entryCount: count(),
          kanjiCount: count(listEntries.kanjiLiteral),
        })
        .from(listEntries)
        .where(and(inArray(listEntries.listId, listIds), notDeleted(listEntries.deletedAt)))
        .groupBy(listEntries.listId),
    (rows) => {
      if (changesUnderWay.length > 0) return;
      for (const listId of listIds) {
        const { entryCount = 0, kanjiCount = 0 } = rows.find((row) => row.listId === listId) ?? {};
        useListsStore.getState().updateList(listId, { entryCount, kanjiCount });
        listsToCount.delete(listId);
      }
    },
  );
}

/** Shows the change, writes it, and then shows what the database holds. */
async function changeBookmark(
  db: UserDrizzle,
  change: BookmarkChange,
  write: () => Promise<void>,
  readListIds: () => Promise<string[]>,
): Promise<void> {
  const { key, listId, added } = change;
  const shown = showBookmarkNow(change);
  listsToCount.add(listId);
  changesUnderWay.push(change);
  try {
    await writeInTurn(key, listId, write);
  } catch (err) {
    end();
    // The entry and its card are two statements, so the entry may be stored all
    // the same. If that cannot be read either, it most likely is not.
    await reconcileBookmark(key, readListIds).catch(() => {
      if (shown) showBookmarkNow({ key, listId, added: !added });
    });
    await countLists(db).catch(() => {});
    throw err;
  }
  end();
  // Stored, whether or not this can be read. The database wrapper reports it if not.
  await reconcileBookmark(key, readListIds).catch(() => {});
  await countLists(db).catch(() => {});

  function end() {
    changesUnderWay.splice(changesUnderWay.indexOf(change), 1);
    noteListChange();
  }
}

export async function getEntryListIds(db: UserDrizzle, entryId: number): Promise<string[]> {
  const ofTheUser = db
    .select({ id: lists.id })
    .from(lists)
    .where(and(eq(lists.isDefault, 0), notDeleted(lists.deletedAt)));
  const rows = await db
    .select({ listId: listEntries.listId })
    .from(listEntries)
    .where(
      and(
        inArray(listEntries.listId, ofTheUser),
        eq(listEntries.entryId, entryId),
        // The `+` keeps SQLite from the index of the kanji, which has every word of every list, those
        // of the built-in ones too, under "no kanji".
        sql`+${listEntries.kanjiLiteral} IS NULL`,
        notDeleted(listEntries.deletedAt),
      ),
    );
  return rows.map((r) => r.listId).filter((id) => !isEphemeralListId(id));
}

// ---------------------------------------------------------------------------
// Kanji character DB operations
// ---------------------------------------------------------------------------

export async function addKanjiToList(db: UserDrizzle, kanjiLiteral: string, listId: string) {
  const now = new Date().toISOString();
  await changeBookmark(
    db,
    { key: `k:${kanjiLiteral}`, listId, added: true },
    () => writeToList(db, { entryId: 0, kanjiLiteral }, listId, now),
    () => getKanjiListIds(db, kanjiLiteral),
  );
}

export async function removeKanjiFromList(db: UserDrizzle, kanjiLiteral: string, listId: string) {
  await changeBookmark(
    db,
    { key: `k:${kanjiLiteral}`, listId, added: false },
    () => unwriteKanjiFromList(db, kanjiLiteral, listId),
    () => getKanjiListIds(db, kanjiLiteral),
  );
}

async function unwriteKanjiFromList(db: UserDrizzle, kanjiLiteral: string, listId: string) {
  await db
    .update(listEntries)
    .set(withSoftDelete())
    .where(
      and(
        eq(listEntries.listId, listId),
        eq(listEntries.kanjiLiteral, kanjiLiteral),
        notDeleted(listEntries.deletedAt),
      ),
    );
  await db
    .update(srsCards)
    .set(withSoftDelete())
    .where(and(eq(srsCards.kanjiLiteral, kanjiLiteral), eq(srsCards.listId, listId)));
}

export async function getKanjiListIds(db: UserDrizzle, kanjiLiteral: string): Promise<string[]> {
  const rows = await db
    .select({ listId: listEntries.listId })
    .from(listEntries)
    .innerJoin(lists, eq(listEntries.listId, lists.id))
    .where(
      and(
        eq(listEntries.kanjiLiteral, kanjiLiteral),
        eq(lists.isDefault, 0),
        notDeleted(listEntries.deletedAt),
        notDeleted(lists.deletedAt),
      ),
    );
  return rows.map((r) => r.listId).filter((id) => !isEphemeralListId(id));
}
