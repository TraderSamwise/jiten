import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import { createMigratedDb, createTestDb, withStatements } from "@/test/test-db";
import { DatabaseElsewhereError } from "@/db/web-lock";
import {
  importBackup,
  BACKUP_TABLES,
  TABLE_COLUMNS,
  IMPORT_ORDER,
  PRIMARY_KEYS,
} from "./data-backup";
import { attemptBackup } from "@/test/backup";

describe("data backup", () => {
  it("saves reviews whose card is not here, and restores them once it is", async () => {
    const [db, other] = [createTestDb(), createTestDb()];
    const addCard = (id: string) =>
      other.runAsync(
        `INSERT INTO srs_cards (id, entry_id, due, stability, difficulty, elapsed_days,
          scheduled_days, reps, lapses, state, created_at, updated_at)
         VALUES (?, 1, '', 0, 0, 0, 0, 0, 0, 0, '', '')`,
        [id],
      );
    const refused: string[] = [];
    const watched = {
      ...other,
      runAsync: (sql: string, params?: any[]) =>
        other.runAsync(sql, params).catch((err) => {
          // `writeForSure` always ends with one, mostly with nothing to undo.
          if (sql !== "ROLLBACK") refused.push(sql);
          throw err;
        }),
    };
    const restored = async (json: string) => {
      await importBackup(watched, json);
      const logs = await other.getAllAsync<{ id: string }>("SELECT id FROM review_logs");
      return logs.map((log) => log.id).sort();
    };
    await db.runAsync("PRAGMA foreign_keys = OFF");
    for (const id of ["here", "later"])
      await db.runAsync("INSERT INTO review_logs VALUES (?, ?, 3, 0, '', 0, 0, 0, 0, '')", [
        id,
        id,
      ]);
    const { tables } = await attemptBackup(db);
    const json = JSON.stringify({ version: 1, tables });
    await addCard("here");
    expect(await restored(json)).toEqual(["here"]);
    await addCard("later");
    expect(await restored(json)).toEqual(["here", "later"]);
    expect(refused).toEqual([]);
    db.close();
    other.close();
  });

  it("round-trips local-only history tables through backup and import", async () => {
    const sourceDb = createTestDb();
    const targetDb = createTestDb();
    const now = "2026-04-05T00:00:00.000Z";

    try {
      await sourceDb.runAsync(
        `INSERT INTO lists (id, name, is_default, study_position, created_at, updated_at)
         VALUES ('list-1', 'List', 0, 0, ?, ?)`,
        [now, now],
      );
      await sourceDb.runAsync(
        `INSERT INTO srs_cards
          (id, entry_id, list_id, due, stability, difficulty, elapsed_days, scheduled_days, reps, lapses, state, created_at, updated_at)
         VALUES ('card-1', 1001, 'list-1', ?, 0, 0, 0, 0, 0, 0, 0, ?, ?)`,
        [now, now, now],
      );
      await sourceDb.runAsync(
        `INSERT INTO review_logs
          (id, card_id, rating, state, due, stability, difficulty, elapsed_days, scheduled_days, reviewed_at)
         VALUES ('log-1', 'card-1', 3, 0, ?, 0, 0, 0, 0, ?)`,
        [now, now],
      );
      await sourceDb.runAsync(
        `INSERT INTO practice_events
          (id, entry_id, kanji_literal, list_id, practice_mode, correct, response_ms, typed_answer, reviewed_at, session_id, assisted)
         VALUES ('pe-1', 1001, NULL, 'list-1', 'flashcard', 1, 1500, 'かな', ?, 'session-1', 0)`,
        [now],
      );
      await sourceDb.runAsync(
        `INSERT INTO confusion_pairs
          (id, entry_id_a, kanji_literal_a, entry_id_b, kanji_literal_b, confusion_type, confusion_count, last_confused_at, created_at)
         VALUES ('cp-1', 1001, NULL, 1002, NULL, 'meaning', 2, ?, ?)`,
        [now, now],
      );
      await sourceDb.runAsync(
        `INSERT INTO confusion_events
          (id, entry_id_a, kanji_literal_a, entry_id_b, kanji_literal_b, confusion_type, list_id, practice_mode, confused_at)
         VALUES ('ce-1', 1001, NULL, 1002, NULL, 'meaning', 'list-1', 'flashcard', ?)`,
        [now],
      );

      const backup = await attemptBackup(sourceDb);
      const json = JSON.stringify({ version: 1, tables: backup.tables });
      const result = await importBackup(targetDb, json);

      expect(result.failed).toEqual([]);

      const reviewLog = await targetDb.getFirstAsync<{ id: string }>(
        "SELECT id FROM review_logs WHERE id = ?",
        ["log-1"],
      );
      const practiceEvent = await targetDb.getFirstAsync<{ typed_answer: string }>(
        "SELECT typed_answer FROM practice_events WHERE id = ?",
        ["pe-1"],
      );
      const confusionPair = await targetDb.getFirstAsync<{ confusion_count: number }>(
        "SELECT confusion_count FROM confusion_pairs WHERE id = ?",
        ["cp-1"],
      );
      const confusionEvent = await targetDb.getFirstAsync<{ confusion_type: string }>(
        "SELECT confusion_type FROM confusion_events WHERE id = ?",
        ["ce-1"],
      );

      expect(reviewLog?.id).toBe("log-1");
      expect(practiceEvent?.typed_answer).toBe("かな");
      expect(confusionPair?.confusion_count).toBe(2);
      expect(confusionEvent?.confusion_type).toBe("meaning");
    } finally {
      sourceDb.close();
      targetDb.close();
    }
  });

  it("continues importing later tables after a per-table failure and reports progress", async () => {
    const sourceDb = createTestDb();
    const targetDb = createTestDb();
    const now = "2026-04-05T00:00:00.000Z";
    const progress: Array<{ percent: number; label: string }> = [];

    try {
      await sourceDb.runAsync(
        `INSERT INTO lists (id, name, is_default, study_position, created_at, updated_at)
         VALUES ('list-1', 'List', 0, 0, ?, ?)`,
        [now, now],
      );
      await sourceDb.runAsync(
        `INSERT INTO confusion_pairs
          (id, entry_id_a, kanji_literal_a, entry_id_b, kanji_literal_b, confusion_type, confusion_count, last_confused_at, created_at)
         VALUES ('cp-1', 1001, NULL, 1002, NULL, 'meaning', 2, ?, ?)`,
        [now, now],
      );

      const backup = await attemptBackup(sourceDb);
      const json = JSON.stringify({ version: 1, tables: backup.tables });

      const failingDb = withStatements(targetDb, (own) => ({
        runAsync: async (sql, params) => {
          // Matches whatever statement shape the restore uses; it is an upsert
          // now, because `INSERT OR REPLACE` deletes the row and cascades.
          if (/INTO lists\b/.test(sql)) {
            throw new Error("lists import failed");
          }
          return own.runAsync(sql, params);
        },
      }));

      const result = await importBackup(failingDb, json, (percent, label) => {
        progress.push({ percent, label });
      });

      expect(result.failed).toEqual([{ table: "lists", error: "Error: lists import failed" }]);
      expect(result.succeeded).toContain("confusion_pairs");
      expect(result.totalRows).toBe(1);
      expect(progress.at(0)).toEqual({ percent: 0, label: "Reading the file..." });
      expect(progress.at(1)).toEqual({ percent: 0, label: "Importing lists..." });
      expect(progress.at(-1)).toEqual({ percent: 100, label: "Done" });

      const importedPair = await targetDb.getFirstAsync<{ id: string }>(
        "SELECT id FROM confusion_pairs WHERE id = ?",
        ["cp-1"],
      );
      expect(importedPair?.id).toBe("cp-1");
    } finally {
      sourceDb.close();
      targetDb.close();
    }
  });
});

/**
 * A schema change must not cost the user their data in either direction.
 *
 * Review proved both halves broke: a backup from a build with
 * `new_per_session` restored onto one without it failed per TABLE, so every
 * list and every flashcard was skipped; and `attemptBackup`'s SELECT names the
 * new columns while the recovery screen only runs when the database failed to
 * migrate — precisely when they may not exist.
 */
describe("backup across a schema change", () => {
  /** The `lists` table as it was before `new_per_session` existed. */
  function olderDb(): Database.Database {
    const db = new Database(":memory:");
    db.exec("CREATE TABLE sync_meta (key TEXT PRIMARY KEY, value TEXT)");
    db.exec(`CREATE TABLE lists (
      id TEXT PRIMARY KEY, name TEXT, description TEXT,
      flashcard_mode TEXT DEFAULT 'add_order', front_faces TEXT, back_faces TEXT,
      study_position INTEGER DEFAULT 0, configured INTEGER DEFAULT 0,
      auto_play_audio INTEGER DEFAULT 0, confusion_detection INTEGER DEFAULT 1,
      voice_mode INTEGER DEFAULT 0, typing_mode INTEGER DEFAULT 0,
      disable_flip_animation INTEGER DEFAULT 0, disable_swipe_animation INTEGER DEFAULT 0,
      is_default INTEGER DEFAULT 0, learning_steps TEXT, relearning_steps TEXT,
      mnemonic_cloze INTEGER DEFAULT 0, created_at TEXT, updated_at TEXT)`);
    return db;
  }

  it("restores onto an older build instead of losing every list", async () => {
    const db = olderDb();
    const backup = JSON.stringify({
      version: 1,
      tables: {
        lists: [
          { id: "l1", name: "Core 8k", new_per_session: 25, created_at: "x", updated_at: "y" },
        ],
      },
    });
    const result = await importBackup(createTestDb(db), backup);
    expect(result.failed).toEqual([]);
    expect(result.succeeded).toContain("lists");
    expect(db.prepare("SELECT name FROM lists WHERE id = 'l1'").get()).toEqual({ name: "Core 8k" });
  });

  it("takes the column default for a column an older backup never had", async () => {
    const db = new Database(":memory:");
    db.exec("CREATE TABLE sync_meta (key TEXT PRIMARY KEY, value TEXT)");
    db.exec(`CREATE TABLE lists (id TEXT PRIMARY KEY, name TEXT,
      new_per_session INTEGER DEFAULT 10, created_at TEXT, updated_at TEXT)`);
    // No `new_per_session` key at all, the way a pre-feature backup looks.
    const backup = JSON.stringify({
      version: 1,
      tables: { lists: [{ id: "l1", name: "Core 8k", created_at: "x", updated_at: "y" }] },
    });
    await importBackup(createTestDb(db), backup);
    expect(db.prepare("SELECT new_per_session FROM lists WHERE id = 'l1'").get()).toEqual({
      new_per_session: 10,
    });
  });

  const HISTORY = [
    `INSERT INTO practice_events (id, entry_id, practice_mode, correct, reviewed_at, day_shift)
     VALUES ('e', 1, 'flashcard', 1, '2026-07-14T10:00:00.000Z', 360)`,
    `INSERT INTO confusion_events (id, entry_id_a, entry_id_b, confusion_type, confused_at, day_shift)
     VALUES ('e', 1, 2, 'reading', '2026-07-14T10:00:00.000Z', 360)`,
  ];
  const withHistory = () => {
    const db = createMigratedDb();
    for (const sql of HISTORY) db.exec(sql);
    return db;
  };
  const clocks = (db: Database.Database) =>
    ["practice_events", "confusion_events"].map((table) =>
      db.prepare(`SELECT day_shift FROM ${table}`).pluck().all(),
    );
  const dropClocks = (db: Database.Database) => {
    db.exec("DROP INDEX idx_practice_events_clock");
    for (const table of ["practice_events", "confusion_events"])
      db.exec(`ALTER TABLE ${table} DROP COLUMN day_shift`);
    return db;
  };
  const fileOf = async (db: Database.Database) =>
    JSON.stringify({ version: 1, tables: (await attemptBackup(createTestDb(db))).tables });

  it("brings the clock of each answer along", async () => {
    const db = createMigratedDb();
    const result = await importBackup(createTestDb(db), await fileOf(withHistory()));
    expect(result).toMatchObject({ failed: [], refusedRows: 0 });
    expect(clocks(db)).toEqual([[360], [360]]);
  });

  it("loses nothing but the clocks of answers in an older build, or from its file", async () => {
    const older = dropClocks(createMigratedDb());
    const into = await importBackup(createTestDb(older), await fileOf(withHistory()));
    expect(into).toMatchObject({ failed: [], refusedRows: 0 });
    const file = await fileOf(older);
    expect(file).not.toContain("day_shift");

    const fresh = createMigratedDb();
    const from = await importBackup(createTestDb(fresh), file);
    expect(from).toMatchObject({ failed: [], refusedRows: 0 });
    expect(clocks(fresh)).toEqual([[null], [null]]);
    // Where the answers still are, they keep theirs.
    const here = withHistory();
    await importBackup(createTestDb(here), file);
    expect(clocks(here)).toEqual([[360], [360]]);
  });

  it("rescues the rows a failed migration leaves readable", async () => {
    const db = olderDb();
    db.prepare("INSERT INTO lists (id, name) VALUES ('l1', 'Core 8k')").run();
    // BACKUP_TABLES names `new_per_session`, which this database lacks.
    const result = await attemptBackup(createTestDb(db));
    expect(result.failed).not.toContain("lists");
    expect(result.tables.lists).toHaveLength(1);
    expect((result.tables.lists[0] as { name: string }).name).toBe("Core 8k");
  });

  it("does not read the texts of all books at once to do it", async () => {
    const db = new Database(":memory:");
    db.exec("CREATE TABLE books (id TEXT PRIMARY KEY, title TEXT, raw_content TEXT)");
    db.prepare("INSERT INTO books VALUES ('b', 'Botchan', '親譲り')").run();
    const wrapped = createTestDb(db);
    const queries: string[] = [];
    const { tables, failed } = await attemptBackup({
      ...wrapped,
      getAllAsync: async (sql: string, args?: unknown[]) => {
        queries.push(sql);
        return wrapped.getAllAsync(sql, args as never);
      },
    } as never);
    expect(failed).not.toContain("books");
    expect(tables.books).toEqual([{ id: "b", title: "Botchan", raw_content: "親譲り" }]);
    const ofTexts = queries.filter((sql) => /raw_content/.test(sql));
    expect(ofTexts).toEqual([expect.stringContaining("WHERE id = ?")]);
  });
});

/**
 * The export's SELECT and the restore's column list must agree.
 *
 * They had drifted: `books.read_complete` was exported and then dropped on
 * restore, and `user_kanji_notes.updated_at` was in neither, so a restored
 * mnemonic was invisible to the push, which selects `WHERE updated_at > ?`.
 */
describe("the backup's column lists", () => {
  const selected = (query: string) =>
    query
      .replace(/^SELECT\s+/i, "")
      .replace(/\s+FROM\s+.*$/i, "")
      .split(",")
      .map((col) => col.trim());

  it("restores every column it exports", () => {
    const drift: string[] = [];
    for (const table of BACKUP_TABLES) {
      const restored = new Set(TABLE_COLUMNS[table.name] ?? []);
      for (const col of selected(table.query)) {
        if (!restored.has(col)) drift.push(`${table.name}.${col}`);
      }
    }
    expect(drift).toEqual([]);
  });

  it("exports every column it would restore", () => {
    const drift: string[] = [];
    for (const table of BACKUP_TABLES) {
      const exported = new Set(selected(table.query));
      // Read one book at a time instead; "is restored, with where the book came from" covers it.
      if (table.name === "books") exported.add("raw_content");
      for (const col of TABLE_COLUMNS[table.name] ?? []) {
        if (!exported.has(col)) drift.push(`${table.name}.${col}`);
      }
    }
    expect(drift).toEqual([]);
  });

  it("has a decision for every column in the schema", async () => {
    // A new column fails this until it is added to the backup, or to this list
    // with the reason a restore can do without it.
    const leftOut: Record<string, string> = {
      "books.html_content": "never written",
      "app_flags.*": "what this install has seeded and repaired",
      "sync_meta.*": "how far this install has synced",
      "primitive_note_assoc.*": "an index rebuilt from user_kanji_notes",
      "built_in_lists.*": "written from lists for the cloud",
    };
    const db = createTestDb();
    const undecided: string[] = [];
    const tables = await db.getAllAsync<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
    );
    const used = new Set<string>();
    for (const { name } of tables) {
      const cols = await db.getAllAsync<{ name: string }>(`PRAGMA table_info(${name})`);
      for (const col of cols) {
        const excuse = [`${name}.${col.name}`, `${name}.*`].find((key) => leftOut[key]);
        if (excuse) used.add(excuse);
        else if (!TABLE_COLUMNS[name]?.includes(col.name)) undecided.push(`${name}.${col.name}`);
      }
      if (TABLE_COLUMNS[name] && !IMPORT_ORDER.includes(name)) undecided.push(`${name} order`);
    }
    expect(undecided).toEqual([]);
    expect([...used].sort()).toEqual(Object.keys(leftOut).sort());
  });
});

describe("restoring one table does not take its neighbours with it", () => {
  it("keeps a list's words when only `lists` is in the backup", async () => {
    // `INSERT OR REPLACE` is a DELETE then an INSERT, so restoring the parent
    // fired every cascade: the list came back with zero words and its cards
    // orphaned. A partial backup is the normal case — `attemptBackup` reports
    // per table and only the ones that succeeded are written.
    const db = createTestDb();
    const now = "2026-04-05T00:00:00.000Z";
    await db.runAsync("PRAGMA foreign_keys = ON");
    await db.runAsync(
      `INSERT INTO lists (id, name, is_default, study_position, created_at, updated_at)
       VALUES ('L', 'List', 0, 0, ?, ?)`,
      [now, now],
    );
    await db.runAsync(
      `INSERT INTO list_entries (id, list_id, entry_id, added_at, position, updated_at)
       VALUES ('e1', 'L', 1001, ?, 0, ?)`,
      [now, now],
    );
    await db.runAsync(
      `INSERT INTO srs_cards
        (id, entry_id, list_id, due, stability, difficulty, elapsed_days, scheduled_days,
         reps, lapses, state, created_at, updated_at)
       VALUES ('c1', 1001, 'L', ?, 0, 0, 0, 0, 0, 0, 0, ?, ?)`,
      [now, now, now],
    );

    const result = await importBackup(
      db,
      JSON.stringify({
        version: 1,
        tables: {
          lists: [{ id: "L", name: "List renamed", created_at: now, updated_at: "2026-04-06" }],
        },
      }),
    );

    expect(result.failed).toEqual([]);
    expect(await db.getFirstAsync<{ c: number }>("SELECT COUNT(*) as c FROM list_entries")).toEqual(
      { c: 1 },
    );
    expect(
      await db.getFirstAsync<{ list_id: string | null }>("SELECT list_id FROM srs_cards"),
    ).toEqual({ list_id: "L" });
    // and the row itself really was updated
    expect(await db.getFirstAsync<{ name: string }>("SELECT name FROM lists")).toEqual({
      name: "List renamed",
    });
  });

  it("skips a row with no primary key rather than writing a NULL-keyed one", async () => {
    // SQLite allows NULL in a TEXT PRIMARY KEY, and sync keys on it. Every
    // other column is filled, or the row would fail for its own reasons and
    // the guard would go untested.
    const db = createTestDb();
    const now = "2026-04-05T00:00:00.000Z";
    const result = await importBackup(
      db,
      JSON.stringify({
        version: 1,
        tables: {
          furigana_pins: [
            {
              book_id: "b",
              surface: "\u6c34",
              reading: "\u307f\u305a",
              created_at: now,
              updated_at: now,
              deleted_at: null,
            },
          ],
        },
      }),
    );
    expect(result.failed).toEqual([]);
    expect(
      await db.getFirstAsync<{ c: number }>("SELECT COUNT(*) as c FROM furigana_pins"),
    ).toEqual({ c: 0 });
  });

  it("reports a locked or corrupt table as failed, not as a clean rescue", async () => {
    // The column fallback must not swallow a real error: re-selecting fewer
    // columns would hand `DbRecoveryScreen` whatever came back and call it a
    // success.
    const db = createTestDb();
    let thrown = 0;
    const busy = {
      ...db,
      getAllAsync: async (sql: string, params?: unknown[]) => {
        // Transient, the way a lock is: a retry would succeed. The fallback
        // must not retry, or it reports the table rescued.
        if (/FROM books/.test(sql) && thrown++ === 0) {
          throw new Error("SQLITE_BUSY: database is locked");
        }
        return db.getAllAsync(sql, params as never);
      },
    } as unknown as Parameters<typeof attemptBackup>[0];
    const result = await attemptBackup(busy);
    expect(result.failed).toContain("books");
    expect(result.succeeded).not.toContain("books");
  });
});

describe("a restore whose account leaves before it is done", () => {
  it("fails, and leaves the database as it was", async () => {
    const db = createTestDb();
    const at = "2026-04-05T00:00:00.000Z";
    await db.runAsync("INSERT INTO sync_meta (key, value) VALUES ('last_pushed_at', ?)", [at]);
    const rows = ["a", "b", "c"].map((id) => ({
      ...{ id, name: id, is_default: 0, study_position: 0 },
      ...{ created_at: at, updated_at: at },
    }));
    const leaving = withStatements(db, (own) => ({
      runAsync: async (sql, params) => {
        if (params?.includes("b")) throw new Error("Null connection");
        return own.runAsync(sql, params);
      },
    }));

    await expect(
      importBackup(leaving, JSON.stringify({ version: 1, tables: { lists: rows } })),
    ).rejects.toThrow("Null connection");
    expect(await db.getAllAsync("SELECT id FROM lists")).toEqual([]);
    expect(await db.getAllAsync("SELECT value FROM sync_meta")).toEqual([{ value: at }]);
    db.close();
  });
});

describe("a row that will not go in does not take the table with it", () => {
  // The id to keep is the one the cloud knows: this device's once it has synced.
  it.each([
    ["a device that has synced", true, "local"],
    ["a device that never has", false, "incoming"],
  ])("survives a collision on another unique index, on %s", async (_, synced, id) => {
    // `confusion_pairs` carries a unique index on its five content columns, so
    // a pair that already exists locally under a different id raises an error
    // the primary key's ON CONFLICT cannot absorb. That used to abort the table
    // and drop every row after it.
    const db = createTestDb();
    const now = "2026-04-05T00:00:00.000Z";
    await db.runAsync(
      `INSERT INTO confusion_pairs (id, entry_id_a, kanji_literal_a, entry_id_b,
         kanji_literal_b, confusion_type, confusion_count, last_confused_at, created_at, updated_at)
       VALUES ('local', 1, '漢', 2, '字', 'meaning', 1, ?, ?, ?)`,
      [now, now, now],
    );
    if (synced) {
      await db.runAsync("INSERT INTO sync_meta (key, value) VALUES ('last_pulled_at', ?)", [now]);
    }

    const result = await importBackup(
      db,
      JSON.stringify({
        version: 1,
        tables: {
          confusion_pairs: [
            {
              id: "incoming",
              entry_id_a: 1,
              kanji_literal_a: "漢",
              entry_id_b: 2,
              kanji_literal_b: "字",
              confusion_type: "meaning",
              confusion_count: 9,
              last_confused_at: now,
              created_at: now,
              updated_at: "2026-04-06T00:00:00.000Z",
            },
            {
              id: "unrelated",
              entry_id_a: 7,
              kanji_literal_a: null,
              entry_id_b: 8,
              kanji_literal_b: null,
              confusion_type: "meaning",
              confusion_count: 1,
              last_confused_at: now,
              created_at: now,
            },
          ],
        },
      }),
    );

    expect(result.failed).toEqual([]);
    // One pair, with the backup's newer count, and the row behind it landed.
    expect(
      await db.getAllAsync("SELECT id, confusion_count AS n FROM confusion_pairs ORDER BY id"),
    ).toEqual([
      { id, n: 9 },
      { id: "unrelated", n: 1 },
    ]);
  });

  it("keeps the newer of two colliding pairs, under the backup's id", async () => {
    const db = createTestDb();
    const pair = {
      entry_id_a: 1,
      kanji_literal_a: "漢",
      entry_id_b: 2,
      kanji_literal_b: "字",
      confusion_type: "meaning",
      last_confused_at: "2026-04-05",
      created_at: "2026-04-05",
    };
    const restorePair = (row: object) =>
      importBackup(
        db,
        JSON.stringify({ version: 1, tables: { confusion_pairs: [{ ...pair, ...row }] } }),
      );
    await restorePair({ id: "local", confusion_count: 40, updated_at: "2026-04-07" });
    const older = { id: "incoming", confusion_count: 1, updated_at: "2026-04-06" };
    const result = await restorePair({ ...older, deleted_at: "2026-04-06" });

    expect(result).toMatchObject({ failed: [], keptRows: 1 });
    expect(
      await db.getAllAsync("SELECT id, confusion_count AS n, deleted_at FROM confusion_pairs"),
    ).toEqual([{ id: "incoming", n: 40, deleted_at: null }]);
  });

  it("writes the rows it can when one row is unwritable", async () => {
    const db = createTestDb();
    const now = "2026-04-05T00:00:00.000Z";
    const result = await importBackup(
      db,
      JSON.stringify({
        version: 1,
        tables: {
          lists: [
            // No `name`, which is NOT NULL: this row cannot go in.
            { id: "bad", created_at: now, updated_at: now },
            { id: "good", name: "Core 8k", created_at: now, updated_at: now },
          ],
        },
      }),
    );
    expect(result.failed).toEqual([]);
    expect(await db.getAllAsync<{ id: string }>("SELECT id FROM lists")).toEqual([{ id: "good" }]);
  });

  it("fails when another window takes the databases half way", async () => {
    const db = createTestDb();
    let left = 1;
    const cutOff = withStatements(db, (own) => ({
      runAsync: async (sql, params) => {
        if (left-- <= 0) throw new DatabaseElsewhereError();
        return own.runAsync(sql, params);
      },
    }));
    const lists = ["a", "b", "c"].map((id) => ({
      id,
      name: id,
      created_at: "2026-04-05T00:00:00.000Z",
      updated_at: "2026-04-05T00:00:00.000Z",
    }));
    const backup = JSON.stringify({ version: 1, tables: { lists } });
    await expect(importBackup(cutOff, backup)).rejects.toThrow("open in another window");
  });

  it.each([
    ["before the next sync is told to compare everything", "sync_meta"],
    ["before every entry has a position", "SET position"],
  ])("fails when the databases go %s", async (_, statement) => {
    const db = createTestDb();
    const cutOff = withStatements(db, (own) => ({
      runAsync: async (sql, params) => {
        if (sql.includes(statement)) throw new DatabaseElsewhereError();
        return own.runAsync(sql, params);
      },
    }));
    const backup = JSON.stringify({ version: 1, tables: { lists: [] } });
    await expect(importBackup(cutOff, backup)).rejects.toThrow("open in another window");
  });

  it("builds valid SQL for a row that carries only its primary key", async () => {
    // `ON CONFLICT(id) DO UPDATE SET` with nothing to set is a syntax error,
    // and cost the whole table. The row still cannot go in — `lists.name` is
    // NOT NULL — but it must fail on the constraint, not on the statement.
    const db = createTestDb();
    const result = await importBackup(
      db,
      JSON.stringify({ version: 1, tables: { lists: [{ id: "L" }] } }),
    );
    expect(result.failed).toHaveLength(1);
    expect(result.failed[0].error).toMatch(/NOT NULL/i);
    expect(result.failed[0].error).not.toMatch(/incomplete input|syntax/i);
  });
});

describe("the restore's primary keys", () => {
  it("names the real primary key of every table it restores", async () => {
    // A wrong name makes `ON CONFLICT(pk)` throw and costs the whole table, and
    // the map is easy to leave stale — it carried two tables that are not even
    // restored.
    const db = createTestDb();
    const wrong: string[] = [];
    for (const table of IMPORT_ORDER) {
      const info = await db.getAllAsync<{ name: string; pk: number }>(
        `PRAGMA table_info(${table})`,
      );
      const actual = info.filter((c) => c.pk > 0).map((c) => c.name);
      const used = PRIMARY_KEYS[table] ?? "id";
      if (actual.length !== 1 || actual[0] !== used) {
        wrong.push(`${table}: restore uses ${used}, schema says ${actual.join("+") || "none"}`);
      }
    }
    expect(wrong).toEqual([]);
  });
});

describe("a backup that predates a required column", () => {
  it("restores mnemonics from a pre-feature backup instead of losing all of them", async () => {
    // `user_kanji_notes.updated_at` is NOT NULL with no default and was in
    // neither the export nor the restore list, so every row of a backup taken
    // before it failed on the constraint. Pre-existing on master; the "survives
    // a schema change" work is what makes it this file's problem.
    const db = createTestDb();
    const result = await importBackup(
      db,
      JSON.stringify({
        version: 1,
        tables: { user_kanji_notes: [{ literal: "水", mnemonic: "water", keyword: "water" }] },
      }),
    );
    expect(result.failed).toEqual([]);
    const row = await db.getFirstAsync<{ mnemonic: string; updated_at: string }>(
      "SELECT mnemonic, updated_at FROM user_kanji_notes WHERE literal = '水'",
    );
    expect(row?.mnemonic).toBe("water");
    // Not now: a restored note must not outrank a live one it never earned. And
    // not the epoch: a first sync pushes `updated_at > epoch`, so it would never
    // reach the cloud.
    expect(row?.updated_at).toBe("1970-01-01T00:00:00.001Z");
  });
});
