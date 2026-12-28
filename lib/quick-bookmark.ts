import { and, count, eq, isNull, max } from "drizzle-orm";
import { createNewCard } from "@/stores/srs";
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
 * So the stores move first and the returned undo puts them back if the write
 * does not land; nothing here swallows the error.
 */
function showBookmarkNow(key: string, listId: string, added: boolean): () => void {
  const held = useBookmarkStore.getState().listIdsByKey.get(key)?.has(listId) ?? false;
  if (held === added) return () => {};

  const lists = useListsStore.getState();
  const before = lists.lists.find((list) => list.id === listId)?.entryCount;

  const step = added ? 1 : -1;
  if (before !== undefined) {
    lists.updateList(listId, { entryCount: Math.max(0, before + step) });
  }
  if (added) useBookmarkStore.getState().add(key, listId);
  else useBookmarkStore.getState().remove(key, listId);

  return () => {
    // Relative, not back to what it was: another save may have landed in
    // between, and this one only ever moved the count by one.
    const now = useListsStore.getState().lists.find((list) => list.id === listId)?.entryCount;
    if (now !== undefined) {
      useListsStore.getState().updateList(listId, { entryCount: Math.max(0, now - step) });
    }
    if (added) useBookmarkStore.getState().remove(key, listId);
    else useBookmarkStore.getState().add(key, listId);
  };
}

/**
 * How many writes are in flight for each key.
 *
 * Reconciling against the database is only safe when nothing else is still
 * moving: tap-remove from one list and tap-add to another, and the first
 * write's reconcile would read the database before the second's insert
 * landed and delete a membership the user had just asked for.
 */
const writesInFlight = new Map<string, number>();

function beginWrite(key: string): void {
  writesInFlight.set(key, (writesInFlight.get(key) ?? 0) + 1);
}

function endWrite(key: string): void {
  const left = (writesInFlight.get(key) ?? 1) - 1;
  if (left > 0) writesInFlight.set(key, left);
  else writesInFlight.delete(key);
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

/** Next append position for a list (MAX(position) + 1, or 0 for an empty list). */
async function nextListPosition(db: UserDrizzle, listId: string): Promise<number> {
  const [row] = await startsEdit(
    db
      .select({ maxPos: max(listEntries.position) })
      .from(listEntries)
      .where(eq(listEntries.listId, listId)),
  );
  return (row?.maxPos ?? -1) + 1;
}

// ---------------------------------------------------------------------------
// Word entry DB operations
// ---------------------------------------------------------------------------

export async function addEntryToList(db: UserDrizzle, entryId: number, listId: string) {
  const now = new Date().toISOString();
  const key = `e:${entryId}`;
  const undo = showBookmarkNow(key, listId, true);
  beginWrite(key);
  try {
    await writeInTurn(key, listId, () =>
      writeToList(db, { entryId, kanjiLiteral: null }, listId, now),
    );
  } catch (err) {
    undo();
    await showStored(db, key, listId, () => getEntryListIds(db, entryId));
    throw err;
  } finally {
    endWrite(key);
  }
  reconcileBookmark(key, await getEntryListIds(db, entryId));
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
  const key = `e:${entryId}`;
  const undo = showBookmarkNow(key, listId, false);
  beginWrite(key);
  try {
    await writeInTurn(key, listId, () => unwriteEntryFromList(db, entryId, listId));
  } catch (err) {
    undo();
    await showStored(db, key, listId, () => getEntryListIds(db, entryId));
    throw err;
  } finally {
    endWrite(key);
  }
  reconcileBookmark(key, await getEntryListIds(db, entryId));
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
 * Skipped while another write for the same key is still in flight, because
 * the database cannot yet be telling the truth about it.
 */
function reconcileBookmark(key: string, listIds: readonly string[], ownWrites = 0): void {
  if ((writesInFlight.get(key) ?? 0) > ownWrites) return;
  const held = useBookmarkStore.getState().listIdsByKey.get(key) ?? new Set<string>();
  for (const listId of listIds) if (!held.has(listId)) useBookmarkStore.getState().add(key, listId);
  for (const listId of held) {
    if (!listIds.includes(listId)) useBookmarkStore.getState().remove(key, listId);
  }
}

/**
 * After a refused write. The entry and its card are two statements, so the entry
 * may have been written all the same.
 */
async function showStored(
  db: UserDrizzle,
  key: string,
  listId: string,
  readListIds: () => Promise<string[]>,
): Promise<void> {
  try {
    reconcileBookmark(key, await readListIds(), 1);
    const [row] = await db
      .select({ entryCount: count() })
      .from(listEntries)
      .where(and(eq(listEntries.listId, listId), notDeleted(listEntries.deletedAt)));
    useListsStore.getState().updateList(listId, row);
  } catch {
    // Not readable either. What `undo` shows is the likelier state.
  }
}

export async function getEntryListIds(db: UserDrizzle, entryId: number): Promise<string[]> {
  const rows = await db
    .select({ listId: listEntries.listId })
    .from(listEntries)
    .innerJoin(lists, eq(listEntries.listId, lists.id))
    .where(
      and(
        eq(listEntries.entryId, entryId),
        isNull(listEntries.kanjiLiteral),
        eq(lists.isDefault, 0),
        notDeleted(listEntries.deletedAt),
        notDeleted(lists.deletedAt),
      ),
    );
  return rows.map((r) => r.listId).filter((id) => !isEphemeralListId(id));
}

// ---------------------------------------------------------------------------
// Kanji character DB operations
// ---------------------------------------------------------------------------

export async function addKanjiToList(db: UserDrizzle, kanjiLiteral: string, listId: string) {
  const now = new Date().toISOString();
  const key = `k:${kanjiLiteral}`;
  const undo = showBookmarkNow(key, listId, true);
  beginWrite(key);
  try {
    await writeInTurn(key, listId, () =>
      writeToList(db, { entryId: 0, kanjiLiteral }, listId, now),
    );
  } catch (err) {
    undo();
    await showStored(db, key, listId, () => getKanjiListIds(db, kanjiLiteral));
    throw err;
  } finally {
    endWrite(key);
  }
  reconcileBookmark(key, await getKanjiListIds(db, kanjiLiteral));
}

export async function removeKanjiFromList(db: UserDrizzle, kanjiLiteral: string, listId: string) {
  const key = `k:${kanjiLiteral}`;
  const undo = showBookmarkNow(key, listId, false);
  beginWrite(key);
  try {
    await writeInTurn(key, listId, () => unwriteKanjiFromList(db, kanjiLiteral, listId));
  } catch (err) {
    undo();
    await showStored(db, key, listId, () => getKanjiListIds(db, kanjiLiteral));
    throw err;
  } finally {
    endWrite(key);
  }
  reconcileBookmark(key, await getKanjiListIds(db, kanjiLiteral));
}

async function unwriteKanjiFromList(db: UserDrizzle, kanjiLiteral: string, listId: string) {
  await db
    .update(listEntries)
    .set(withSoftDelete())
    .where(and(eq(listEntries.listId, listId), eq(listEntries.kanjiLiteral, kanjiLiteral)));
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
