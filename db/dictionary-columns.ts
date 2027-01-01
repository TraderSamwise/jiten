import type * as SQLite from "expo-sqlite";

/** The names of the columns that a table has in this dictionary. */
export async function columnsOf(db: SQLite.SQLiteDatabase, table: string): Promise<Set<string>> {
  const columns = await db.getAllAsync<{ name: string }>(`PRAGMA table_info(${table})`, []);
  return new Set(columns.map(({ name }) => name));
}

/** Whether this dictionary has a column that came with a later version. */
export async function hasColumn(
  db: SQLite.SQLiteDatabase,
  table: string,
  column: string,
): Promise<boolean> {
  return (await columnsOf(db, table)).has(column);
}
