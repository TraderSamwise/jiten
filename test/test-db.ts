/**
 * In-memory SQLite database for testing.
 * Uses better-sqlite3 to provide a real SQLite engine that implements
 * the WrappedUserDb interface, so tests exercise actual SQL queries.
 */
import Database from "better-sqlite3";
import { USER_DB_MIGRATIONS } from "@/db/user-migrations";
import { withTurns } from "@/db/save-turns";
import type { WrappedUserDb } from "@/db/user-db";

/** Has SQLite's `now` follow the clock that a test sets, as it does on a device. */
export function followClock(db: Database.Database): Database.Database {
  const plain = new Database(":memory:");
  const statements = new Map<number, Database.Statement>();
  return db.function("strftime", { varargs: true }, (...args: unknown[]) => {
    if (!statements.has(args.length))
      statements.set(
        args.length,
        plain.prepare(`SELECT strftime(${args.map(() => "?").join(", ")})`).pluck(),
      );
    const at = args[1] === "now" ? new Date().toISOString() : args[1];
    return statements.get(args.length)!.get(args[0], at, ...args.slice(2));
  });
}

export function createMigratedDb(): Database.Database {
  const db = followClock(new Database(":memory:"));
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");

  // Run all migrations
  for (const sql of USER_DB_MIGRATIONS) {
    try {
      db.exec(sql);
    } catch (err: any) {
      // Ignore "duplicate column" errors from ALTER TABLE ADD COLUMN
      // (SQLite doesn't support IF NOT EXISTS for ALTER TABLE)
      if (err.message?.includes("duplicate column")) continue;
      throw err;
    }
  }
  db.pragma(`user_version = ${USER_DB_MIGRATIONS.length}`);
  return db;
}

export function createTestDb(db = createMigratedDb()): WrappedUserDb & { close: () => void } {
  const statements = {
    getAllAsync: async <T>(sql: string, params?: any[]): Promise<T[]> => {
      const stmt = db.prepare(sql);
      return (params ? stmt.all(...params) : stmt.all()) as T[];
    },

    getFirstAsync: async <T>(sql: string, params?: any[]): Promise<T | null> => {
      const stmt = db.prepare(sql);
      return ((params ? stmt.get(...params) : stmt.get()) as T) ?? null;
    },

    runAsync: async (sql: string, params?: any[]) => {
      const stmt = db.prepare(sql);
      const result = params ? stmt.run(...params) : stmt.run();
      return {
        changes: result.changes,
        lastInsertRowId: Number(result.lastInsertRowid),
      };
    },

    sync: () => {},
  };
  return { ...withTurns(statements, statements), close: () => db.close() };
}

/** `db` with some of its statements replaced, for the app and for what runs in `alone`. */
export const withStatements = (
  db: WrappedUserDb,
  replace: (db: WrappedUserDb) => Partial<WrappedUserDb>,
): WrappedUserDb => ({
  ...db,
  ...replace(db),
  alone: (work) => db.alone((own) => work(withStatements(own, replace))),
});
