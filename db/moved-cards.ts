import type { Client, Row } from "@libsql/client/web";
import { makeDefaultListId } from "@/lib/seed-default-lists";
import { LastFound } from "./last-found";
import { CARDS_MOVED_KEY, getSyncMeta, MOVED_VERSION, setSyncMeta } from "./sync-local";
import { BUMP_IF_CHANGED, MARK_CHANGES, prepareServer } from "./sync-schema";
import type { WrappedUserDb } from "./user-db";

/** What the cloud has under old list ids. */
interface Search {
  at: string;
  lists: Row[];
  cards: Row[];
  sessions: Row[];
  /** Nothing of it is left to move, but the device had no room to note that. */
  isDone?: boolean;
}
const lastSearch = new LastFound<Search>();

/** Cards listed in one request: 1.3 MB, which gets through at 20 KB/s in the time it has. */
const CARDS_LISTED = 10_000;

async function search(turso: Client): Promise<Search> {
  const at = new Date().toISOString();
  const inOldList = `list_id NOT LIKE 'default-%'
    AND list_id NOT IN (SELECT id FROM lists WHERE is_default IS NOT 1)`;
  const cardsAfter = (id: string) => ({
    sql: `SELECT id, list_id FROM srs_cards WHERE ${inOldList} AND id > ?
      ORDER BY id LIMIT ${CARDS_LISTED}`,
    args: [id],
  });
  const [{ rows: lists }, { rows: sessions }, { rows: firstCards }] = await turso.batch(
    [
      // One alone of its date is the user's own: releases before March 2026 marked those too
      // that were named like a built-in one, but made the built-in ones several at a time.
      `SELECT id, name FROM lists WHERE is_default = 1 AND id NOT LIKE 'default-%'
         AND created_at IN (SELECT created_at FROM lists WHERE is_default = 1
           GROUP BY created_at HAVING COUNT(*) > 1)`,
      `SELECT DISTINCT list_id FROM practice_sessions WHERE ${inOldList}`,
      cardsAfter(""),
    ],
    "read",
  );
  const cards = [...firstCards];
  for (let page = firstCards; page.length === CARDS_LISTED; ) {
    ({ rows: page } = await turso.execute(cardsAfter(String(page[page.length - 1].id))));
    for (const card of page) cards.push(card);
  }
  return lastSearch.keep(turso, { at, lists, cards, sessions });
}

/**
 * Builds before JTN-87 gave the built-in lists their fixed ids without a word to the cloud,
 * where the cards stayed in a list that no longer exists. Moves them there, as they are: the
 * latest review stays, whichever device it is from. Every device takes them from there.
 *
 * Which list an old id stood for is known from the cards that this device moved, or from the
 * list itself, which the builds of 7 March 2026 sent. So this comes before anything that
 * replaces the cards here: a pull, or a hard sync, which must not go on if this fails.
 *
 * In the background, a try after one that failed goes on with what that found in the cloud.
 */
export async function moveCardsInCloud(
  db: WrappedUserDb,
  turso: Client | null,
  background = false,
): Promise<void> {
  if (await getSyncMeta(db, CARDS_MOVED_KEY)) return;
  if (!turso) throw new Error("There is no connection to the cloud.");
  // Before a hard sync, no sync may have done so yet. It asks for nothing once it is done.
  await prepareServer(db, turso);
  let before = background ? lastSearch.recent(turso) : null;
  if (before?.isDone) {
    try {
      // Is there room again? The cloud may have got more since, so the note is still no.
      await setSyncMeta(db, CARDS_MOVED_KEY, "");
    } catch {
      return;
    }
    before = null;
  }
  const found = before ?? (await search(turso));
  const { lists, cards, sessions } = found;
  // Past the indexes, of which damage may have left one that cannot be read or has lost a row.
  const movedHere = await db.getAllAsync<{ id: string; list_id: string }>(
    `SELECT id, list_id FROM srs_cards NOT INDEXED
     WHERE list_id LIKE 'default-%' AND id IN (SELECT value FROM json_each(?))`,
    [JSON.stringify(cards.map((card) => card.id))],
  );
  // The user's own by what this device knows, or one that has yet to get its fixed id here,
  // along with its cards. `giveDefaultsFixedIds` has the cloud looked through again then.
  const keptHere = await db.getAllAsync<{ id: string }>(
    `SELECT id FROM lists NOT INDEXED WHERE (is_default = 0 OR deleted_at IS NULL)
       AND id IN (SELECT value FROM json_each(?))`,
    [JSON.stringify(lists.map((list) => list.id))],
  );
  const listHere = new Map(movedHere.map((card) => [card.id, card.list_id]));
  const fixedIds = new Map(
    lists.map((list) => [String(list.id), makeDefaultListId(String(list.name))]),
  );
  for (const card of cards) {
    const fixedId = listHere.get(String(card.id));
    if (fixedId) fixedIds.set(String(card.list_id), fixedId);
  }
  for (const { id } of keptHere) fixedIds.delete(id);
  const inUse = new Set([...cards, ...sessions].map((row) => String(row.list_id)));
  const moves = [...fixedIds].filter(([oldId]) => inUse.has(oldId));
  if (moves.length > 0) {
    // In one statement for each table, as each reads the whole table.
    const args = Array(2).fill(JSON.stringify(Object.fromEntries(moves)));
    const move = (table: string, alsoSet = "") => ({
      sql: `UPDATE ${table} SET list_id = (SELECT value FROM json_each(?) WHERE key = list_id)${alsoSet}
        WHERE list_id IN (SELECT key FROM json_each(?))`,
      args,
    });
    // Without foreign keys, as the cloud never has a built-in list.
    await turso.migrate([
      MARK_CHANGES,
      move("srs_cards", `, updated_at = ${MOVED_VERSION}`),
      move("practice_sessions"),
      BUMP_IF_CHANGED,
    ]);
  }
  // The cloud may have got more since that search. If this sync can move cards now, it looks
  // before it takes any. Only a new search says that all is done.
  lastSearch.forget(turso);
  if (before) return moveCardsInCloud(db, turso);
  try {
    await setSyncMeta(db, CARDS_MOVED_KEY, "1");
  } catch {
    // A device without room can still send.
    lastSearch.keep(turso, { ...found, isDone: true });
  }
}
