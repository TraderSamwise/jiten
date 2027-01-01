import type { SQLiteBindParams, SQLiteDatabase } from "expo-sqlite";

/**
 * `db` for one search, which fails at its next statement once `isWanted` says no. A browser runs one
 * statement at a time, and a search there has several slow ones. So one that nobody waits for any
 * more makes the next one wait, unless it stops. What it gives then, mostly an error, is not for
 * showing.
 */
export function whileWanted(db: SQLiteDatabase, isWanted: () => boolean): SQLiteDatabase {
  const check = () => {
    if (!isWanted()) throw new Error("The search is outdated");
  };
  const asked = {
    getAllAsync: async <T>(source: string, params: SQLiteBindParams = []) => {
      check();
      return db.getAllAsync<T>(source, params);
    },
    getFirstAsync: async <T>(source: string, params: SQLiteBindParams = []) => {
      check();
      return db.getFirstAsync<T>(source, params);
    },
  };
  return Object.assign(Object.create(db), asked);
}
