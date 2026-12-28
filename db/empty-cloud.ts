import type { Client } from "@libsql/client/web";
import { SERVER_TABLES } from "./sync-schema";
import { REQUEST_LIMIT_MS } from "./turso-client";

const DAY_MS = 24 * 60 * 60_000;

/**
 * Remove every row the server has of an account, not just mark it deleted, and make sure of it.
 *
 * The server's version stays as it is. A new one would have each device that is still signed in
 * compare, find that the server lacks everything, and send it all again.
 */
export async function emptyCloud(turso: Client): Promise<void> {
  const columns = await turso.batch(
    SERVER_TABLES.map((table) => ({ sql: `PRAGMA table_info(${table})`, args: [] })),
    "read",
  );
  // A new account's server has none until its first sync.
  const tables = SERVER_TABLES.filter((_, i) => columns[i].rows.length > 0);
  if (tables.length === 0) return;

  const { rows } = await turso.execute("SELECT julianday('now') AS now");
  // Once the app has given up, a request still on its way must not empty the cloud after all.
  const until = Number(rows[0].now) + REQUEST_LIMIT_MS / DAY_MS;
  await turso.migrate(
    tables.map((table) => ({
      sql: `DELETE FROM ${table} WHERE julianday('now') < ?`,
      args: [until],
    })),
  );

  const left = await turso.batch(
    tables.map((table) => ({ sql: `SELECT 1 FROM ${table} LIMIT 1`, args: [] })),
    "read",
  );
  if (left.some((result) => result.rows.length > 0))
    throw new Error(
      "Some of your data is still in the cloud. Another device may be sending it: sign out there first.",
    );
}
