/**
 * The user database behind the native wrapper, on a stand-in for op-sqlite.
 *
 * It fails as the real driver does (cpp/libsql/bridge.cpp): preparing a bad
 * statement throws, but an error while one runs ends it without a word.
 */
import type { DB, QueryResult } from "@op-engineering/op-sqlite";
import type Database from "better-sqlite3";
import { wrapUserDb } from "@/db/user-db";
import { createMigratedDb } from "./test-db";

/** With `canClose` false it goes on for another connection to the same file. */
export function likeOpSqlite(db: Database.Database, canClose = true): DB {
  const executeSync = (sql: string, params: any[] = []): QueryResult => {
    const statement = db.prepare(sql);
    const rows: any[] = [];
    try {
      if (statement.reader) for (const row of statement.iterate(...params)) rows.push(row);
      else statement.run(...params);
    } catch (err) {
      // Not SQLite's error but better-sqlite3's own, such as a missing parameter.
      if (!String((err as { code?: string }).code).startsWith("SQLITE_")) throw err;
    }
    const { changes } = db.prepare("SELECT changes() AS changes").get() as { changes: number };
    return { rows, rowsAffected: changes };
  };
  return {
    executeSync,
    execute: async (sql: string, params?: any[]) => executeSync(sql, params),
    sync: () => {},
    close: () => void (canClose && db.close()),
  } as unknown as DB;
}

export function createNativeTestDb(db = createMigratedDb()) {
  return { ...wrapUserDb(likeOpSqlite(db)), close: () => db.close() };
}
