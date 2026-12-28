/**
 * Databases that builds before JTN-68 damaged on web. Damaged indexes are rebuilt, once
 * per device; the rest is for the recovery screen. The figures behind this are in
 * docs/ARCHITECTURE.md, "Databases damaged earlier".
 */
import { isDamageError } from "./db-errors";

/** The part of expo-sqlite's database used here. */
interface Db {
  execAsync(sql: string): Promise<void>;
  getAllAsync<T>(sql: string): Promise<T[]>;
}

/** The database's `application_id` once it was found intact or was repaired. */
const CHECKED = 75;

/** Some of the data is lost, or may be. */
export class DamagedDatabaseError extends Error {
  constructor() {
    super(
      "Some of the data in this browser is damaged, most likely because the page was closed while it was saving. A part of it may be missing.",
    );
    this.name = "DamagedDatabaseError";
  }
}

/**
 * Throws `DamagedDatabaseError` if not everything can be put right, and then has changed
 * nothing. Must come before the app writes anything. Leaves foreign keys off.
 */
export async function repairOnce(db: Db): Promise<void> {
  try {
    const [{ application_id }] = await db.getAllAsync<{ application_id: number }>(
      "PRAGMA application_id",
    );
    if (application_id === CHECKED) return;
    if (await isIntact(db)) return await db.execAsync(`PRAGMA application_id = ${CHECKED}`);
    await repair(db);
    console.log("[UserDB] Rebuilt damaged indexes");
  } catch (err) {
    // A refused row is one of two with the same key, and no date says which is the newer.
    const isDamaged = isDamageError(err) || /constraint/i.test(String(err));
    if (err instanceof DamagedDatabaseError || isDamaged) throw new DamagedDatabaseError();
    // No room, or the page is closing. Nothing has changed, and the next start tries again.
    console.warn("[UserDB] Could not check for damage:", String(err));
  }
}

async function isIntact(db: Db): Promise<boolean> {
  const [{ integrity_check }] = await db.getAllAsync<{ integrity_check: string }>(
    "PRAGMA integrity_check(1)",
  );
  return integrity_check === "ok";
}

/** Whether nothing is wrong but the indexes, which `quick_check` only counts. */
async function hasSoundTables(db: Db): Promise<boolean> {
  const found = await db.getAllAsync<{ quick_check: string }>("PRAGMA quick_check(1000)");
  return found.every(({ quick_check }) =>
    /^(ok|wrong # of entries in index .*)$/.test(quick_check),
  );
}

/** One transaction, which is kept only if the database is intact at the end of it. */
async function repair(db: Db): Promise<void> {
  const tables = await db.getAllAsync<{ name: string; keyIndex: string; key: string }>(
    `SELECT t.name, i.name AS keyIndex,
       (SELECT group_concat(name, ', ') FROM pragma_index_info(i.name)) AS key
     FROM sqlite_master t, pragma_index_list(t.name) i
     WHERE t.type = 'table' AND i.origin = 'pk'`,
  );
  // The words of a list must not go with its older double.
  await db.execAsync("PRAGMA foreign_keys = OFF");
  await db.execAsync("BEGIN IMMEDIATE");
  try {
    // Filling a table with damaged pages again could lose rows, and the signs of it.
    if (!(await hasSoundTables(db))) throw new DamagedDatabaseError();
    for (const { name, keyIndex, key } of tables) {
      // An index that still knows a row its table has lost: rebuilding it would wipe out
      // that trace. It can also be a row that was never saved, which looks the same.
      const missing = await exists(
        db,
        `SELECT * FROM (SELECT ${key} FROM ${name} INDEXED BY ${keyIndex} ORDER BY ${key})
         EXCEPT SELECT ${key} FROM ${name} NOT INDEXED`,
      );
      if (missing) throw new DamagedDatabaseError();
      if (await exists(db, doubles(name, key))) await dropOlderDoubles(db, name, key);
    }
    await db.execAsync("REINDEX");
    if (!(await isIntact(db))) throw new DamagedDatabaseError();
    await db.execAsync(`PRAGMA application_id = ${CHECKED}`);
    await db.execAsync("COMMIT");
  } catch (err) {
    await db.execAsync("ROLLBACK").catch(() => {});
    throw err;
  }
}

async function exists(db: Db, query: string): Promise<boolean> {
  const [{ found }] = await db.getAllAsync<{ found: number }>(`SELECT EXISTS (${query}) AS found`);
  return found === 1;
}

/** Keys held twice. The index had lost the row, so the next sync or edit added it again. */
export const doubles = (table: string, key: string) =>
  `SELECT ${key} FROM ${table} NOT INDEXED GROUP BY ${key} HAVING COUNT(*) > 1`;

/** Drops a row's older versions and its exact copies. Any others stay, and stop the repair. */
async function dropOlderDoubles(db: Db, table: string, key: string): Promise<void> {
  // Sync brings a book without its text, so the older one may have the only copy.
  if (table === "books")
    await db.execAsync(
      `UPDATE books SET raw_content = older.raw_content
       FROM (SELECT id, MAX(raw_content) AS raw_content FROM books NOT INDEXED
         WHERE id IN (${doubles(table, key)}) GROUP BY id) AS older
       WHERE older.id = books.id AND books.raw_content IS NULL`,
    );
  const info = await db.getAllAsync<{ name: string }>(`PRAGMA table_info(${table})`);
  const columns = info.map((column) => column.name);
  const isOlder = columns.includes("updated_at")
    ? `updated_at < MAX(updated_at) OVER (PARTITION BY ${key})`
    : "0";
  // The table is emptied and filled again: SQLite does not delete a single row that is
  // missing from an index.
  await db.execAsync(
    `CREATE TEMP TABLE kept AS SELECT rowid AS place, * FROM ${table} NOT INDEXED
     WHERE rowid NOT IN (SELECT place FROM (
       SELECT rowid AS place, ${isOlder} AS older,
         ROW_NUMBER() OVER (PARTITION BY ${columns.join(", ")} ORDER BY rowid) AS nth
       FROM ${table} NOT INDEXED WHERE (${key}) IN (${doubles(table, key)}))
       WHERE older OR nth > 1)`,
  );
  const lost = `SELECT ${key} FROM ${table} NOT INDEXED EXCEPT SELECT ${key} FROM temp.kept`;
  if (await exists(db, lost)) throw new DamagedDatabaseError();
  await db.execAsync(`DELETE FROM ${table}`);
  await db.execAsync(`INSERT INTO ${table} (rowid, ${columns.join(", ")}) SELECT * FROM kept`);
  await db.execAsync("DROP TABLE temp.kept");
}
