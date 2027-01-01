import type * as SQLite from "expo-sqlite";

/** Whether this dictionary has a column that came with a later version. */
export async function hasColumn(
  db: SQLite.SQLiteDatabase,
  table: string,
  column: string,
): Promise<boolean> {
  const columns = await db.getAllAsync<{ name: string }>(`PRAGMA table_info(${table})`, []);
  return columns.some(({ name }) => name === column);
}
