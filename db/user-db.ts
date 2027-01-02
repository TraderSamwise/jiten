import type { DB, QueryResult } from "@op-engineering/op-sqlite";
import { notifyDbError } from "@/components/GlobalErrorHandler";
import { captureException } from "@/lib/sentry";
import { isClosedUserDbConnectionError, noteUserDbError } from "./db-errors";
import { withTurns } from "./save-turns";

/**
 * Wraps op-sqlite's DB to match the expo-sqlite API our screens already use.
 * This lets us swap the underlying driver without changing any screen code.
 */
export interface WrappedUserDb {
  getAllAsync: <T>(sql: string, params?: any[]) => Promise<T[]>;
  getFirstAsync: <T>(sql: string, params?: any[]) => Promise<T | null>;
  runAsync: (sql: string, params?: any[]) => Promise<{ changes: number; lastInsertRowId: number }>;
  /**
   * Run `work`, such as a restore, with no other statement of the app in between. It has to
   * use the database it is given: any other waits for it to end, so awaiting that never ends.
   * Errors go to the caller alone, not to the recovery screen.
   */
  alone: <T>(work: (db: WrappedUserDb) => Promise<T>) => Promise<T>;
  sync: () => void;
}

interface WrapUserDbOptions {
  shouldNotifyError?: (err: unknown) => boolean;
}

const CHANGES_ROWS = /^\s*(INSERT|REPLACE|UPDATE|DELETE|WITH)\b/i;

/** Needs count_changes. A write that fails has no count, or one it then rolled back. */
function wasRefused(sql: string, { rows, rowsAffected }: QueryResult): boolean {
  if (!CHANGES_ROWS.test(sql)) return false;
  return rows.length === 0 || (Number(Object.values(rows[0])[0]) > 0 && rowsAffected === 0);
}

/** The driver drops the reason, so this cannot say which constraint it was. */
export class RefusedWriteError extends Error {
  constructor() {
    super("Write refused: a constraint failed, or the database could not store it");
    this.name = "RefusedWriteError";
  }
}

function refusedWrite(sql: string): Error {
  const err = new RefusedWriteError();
  console.error("[UserDB] runAsync REFUSED\n  SQL:", sql.slice(0, 200));
  // Not the recovery screen: resetting the database is no cure for a refused row.
  captureException(err, { tags: { type: "database", refused: "true" } });
  return err;
}

export function wrapUserDb(db: DB, options?: WrapUserDbOptions): WrappedUserDb {
  // op-sqlite returns a statement that failed while running as if it had worked.
  // With this on, a write returns one row, the number of rows it changed, unless it failed.
  db.executeSync("PRAGMA count_changes = ON");
  const countsChanges = db.executeSync("PRAGMA count_changes").rows[0]?.count_changes === 1;
  if (!countsChanges) captureException(new Error("count_changes is off: refused writes are lost"));

  const statements = (shouldNotify: (err: unknown) => boolean) => ({
    getAllAsync: async <T>(sql: string, params?: any[]): Promise<T[]> => {
      try {
        const result: QueryResult = await db.execute(sql, params);
        return result.rows as T[];
      } catch (err) {
        // TODO: skip console.error for isClosedUserDbConnectionError (benign DB
        // reconnect race on userId change) — it spams dev LogBox with "Null connection".
        console.error("[UserDB] getAllAsync FAILED:", String(err), "\n  SQL:", sql.slice(0, 200));
        noteUserDbError(err);
        if (shouldNotify(err)) notifyDbError(err, sql);
        throw err;
      }
    },

    getFirstAsync: async <T>(sql: string, params?: any[]): Promise<T | null> => {
      try {
        const result: QueryResult = await db.execute(sql, params);
        return (result.rows[0] as T) ?? null;
      } catch (err) {
        console.error("[UserDB] getFirstAsync FAILED:", String(err), "\n  SQL:", sql.slice(0, 200));
        noteUserDbError(err);
        if (shouldNotify(err)) notifyDbError(err, sql);
        throw err;
      }
    },

    runAsync: async (sql: string, params?: any[]) => {
      let result: QueryResult;
      try {
        result = await db.execute(sql, params);
      } catch (err) {
        console.error("[UserDB] runAsync FAILED:", String(err), "\n  SQL:", sql.slice(0, 200));
        noteUserDbError(err);
        if (shouldNotify(err)) notifyDbError(err, sql);
        throw err;
      }
      if (countsChanges && wasRefused(sql, result)) throw refusedWrite(sql);
      return {
        changes: result.rowsAffected,
        lastInsertRowId: result.insertId ?? 0,
      };
    },

    sync: () => db.sync(),
  });

  return withTurns(
    statements(
      (err) => !isClosedUserDbConnectionError(err) && (options?.shouldNotifyError?.(err) ?? true),
    ),
    statements(() => false),
  );
}
