/**
 * The hosted sync database, in memory.
 *
 * It behaves as libsql-server does over HTTP: foreign keys are enforced, a batch
 * is applied whole or not at all, `migrate` is a batch with foreign keys off, and
 * a failed batch says which statement failed.
 */
import Database from "better-sqlite3";
import { LibsqlBatchError, LibsqlError, type Client, type InStatement } from "@libsql/client/web";

/** `clock` for a server beside devices whose own clocks are wrong, `copy` for one that is restored. */
export function createSyncServer(clock: () => number = Date.now, copy?: Buffer): Database.Database {
  const db = new Database(copy ?? ":memory:");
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

/**
 * A device's connection. `offline()` is asked before each request, and so is `giveUp`: if it
 * says yes, the device hears nothing, and the request arrives whenever `arrive` is called.
 */
export function connect(
  db: Database.Database,
  offline: () => boolean = () => false,
  giveUp: (arrive: () => void) => boolean = () => false,
): Client {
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
    const arrive = () => {
      try {
        work();
      } catch {
        // The server tells only the one who asked, who no longer listens.
      }
    };
    if (giveUp(arrive)) throw new Error("Network request timed out");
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

const toWire = (value: unknown) =>
  value === null
    ? { type: "null" }
    : typeof value !== "number"
      ? { type: "text", value: String(value) }
      : Number.isInteger(value)
        ? { type: "integer", value: String(value) }
        : { type: "float", value };

/**
 * The same server as the app's own client reaches it. Give it that client's requests, by
 * standing in for `fetch`, to test what happens to them on the way.
 */
export function answerOverHttp(db: Database.Database, body: string): Response {
  const texts = new Map<number, string>();
  const run = ({ sql, sql_id, args = [], named_args = [] }: any) => {
    const prepared = db.prepare(sql ?? texts.get(sql_id));
    const values = args.map((arg: any) => (arg.type === "null" ? null : arg.value));
    const named = named_args.map(({ name, value: { type, value } }: any) => [
      name.replace(/^[:@$]/, ""),
      type === "integer" ? Number(value) : value,
    ]);
    if (named.length > 0) values.push(Object.fromEntries(named));
    if (!prepared.reader)
      return { cols: [], rows: [], affected_row_count: prepared.run(...values).changes };
    const rows = prepared.raw().all(...values) as unknown[][];
    const cols = prepared.columns().map(({ name }) => ({ name }));
    return { cols, rows: rows.map((row) => row.map(toWire)), affected_row_count: 0 };
  };
  const batch = (steps: any[]) => {
    const step_results: unknown[] = [];
    const step_errors: unknown[] = [];
    const holds = (condition: any): boolean =>
      !condition ||
      (condition.type === "not" ? !holds(condition.cond) : !!step_results[condition.step]);
    steps.forEach(({ stmt, condition }, i) => {
      step_results[i] = step_errors[i] = null;
      if (!holds(condition)) return;
      try {
        step_results[i] = run(stmt);
      } catch (err) {
        step_errors[i] = asReported(err);
      }
    });
    return { step_results, step_errors };
  };
  const results = JSON.parse(body).requests.map(({ type, ...request }: any) => {
    try {
      if (type === "store_sql") texts.set(request.sql_id, request.sql);
      const result =
        type === "execute"
          ? run(request.stmt)
          : type === "batch"
            ? batch(request.batch.steps)
            : undefined;
      return { type: "ok", response: { type, result } };
    } catch (err) {
      return { type: "error", error: asReported(err) };
    }
  });
  return new Response(JSON.stringify({ baton: null, base_url: null, results }), {
    headers: { "content-type": "application/json" },
  });
}
