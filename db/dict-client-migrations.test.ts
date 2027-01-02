import { describe, it, expect, beforeEach, vi } from "vitest";
import Database from "better-sqlite3";
import type { SQLiteDatabase } from "expo-sqlite";
import { runClientDictMigrations, CLIENT_DICT_MIGRATIONS } from "./dict-client-migrations";
import { determineUpdateAction } from "./dict-download";
import { DICT_VERSION, DICT_BASE_VERSION } from "./dict-version";
import { DICT_DB_PATH, hasDictDb } from "../test/dictionary-db";

// ─── Adapter: wrap better-sqlite3 to match expo-sqlite's async interface ───

function wrapBetterSqlite(db: Database.Database): SQLiteDatabase {
  return {
    execAsync: async (sql: string) => {
      db.exec(sql);
    },
    getFirstAsync: async <T>(sql: string, params?: unknown[]): Promise<T | null> => {
      const stmt = db.prepare(sql);
      return (params ? stmt.get(...params) : stmt.get()) as T | null;
    },
  } as unknown as SQLiteDatabase;
}

// ─── runClientDictMigrations tests ───

describe("runClientDictMigrations", () => {
  let rawDb: Database.Database;
  let db: SQLiteDatabase;

  beforeEach(() => {
    rawDb = new Database(":memory:");
    rawDb.exec("CREATE TABLE dict_meta (key TEXT PRIMARY KEY, value TEXT)");
    rawDb.exec("INSERT INTO dict_meta (key, value) VALUES ('version', '14')");
    rawDb.exec("CREATE TABLE test_table (id INTEGER PRIMARY KEY)");
    db = wrapBetterSqlite(rawDb);
  });

  it("returns fromVersion when no migrations match the range", async () => {
    const result = await runClientDictMigrations(db, 14, 14);
    expect(result).toBe(14);
  });

  it("skips every registered migration below the device's version", async () => {
    rawDb.exec(`UPDATE dict_meta SET value = '${DICT_VERSION}'`);
    const result = await runClientDictMigrations(db, DICT_VERSION, DICT_VERSION);
    expect(result).toBe(DICT_VERSION);
  });

  it("adds the column each registered migration promises", async () => {
    // The real list, not a fixture: a migration whose ALTER names a table or a
    // column the dict does not have fails on every device at once.
    rawDb.exec(
      "CREATE TABLE kanji_characters (literal TEXT PRIMARY KEY, heisig_index INTEGER, heisig_keyword TEXT, heisig_lesson INTEGER, stroke_count INTEGER, jlpt_level INTEGER)",
    );
    rawDb.exec("CREATE TABLE entries (id INTEGER PRIMARY KEY, jlpt_level INTEGER)");
    rawDb.exec(`UPDATE dict_meta SET value = '${DICT_BASE_VERSION}'`);
    const result = await runClientDictMigrations(db, DICT_BASE_VERSION, DICT_VERSION);
    expect(result).toBe(DICT_VERSION);
    const cols = (rawDb.pragma("table_info(kanji_characters)") as { name: string }[]).map(
      (c) => c.name,
    );
    expect(cols).toContain("glyph_origin");
  });
});

// ─── Integration test with real SQLite ───

describe("client migration integration (manual SQL)", () => {
  it("applies sequential migrations and updates dict_meta", () => {
    const rawDb = new Database(":memory:");
    rawDb.exec("CREATE TABLE dict_meta (key TEXT PRIMARY KEY, value TEXT)");
    rawDb.exec("INSERT INTO dict_meta (key, value) VALUES ('version', '14')");
    rawDb.exec("CREATE TABLE kanji (literal TEXT PRIMARY KEY, stroke_count INTEGER)");

    // Simulate migrations v15 and v16
    const migrations = [
      {
        version: 15,
        description: "Add heisig_lesson",
        sql: ["ALTER TABLE kanji ADD COLUMN heisig_lesson INTEGER"],
      },
      {
        version: 16,
        description: "Add frequency col",
        sql: ["ALTER TABLE kanji ADD COLUMN frequency INTEGER"],
      },
      {
        version: 17,
        description: "Should not run",
        sql: ["ALTER TABLE kanji ADD COLUMN extra TEXT"],
      },
    ];

    const pending = migrations.filter((m) => m.version > 14 && m.version <= 16);
    expect(pending).toHaveLength(2);

    for (const migration of pending) {
      rawDb.exec("BEGIN TRANSACTION");
      for (const sql of migration.sql) {
        rawDb.exec(sql);
      }
      rawDb
        .prepare("INSERT OR REPLACE INTO dict_meta (key, value) VALUES ('version', ?)")
        .run(String(migration.version));
      rawDb.exec("COMMIT");
    }

    // Verify schema changes
    const cols = rawDb.pragma("table_info(kanji)") as { name: string }[];
    const colNames = cols.map((c) => c.name);
    expect(colNames).toContain("heisig_lesson");
    expect(colNames).toContain("frequency");
    expect(colNames).not.toContain("extra");

    // Verify version updated to 16 (not 17)
    const row = rawDb.prepare("SELECT value FROM dict_meta WHERE key = 'version'").get() as {
      value: string;
    };
    expect(row.value).toBe("16");
  });

  it("rolls back on SQL error and stops at failure point", () => {
    const rawDb = new Database(":memory:");
    rawDb.exec("CREATE TABLE dict_meta (key TEXT PRIMARY KEY, value TEXT)");
    rawDb.exec("INSERT INTO dict_meta (key, value) VALUES ('version', '14')");
    rawDb.exec("CREATE TABLE kanji (literal TEXT PRIMARY KEY, stroke_count INTEGER)");

    // v15 succeeds, v16 fails (duplicate column)
    rawDb.exec("BEGIN");
    rawDb.exec("ALTER TABLE kanji ADD COLUMN col_a TEXT");
    rawDb.exec("COMMIT");
    rawDb.prepare("INSERT OR REPLACE INTO dict_meta (key, value) VALUES ('version', '15')").run();

    // Now try to add col_a again — should fail
    expect(() => {
      rawDb.exec("ALTER TABLE kanji ADD COLUMN col_a TEXT");
    }).toThrow(/duplicate/);

    // Version should remain at 15
    const row = rawDb.prepare("SELECT value FROM dict_meta WHERE key = 'version'").get() as {
      value: string;
    };
    expect(row.value).toBe("15");
  });
});

// ─── determineUpdateAction tests ───

describe("determineUpdateAction", () => {
  it("returns 'none' when local version equals DICT_VERSION", () => {
    const action = determineUpdateAction(DICT_VERSION);
    expect(action.type).toBe("none");
  });

  it("returns 'none' when local version exceeds DICT_VERSION", () => {
    const action = determineUpdateAction(DICT_VERSION + 5);
    expect(action.type).toBe("none");
  });

  it("returns 'full-download' when local version is null", () => {
    const action = determineUpdateAction(null);
    expect(action.type).toBe("full-download");
  });

  it("does not ask for a download when local version < DICT_BASE_VERSION", () => {
    for (const version of [DICT_BASE_VERSION - 1, 1])
      expect(determineUpdateAction(version).type).toBe("client-migration");
  });

  // When DICT_VERSION === DICT_BASE_VERSION (currently both 14), there's
  // no gap for client-migration. When they diverge, this test exercises it:
  it("would return 'client-migration' for version between base and target", () => {
    // Simulate: DICT_BASE_VERSION=14, DICT_VERSION=16, localVersion=14
    // Since we can't change the constants, we verify the logic directly:
    // localVersion >= DICT_BASE_VERSION && localVersion < DICT_VERSION → client-migration
    // Currently DICT_VERSION === DICT_BASE_VERSION === 14, so localVersion=14 → "none"
    if (DICT_VERSION > DICT_BASE_VERSION) {
      const action = determineUpdateAction(DICT_BASE_VERSION);
      expect(action.type).toBe("client-migration");
      if (action.type === "client-migration") {
        expect(action.fromVersion).toBe(DICT_BASE_VERSION);
        expect(action.toVersion).toBe(DICT_VERSION);
      }
    } else {
      // Both equal — localVersion === DICT_VERSION → "none"
      const action = determineUpdateAction(DICT_BASE_VERSION);
      expect(action.type).toBe("none");
    }
  });
});

/**
 * The index migration 020 dropped. Asserted against the REAL
 * `kanji_characters` definition — read out of the shipped dictionary, so this
 * cannot drift from the table it has to serve — with the migration's own SQL
 * applied to it.
 */
describe("the restored index on heisig_lesson", () => {
  const LESSON_QUERY = `SELECT literal, heisig_index, heisig_keyword, heisig_lesson
       FROM kanji_characters
      WHERE heisig_lesson = ? AND heisig_index IS NOT NULL
      ORDER BY heisig_index`;

  function replicaOfShippedTable(): Database.Database {
    const shipped = new Database(DICT_DB_PATH, { readonly: true });
    const ddl = shipped
      .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'kanji_characters'")
      .get() as { sql: string };
    const indexes = shipped
      .prepare(
        "SELECT sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 'kanji_characters' AND sql IS NOT NULL",
      )
      .all() as { sql: string }[];
    shipped.close();
    const db = new Database(":memory:");
    db.exec(ddl.sql);
    for (const index of indexes) db.exec(index.sql);
    return db;
  }

  it.skipIf(!hasDictDb)("the shipped dictionary walks the frames instead of seeking", () => {
    const db = replicaOfShippedTable();
    const plan = db.prepare(`EXPLAIN QUERY PLAN ${LESSON_QUERY}`).all(40) as { detail: string }[];
    db.close();
    // The symptom: 3,000 index entries and 3,000 full row reads to find 40.
    expect(plan.map((r) => r.detail).join(" ")).not.toContain("heisig_lesson=?");
  });

  it.skipIf(!hasDictDb)("and seeks once the client migration has run", () => {
    const db = replicaOfShippedTable();
    const migration = CLIENT_DICT_MIGRATIONS.find((m) => m.version === 25);
    expect(migration).toBeDefined();
    for (const sql of migration!.sql) db.exec(sql);
    const plan = db.prepare(`EXPLAIN QUERY PLAN ${LESSON_QUERY}`).all(40) as { detail: string }[];
    db.close();
    expect(plan.map((r) => r.detail).join(" ")).toContain("heisig_lesson=?");
  });
});

/**
 * Why web re-applies these instead of persisting them.
 *
 * On web the dict lives in IndexedDB as bytes and is deserialized into the
 * wasm heap on every boot. Persisting a migration means serializing the whole
 * file back out, and `sqlite3_serialize` mallocs a second full copy beside the
 * resident one — which trapped a 120 MB dict with "memory access out of
 * bounds". So `db/provider.tsx` leaves the stored version at the base and lets
 * the migrations run again next boot, against the untouched image.
 */
describe("re-applying the migrations the way web now does", () => {
  function baseImage(): { raw: Database.Database; db: SQLiteDatabase } {
    const raw = new Database(":memory:");
    raw.exec("CREATE TABLE dict_meta (key TEXT PRIMARY KEY, value TEXT)");
    raw.exec(`INSERT INTO dict_meta (key, value) VALUES ('version', '${DICT_BASE_VERSION}')`);
    raw.exec(
      "CREATE TABLE kanji_characters (literal TEXT PRIMARY KEY, heisig_lesson INTEGER, heisig_index INTEGER, stroke_count INTEGER, jlpt_level INTEGER)",
    );
    raw.exec("CREATE TABLE entries (id INTEGER PRIMARY KEY, jlpt_level INTEGER)");
    return { raw, db: wrapBetterSqlite(raw) };
  }

  it("reaches the target version on a fresh base image, every time", async () => {
    // Each boot starts from the same untouched bytes, so the ADD COLUMN always
    // lands on a table that does not have the column yet.
    for (let boot = 1; boot <= 3; boot++) {
      const { raw, db } = baseImage();
      const reached = await runClientDictMigrations(db, DICT_BASE_VERSION, DICT_VERSION);
      expect(reached).toBe(DICT_VERSION);
      const cols = raw.prepare("PRAGMA table_info(kanji_characters)").all() as { name: string }[];
      expect(cols.map((c) => c.name)).toContain("glyph_origin");
      raw.close();
    }
  });

  it("does not take an older file past the base, as that has what no migration brings", async () => {
    vi.resetModules();
    vi.doMock("./dict-version", () => ({ DICT_BASE_VERSION: 35, DICT_VERSION: 36 }));
    const later = await import("./dict-client-migrations");
    vi.doUnmock("./dict-version");
    const sql = ["ALTER TABLE entries ADD COLUMN later TEXT"];
    later.CLIENT_DICT_MIGRATIONS.push({ version: 36, description: "", sql, inMemorySafe: true });
    const columns = (raw: Database.Database) =>
      raw.prepare("SELECT name FROM pragma_table_info('entries')").pluck().all();

    const older = baseImage();
    expect(await later.runClientDictMigrations(older.db, 23, 36)).toBe(27);
    expect(columns(older.raw)).not.toContain("later");
    const base = baseImage();
    base.raw.exec("UPDATE dict_meta SET value = '35'");
    expect(await later.runClientDictMigrations(base.db, 35, 36)).toBe(36);
    expect(columns(base.raw)).toContain("later");
    older.raw.close();
    base.raw.close();
  });

  it("goes by the version in the file, not by the one the app has stored", async () => {
    // A launch cut off before the app stored the new version, or a full dictionary
    // that arrived after the mini one was migrated.
    const { raw, db } = baseImage();
    expect(await runClientDictMigrations(db, DICT_BASE_VERSION, 24)).toBe(24);
    expect(await runClientDictMigrations(db, DICT_BASE_VERSION, DICT_VERSION)).toBe(DICT_VERSION);
    expect(await runClientDictMigrations(db, DICT_BASE_VERSION, DICT_VERSION)).toBe(DICT_VERSION);
    raw.close();

    const full = baseImage();
    expect(await runClientDictMigrations(full.db, DICT_VERSION, DICT_VERSION)).toBe(DICT_VERSION);
    const index = "SELECT 1 FROM sqlite_master WHERE name = 'idx_kc_heisig_lesson'";
    expect(full.raw.prepare(index).get()).toBeDefined();
    full.raw.close();
  });
});

// ─── In-memory (web) dict safety ───
//
// Web has no dict file. The published bytes are deserialized into the wasm
// heap with a buffer sized exactly to the image, and a write that has to grow
// past that buffer trapped the whole wasm instance of the SQLite the site had
// until 2027 — which every database in the app shares, so the user DB and the
// audio/strokes/extended dicts died with it.
// That is the "Database Error" screen jiten.tokyo showed from 2026-10-04, when
// v25's CREATE INDEX landed, until this guard.
describe("in-memory dict migrations (web)", () => {
  function baseImage(): { raw: Database.Database; db: SQLiteDatabase } {
    const raw = new Database(":memory:");
    raw.exec("CREATE TABLE dict_meta (key TEXT PRIMARY KEY, value TEXT)");
    raw.exec(`INSERT INTO dict_meta (key, value) VALUES ('version', '${DICT_BASE_VERSION}')`);
    raw.exec(
      "CREATE TABLE kanji_characters (literal TEXT PRIMARY KEY, heisig_lesson INTEGER, heisig_index INTEGER, stroke_count INTEGER, jlpt_level INTEGER)",
    );
    raw.exec("CREATE TABLE entries (id INTEGER PRIMARY KEY, jlpt_level INTEGER)");
    return { raw, db: wrapBetterSqlite(raw) };
  }

  const storedVersion = (raw: Database.Database) =>
    (raw.prepare("SELECT value FROM dict_meta WHERE key = 'version'").get() as { value: string })
      .value;

  it("stops at the first migration that cannot run in memory", async () => {
    const firstUnsafe = [...CLIENT_DICT_MIGRATIONS]
      .sort((a, b) => a.version - b.version)
      .find((m) => !m.inMemorySafe);
    expect(firstUnsafe, "expected at least one migration marked unsafe").toBeDefined();

    const { raw, db } = baseImage();
    const reached = await runClientDictMigrations(db, DICT_BASE_VERSION, DICT_VERSION, {
      inMemory: true,
    });
    expect(reached).toBe(firstUnsafe!.version - 1);

    // The safe migration before it still ran.
    const cols = (
      raw.prepare("PRAGMA table_info(kanji_characters)").all() as { name: string }[]
    ).map((c) => c.name);
    expect(cols).toContain("glyph_origin");

    // ...and the unsafe one did not: no index was built.
    const indexes = raw
      .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = ?")
      .all("kanji_characters") as { name: string }[];
    expect(indexes.map((i) => i.name)).not.toContain("idx_kc_heisig_lesson");
    raw.close();
  });

  it("writes no dict_meta version in memory, where nothing is persisted", async () => {
    const { raw, db } = baseImage();
    await runClientDictMigrations(db, DICT_BASE_VERSION, DICT_VERSION, { inMemory: true });
    expect(storedVersion(raw)).toBe(String(DICT_BASE_VERSION));
    raw.close();
  });

  it("still applies everything, and records the version, off web", async () => {
    const { raw, db } = baseImage();
    const reached = await runClientDictMigrations(db, DICT_BASE_VERSION, DICT_VERSION);
    expect(reached).toBe(DICT_VERSION);
    expect(storedVersion(raw)).toBe(String(DICT_VERSION));
    const indexes = raw
      .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = ?")
      .all("kanji_characters") as { name: string }[];
    expect(indexes.map((i) => i.name)).toContain("idx_kc_heisig_lesson");
    raw.close();
  });

  // The tripwire. `inMemorySafe: true` is a claim that the statement fits in
  // the pages the image already has, which only schema edits do. Writing rows
  // or building an index grows the file; measured on the published v23 dict,
  // CREATE INDEX trapped with "memory access out of bounds" and a 2 MB insert
  // with "remainder by zero", in the SQLite of 2026. Marking one of those safe could take web
  // down on the next boot, so the shape of the SQL is checked here rather than
  // left to the next author's memory.
  it("rejects growth statements in any migration claiming to be in-memory safe", () => {
    const growsTheImage = /\b(CREATE\s+(UNIQUE\s+)?INDEX|INSERT|UPDATE|DELETE|REINDEX|VACUUM)\b/i;
    for (const migration of CLIENT_DICT_MIGRATIONS.filter((m) => m.inMemorySafe)) {
      for (const sql of migration.sql) {
        expect(
          growsTheImage.test(sql),
          `v${migration.version} is marked inMemorySafe but this statement grows the image: ${sql}`,
        ).toBe(false);
      }
    }
  });
});
