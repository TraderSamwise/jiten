import type { Client, InStatement } from "@libsql/client/web";
import { makeDefaultListId } from "@/lib/seed-default-lists";
import { NEXT_VERSION } from "./default-ids";
import { CARDS_MOVED_KEY, getSyncMeta, setSyncMeta } from "./sync-local";
import { BUMP_IF_CHANGED, MARK_CHANGES } from "./sync-schema";
import type { WrappedUserDb } from "./user-db";

/**
 * Builds before JTN-87 gave the built-in lists their fixed ids without a word to the cloud,
 * where the cards stayed in a list that no longer exists. Moves them there, as they are: the
 * latest review stays, whichever device it is from. Every device takes them from there.
 *
 * Which list an old id stood for is known from the cards that this device moved, or from the
 * list itself, which the builds of 7 March 2026 sent.
 */
export async function moveCardsInCloud(db: WrappedUserDb, turso: Client): Promise<void> {
  if (await getSyncMeta(db, CARDS_MOVED_KEY)) return;
  const { rows: lists } = await turso.execute(
    "SELECT id, name FROM lists WHERE is_default = 1 AND id NOT LIKE 'default-%'",
  );
  const { rows: cards } = await turso.execute(
    `SELECT id, list_id FROM srs_cards WHERE list_id NOT LIKE 'default-%'
       AND list_id NOT IN (SELECT id FROM lists)`,
  );
  const movedHere = await db.getAllAsync<{ id: string; list_id: string }>(
    `SELECT id, list_id FROM srs_cards
     WHERE list_id LIKE 'default-%' AND id IN (SELECT value FROM json_each(?))`,
    [JSON.stringify(cards.map((card) => card.id))],
  );
  const listHere = new Map(movedHere.map((card) => [card.id, card.list_id]));
  const fixedIds = new Map(
    lists.map((list) => [String(list.id), makeDefaultListId(String(list.name))]),
  );
  for (const card of cards) {
    const fixedId = listHere.get(String(card.id));
    if (fixedId) fixedIds.set(String(card.list_id), fixedId);
  }
  const moves = [...fixedIds].flatMap(([oldId, fixedId]): InStatement[] => [
    {
      sql: `UPDATE srs_cards SET list_id = ?, updated_at = ${NEXT_VERSION} WHERE list_id = ?`,
      args: [fixedId, oldId],
    },
    { sql: "UPDATE practice_sessions SET list_id = ? WHERE list_id = ?", args: [fixedId, oldId] },
  ]);
  // Without foreign keys, as the cloud never has a built-in list.
  if (moves.length > 0) await turso.migrate([MARK_CHANGES, ...moves, BUMP_IF_CHANGED]);
  await setSyncMeta(db, CARDS_MOVED_KEY, "1");
}
