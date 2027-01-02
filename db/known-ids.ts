import type * as SQLite from "expo-sqlite";

/** Those of these words that the dictionary on this device has, in their order. */
export async function keepKnownIds(db: SQLite.SQLiteDatabase, ids: number[]): Promise<number[]> {
  const rows = await db.getAllAsync<{ id: number }>(
    "SELECT id FROM entries WHERE id IN (SELECT value FROM json_each(?))",
    [JSON.stringify(ids)],
  );
  const known = new Set(rows.map((row) => row.id));
  return ids.filter((id) => known.has(id));
}
