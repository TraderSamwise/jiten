/**
 * The hosted sync database, in memory.
 *
 * It behaves as libsql-server does over HTTP: foreign keys are enforced, a batch
 * is applied whole or not at all, `migrate` is a batch with foreign keys off, and
 * a failed batch says which statement failed.
 */
import Database from "better-sqlite3";
import { LibsqlBatchError, LibsqlError, type Client, type InStatement } from "@libsql/client/web";

/** `clock` for a server beside devices whose own clocks are wrong. */
export function createSyncServer(clock: () => number = Date.now): Database.Database {
  const db = new Database(":memory:");
  db.pragma("foreign_keys = ON");
  // SQLite's own clock would not follow the one of the test.
  db.function("julianday", (at) => {
    if (at !== "now") throw new Error("Only the time now is known here");
    return clock() / 86_400_000 + 2440587.5;
  });
  return db;
}

function asReported(err: unknown) {
  const { message, code } = err as Error & { code?: string };
  const isConstraint = /constraint/i.test(message);
  return {
    message: `SQLite error: ${message}`,
    code: isConstraint ? "SQLITE_CONSTRAINT" : code === "SQLITE_FULL" ? code : "SQLITE_UNKNOWN",
  };
}

/** A device's connection. `offline()` is asked before each request. */
export function connect(db: Database.Database, offline: () => boolean = () => false): Client {
  const run = (statement: InStatement | string) => {
    const { sql, args = [] } =
      typeof statement === "string" ? { sql: statement, args: [] } : statement;
    const prepared = db.prepare(sql);
    if (!prepared.reader) {
      return { columns: [], rows: [], rowsAffected: prepared.run(...(args as unknown[])).changes };
    }
    const columns = prepared.columns().map((column) => column.name);
    const rows = (prepared.all(...(args as unknown[])) as Record<string, unknown>[]).map((raw) => ({
      ...Object.fromEntries(columns.map((column, i) => [i, raw[column]])),
      ...raw,
    }));
    return { columns, rows, rowsAffected: 0 };
  };

  const request = async <T>(work: () => T): Promise<T> => {
    if (offline()) throw new Error("Network request failed");
    return work();
  };

  const batch = (statements: (InStatement | string)[]) =>
    db.transaction(() =>
      statements.map((statement, i) => {
        try {
          return run(statement);
        } catch (err) {
          const { message, code } = asReported(err);
          throw new LibsqlBatchError(message, i, code);
        }
      }),
    )();

  return {
    execute: (statement: InStatement | string) =>
      request(() => {
        try {
          return run(statement);
        } catch (err) {
          const { message, code } = asReported(err);
          throw new LibsqlError(message, code);
        }
      }),
    batch: (statements: InStatement[]) => request(() => batch(statements)),
    migrate: (statements: InStatement[]) =>
      request(() => {
        db.pragma("foreign_keys = OFF");
        try {
          return batch(statements);
        } finally {
          db.pragma("foreign_keys = ON");
        }
      }),
  } as unknown as Client;
}
