import type { Client } from "@libsql/client/web";
import { CLOUD_APPEND_TABLES, MUTABLE_TABLES } from "@/db/sync-helpers";
import type { WrappedUserDb } from "@/db/user-db";
import { USER_DB_MIGRATIONS } from "@/db/user-migrations";

type Row = Record<string, any>;

/** What was added later is unknown to it. */
const isKnown = ({ name }: { name: string }) => name !== "built_in_lists";

/**
 * How builds before the compare sync, for tests that need one beside this build:
 * rows dated after the last sync, in both directions, and what is pushed replaces
 * whatever the server has.
 */
export async function oldSync(db: WrappedUserDb, turso: Client): Promise<void> {
  const get = async (key: string) =>
    (await db.getFirstAsync<Row>("SELECT value FROM sync_meta WHERE key = ?", [key]))?.value ?? "";
  const set = (key: string, value: string) =>
    db.runAsync("INSERT OR REPLACE INTO sync_meta (key, value) VALUES (?, ?)", [key, value]);
  if (!(await get("set_up_by_old_app"))) {
    for (const sql of USER_DB_MIGRATIONS)
      if (!/^\s*(UPDATE|DELETE|CREATE (UNIQUE )?INDEX|CREATE TRIGGER)/i.test(sql))
        await turso.execute(sql).catch(() => {});
    await set("set_up_by_old_app", "1");
  }
  const version = async () => {
    const sql = "SELECT value FROM sync_meta WHERE key = 'push_version'";
    return String((await turso.execute(sql)).rows[0]?.value ?? "0");
  };
  const tables = await Promise.all(
    [...MUTABLE_TABLES, ...CLOUD_APPEND_TABLES].filter(isKnown).map(async (table) => {
      const skip = "excludeCols" in table ? (table.excludeCols as readonly string[]) : [];
      const all = await db.getAllAsync<{ name: string }>(`PRAGMA table_info(${table.name})`);
      const cols = all.map((column) => column.name).filter((name) => !skip.includes(name));
      const into = `INTO ${table.name} (${cols}) VALUES (${cols.map(() => "?")})`;
      const update = cols.map((c) => `${c} = excluded.${c}`);
      const write = cols.includes(table.timestampCol)
        ? `INSERT ${into} ON CONFLICT(${table.pk}) DO UPDATE SET ${update}`
        : `INSERT OR IGNORE ${into}`;
      return { ...table, cols, write };
    }),
  );

  const pulled = new Set<string>();
  if ((await version()) !== (await get("last_seen_push_version"))) {
    const startedAt = new Date().toISOString();
    for (const { name, pk, timestampCol: at, cols, write } of tables) {
      const { rows } = await turso.execute({
        sql: `SELECT ${cols} FROM ${name} WHERE ${at} > ?`,
        args: [await get("last_pulled_at")],
      });
      for (const row of rows as Row[]) {
        const held = await db.getFirstAsync<Row>(
          `SELECT ${at} AS at FROM ${name} WHERE ${pk} = ?`,
          [row[pk]],
        );
        if (held && (row[at] === undefined || held.at >= row[at])) continue;
        await db.runAsync(
          write,
          cols.map((c) => row[c]),
        );
        pulled.add(`${name} ${row[pk]}`);
      }
    }
    await set("last_pulled_at", startedAt);
  }

  const startedAt = new Date().toISOString();
  let pushed = 0;
  for (const table of tables) {
    const filter = "pushFilter" in table ? table.pushFilter : "1";
    const rows = await db.getAllAsync<Row>(
      `SELECT ${table.cols} FROM ${table.name} WHERE ${table.timestampCol} > ? AND ${filter}`,
      [await get("last_pushed_at")],
    );
    for (const row of rows) {
      if (pulled.has(`${table.name} ${row[table.pk]}`)) continue;
      await turso.execute({ sql: table.write, args: table.cols.map((c) => row[c]) });
      pushed++;
    }
  }
  await set("last_pushed_at", startedAt);
  if (pushed > 0)
    await turso.execute(
      `INSERT OR REPLACE INTO sync_meta (key, value) VALUES ('push_version', ${Number(await version()) + 1})`,
    );
  await set("last_seen_push_version", await version());
}
