import type { Client } from "@libsql/client/web";
import type { WrappedUserDb } from "@/db/user-db";

/** A Turso client that talks to a local database instead of the hosted one. */
export function cloudFor(db: WrappedUserDb): Client {
  const execute = async (stmt: string | { sql: string; args?: any[] }) => {
    const { sql, args = [] } = typeof stmt === "string" ? { sql: stmt } : stmt;
    if (/^\s*(SELECT|PRAGMA)/i.test(sql)) return { rows: await db.getAllAsync(sql, args) };
    return { rows: [], rowsAffected: (await db.runAsync(sql, args)).changes };
  };
  const batch = async (stmts: any[]) => {
    const results = [];
    for (const stmt of stmts) results.push(await execute(stmt));
    return results;
  };
  return { execute, batch, migrate: batch } as unknown as Client;
}
