/**
 * A write SQLite refuses must raise an error on a phone, as it does on web. The
 * native driver says nothing; test/native-user-db.ts fails in the same way.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createNativeTestDb, likeOpSqlite } from "@/test/native-user-db";
import { createMigratedDb, createTestDb } from "@/test/test-db";
import { describeFailedImport, importBackup } from "@/lib/data-backup";
import { importListToDb, type JitenExportFile } from "@/lib/list-transfer";
import { changeDataOwner, getDataOwner, setDataOwner } from "./data-owner";
import { wrapUserDb, type WrappedUserDb } from "./user-db";

const { notifyDbError, captureException } = vi.hoisted(() => ({
  notifyDbError: vi.fn(),
  captureException: vi.fn(),
}));
vi.mock("@/components/GlobalErrorHandler", () => ({ notifyDbError }));
vi.mock("@/lib/sentry", () => ({ captureException, captureMessage: vi.fn() }));

const T = "2026-01-01T00:00:00.000Z";
const LIST = `INSERT INTO lists (id, name, created_at, updated_at) VALUES ('l', 'mine', '${T}', '${T}')`;
const entry = (listId: string, id = "e") =>
  `INSERT INTO list_entries (id, list_id, entry_id, added_at) VALUES ('${id}', '${listId}', 1, '${T}')`;

let db: WrappedUserDb & { close: () => void };
beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.clearAllMocks();
});
afterEach(() => {
  db.close();
  vi.restoreAllMocks();
});

describe.each([
  ["web", createTestDb],
  ["native", createNativeTestDb],
])("on %s", (_, open) => {
  beforeEach(async () => {
    db = open();
    await db.runAsync(LIST);
  });

  it.each([
    ["a duplicate key", LIST],
    ["a missing value", "UPDATE lists SET name = NULL"],
    ["a missing parent", entry("none", "new")],
    [
      "a missing parent, whatever OR IGNORE says",
      entry("none", "new").replace("INSERT", "INSERT OR IGNORE"),
    ],
    [
      "an update to a missing parent by upsert",
      `${entry("l")} ON CONFLICT(id) DO UPDATE SET list_id = 'none'`,
    ],
  ])("raises an error for %s, and writes nothing", async (_, sql) => {
    await db.runAsync(entry("l"));
    await expect(db.runAsync(sql)).rejects.toThrow(/constraint/i);
    expect(await db.getAllAsync("SELECT name FROM lists")).toEqual([{ name: "mine" }]);
    expect(await db.getAllAsync("SELECT list_id FROM list_entries")).toEqual([{ list_id: "l" }]);
  });

  it("raises an error for a write that fails when it is committed", async () => {
    await db.runAsync(
      "CREATE TABLE late (list_id TEXT REFERENCES lists(id) DEFERRABLE INITIALLY DEFERRED)",
    );
    await expect(db.runAsync("INSERT INTO late VALUES ('none')")).rejects.toThrow(/constraint/i);
    expect(await db.getAllAsync("SELECT * FROM late")).toEqual([]);
  });

  it("goes on with a transaction after a refusal in it", async () => {
    await db.runAsync("BEGIN");
    await expect(db.runAsync(LIST)).rejects.toThrow();
    await db.runAsync(entry("l"));
    await db.runAsync("COMMIT");
    expect(await db.getAllAsync("SELECT id FROM list_entries")).toEqual([{ id: "e" }]);
  });

  it.each([
    [1, entry("l")],
    [1, "INSERT OR REPLACE INTO app_flags (key, value) VALUES ('k', 'v')"],
    [1, `${LIST} ON CONFLICT(id) DO UPDATE SET name = 'renamed'`],
    [0, LIST.replace("INSERT", "INSERT OR IGNORE")],
    [0, `${LIST} ON CONFLICT DO NOTHING`],
    [0, "UPDATE lists SET name = 'x' WHERE id = 'none'"],
    [0, "DELETE FROM lists WHERE id = 'none'"],
  ])("reports %i changed, and no error, for %s", async (changes, sql) => {
    expect((await db.runAsync(sql)).changes).toBe(changes);
  });

  it("takes statements that are not writes", async () => {
    for (const sql of ["PRAGMA foreign_keys = OFF", "CREATE INDEX i ON lists(name)"])
      await expect(db.runAsync(sql)).resolves.toBeTruthy();
  });

  it("restores a confused pair this device has under another id", async () => {
    const pair = {
      entry_id_a: 1,
      kanji_literal_a: "未",
      entry_id_b: 2,
      kanji_literal_b: "末",
      confusion_type: "visual_kanji",
      last_confused_at: T,
      created_at: T,
    };
    const write = (id: string, confusion_count: number, updated_at: string) => ({
      ...pair,
      id,
      confusion_count,
      updated_at,
    });
    const mine = write("mine", 1, T);
    const cols = Object.keys(mine);
    await db.runAsync(
      `INSERT INTO confusion_pairs (${cols}) VALUES (${cols.map(() => "?")})`,
      Object.values(mine),
    );
    const backup = write("theirs", 7, "2026-02-01T00:00:00.000Z");
    await importBackup(db, JSON.stringify({ version: 1, tables: { confusion_pairs: [backup] } }));
    expect(await db.getAllAsync("SELECT confusion_count AS n FROM confusion_pairs")).toEqual([
      { n: 7 },
    ]);
  });

  it("does not count a restored row that was refused", async () => {
    const orphan = { id: "o", list_id: "none", entry_id: 1, added_at: T, updated_at: T };
    const result = await importBackup(
      db,
      JSON.stringify({ version: 1, tables: { list_entries: [orphan] } }),
    );
    expect(result.totalRows).toBe(0);
    expect(result.refusedRows).toBe(1);
    expect(result.failed.map(({ table }) => table)).toEqual(["list_entries"]);
  });

  describe("a restore", () => {
    const some = (count: number, row: (i: number) => object) =>
      Array.from({ length: count }, (_, i) => row(i));
    const backup = JSON.stringify({
      version: 1,
      tables: {
        lists: some(3, (i) => ({
          id: i ? `list-${i}` : "l",
          name: "theirs",
          created_at: T,
          updated_at: "2026-02",
        })),
        list_entries: some(200, (i) => ({ id: `e${i}`, list_id: "l", entry_id: i, added_at: T })),
        books: some(4, (i) => ({
          id: `b${i}`,
          title: "t",
          raw_content: "文".repeat(9000),
          created_at: T,
        })),
        user_kanji_notes: some(100, (i) => ({ literal: `k${i}`, mnemonic: "x".repeat(200) })),
      },
    });
    // Here native refuses single rows for want of room, and the transaction stays open.
    const listAlone = JSON.stringify({
      version: 1,
      tables: {
        list_entries: some(300, (i) => ({ id: `e${i}`, list_id: "l", entry_id: i, added_at: T })),
      },
    });
    const restore = (file = backup) => db.alone((own) => importBackup(own, file));
    /** Every row of every table. */
    const contents = async () => {
      const all: Record<string, unknown[]> = {};
      const tables = await db.getAllAsync<{ name: string }>(
        "SELECT name FROM sqlite_master WHERE type = 'table'",
      );
      for (const { name } of tables) all[name] = await db.getAllAsync(`SELECT * FROM ${name}`);
      return all;
    };
    beforeEach(async () => {
      await db.runAsync("INSERT INTO sync_meta (key, value) VALUES ('last_pushed_at', ?)", [T]);
    });

    it.each([
      ["a library", backup, 4],
      ["one list", listAlone, 1],
    ])("of %s changes nothing if there is no room, wherever that shows", async (_, file, step) => {
      const [{ page_count: pages }] = await db.getAllAsync<{ page_count: number }>(
        "PRAGMA page_count",
      );
      const before = await contents();
      let failures = 0;
      for (let room = 0; ; room += step) {
        await db.getAllAsync(`PRAGMA max_page_count = ${pages + room}`);
        const err = await restore(file).then(
          () => null,
          (reason) => reason,
        );
        if (!err) break;
        failures += 1;
        expect(describeFailedImport(err)).toMatch(/^Nothing from the file was imported/);
        expect(await contents()).toEqual(before);
      }
      expect(failures).toBeGreaterThan(5);
      const { lists: _lists, ...rest } = JSON.parse(file).tables;
      for (const [table, rows] of Object.entries<object[]>(rest))
        expect(await db.getAllAsync(`SELECT 1 FROM ${table}`)).toHaveLength(rows.length);
    });

    it("leaves out a row that no database would take, and says how many", async () => {
      const entry = { id: "good", list_id: "l", entry_id: 1, added_at: T };
      const entries = [{ ...entry, id: "orphan", list_id: "none" }, entry];
      const file = JSON.stringify({ version: 1, tables: { list_entries: entries } });
      expect(await restore(file)).toMatchObject({ totalRows: 1, refusedRows: 1, failed: [] });
      expect(await db.getAllAsync("SELECT id FROM list_entries")).toEqual([{ id: "good" }]);
      expect(await db.getAllAsync("SELECT key FROM sync_meta ORDER BY key")).toEqual([
        { key: "last_change_stored" },
        { key: "last_pushed_at" },
      ]);
    });

    it("changes nothing if it cannot be committed", async () => {
      // Refused only at the commit, which leaves the transaction open.
      await db.runAsync(
        "CREATE TABLE late (list_id TEXT REFERENCES lists(id) DEFERRABLE INITIALLY DEFERRED)",
      );
      await db.runAsync(
        "CREATE TRIGGER t AFTER INSERT ON books BEGIN INSERT INTO late VALUES ('none'); END",
      );
      const before = await contents();
      await expect(restore()).rejects.toThrow(/constraint|could not store/i);
      expect(await contents()).toEqual(before);
      await db.runAsync("BEGIN");
      await db.runAsync("COMMIT");
    });

    it("keeps what the app saves meanwhile, even if it fails", async () => {
      const restoring = db.alone(async (own) => {
        await own.runAsync("BEGIN");
        await own.runAsync("DELETE FROM lists");
        saving = db.runAsync("INSERT INTO app_flags (key, value) VALUES ('mine', '1')");
        // A read could end the transaction, if there is no room for what it needs.
        reading = db.getAllAsync("SELECT id FROM lists");
        await new Promise((resolve) => setTimeout(resolve, 20));
        await own.runAsync("ROLLBACK");
        throw new Error("no luck");
      });
      let saving: Promise<unknown> | undefined;
      let reading: Promise<unknown> | undefined;
      const later = db.alone((own) => own.getAllAsync("SELECT value FROM app_flags"));
      await expect(restoring).rejects.toThrow("no luck");
      await saving;
      expect(await reading).toEqual([{ id: "l" }]);
      await later;
      expect(await db.getAllAsync("SELECT key FROM app_flags WHERE key = 'mine'")).toHaveLength(1);
      expect(await db.getAllAsync("SELECT id FROM lists")).toEqual([{ id: "l" }]);
    });
  });

  it("does not take a change of owner for stored if its commit failed", async () => {
    await setDataOwner(db, "first");
    await db.runAsync(
      "CREATE TABLE late (list_id TEXT REFERENCES lists(id) DEFERRABLE INITIALLY DEFERRED)",
    );
    await expect(
      changeDataOwner(db, "second", async () => {
        await db.runAsync("INSERT INTO late VALUES ('l')");
        await db.runAsync("UPDATE late SET list_id = 'none'");
      }),
    ).rejects.toThrow(/constraint|could not store/i);
    expect(await getDataOwner(db)).toBe("first");
  });

  it("imports the rest of a list when a card in the file is incomplete", async () => {
    const card = {
      due: T,
      stability: 1,
      difficulty: 1,
      elapsedDays: 0,
      scheduledDays: 0,
      reps: 1,
      lapses: 0,
      state: 2,
      lastReview: T,
      frontMode: "kanji",
      backMode: "english",
      createdAt: T,
      reviewLogs: [
        {
          rating: 3,
          state: 0,
          due: T,
          stability: 1,
          difficulty: 1,
          elapsedDays: 0,
          scheduledDays: 0,
          reviewedAt: T,
        },
      ],
    };
    const file = {
      format: "jiten-list-v1",
      list: { name: "shared", description: null, flashcardMode: "srs" },
      entries: [
        { entryId: 1, addedAt: T },
        { entryId: 2, addedAt: T },
      ],
      studyHistory: {
        studyPosition: 0,
        srsCards: [
          { ...card, entryId: 1, due: null },
          { ...card, entryId: 2 },
        ],
      },
    } as unknown as JitenExportFile;
    await importListToDb(db, file, true);
    expect(await db.getAllAsync("SELECT entry_id FROM srs_cards")).toEqual([{ entry_id: 2 }]);
    expect(await db.getAllAsync("SELECT rating FROM review_logs")).toEqual([{ rating: 3 }]);
  });
});

describe("on a phone, where SQLite ends a transaction without a word", () => {
  const LATER = "2026-02-01T00:00:00.000Z";
  const pair = (id: string, i: number, at: string) => ({
    ...{ id, entry_id_a: i, kanji_literal_a: "未", entry_id_b: i + 1, kanji_literal_b: "末" },
    ...{ confusion_type: "visual_kanji", confusion_count: 1, last_confused_at: at },
    ...{ created_at: T, updated_at: at },
  });
  const row = { created_at: T, updated_at: LATER };
  const entry = { list_id: "l", entry_id: 1, added_at: T, updated_at: LATER };
  const backup = JSON.stringify({
    version: 1,
    tables: {
      lists: [{ ...row, id: "l", name: "theirs" }],
      list_entries: [
        { ...entry, id: "e" },
        { ...entry, id: "orphan", list_id: "none" },
      ],
      // One this device has, and one it has under another id.
      confusion_pairs: [pair("p1", 1, LATER), pair("theirs", 2, LATER), pair("p3", 3, LATER)],
      books: [{ ...row, id: "b", title: "b", raw_content: "本文" }],
      user_kanji_notes: [{ literal: "未", mnemonic: "m", updated_at: LATER }],
    },
  });

  /** A device where the statement of that number undoes the transaction instead. */
  async function device(failing: number) {
    const raw = createMigratedDb();
    const driver = likeOpSqlite(raw);
    let count = -Infinity;
    db = {
      ...wrapUserDb({
        ...driver,
        execute: async (sql: string, params?: any[]) => {
          if (count++ !== failing && sql !== SCREEN) return driver.executeSync(sql, params as any);
          if (raw.inTransaction) raw.exec("ROLLBACK");
          return { rows: [], rowsAffected: 0 };
        },
      } as typeof driver),
      close: () => raw.close(),
    };
    await db.runAsync(LIST);
    for (const { id, ...rest } of [pair("p1", 1, T), pair("mine", 2, T)]) {
      const values = Object.values({ id, ...rest });
      await db.runAsync(
        `INSERT INTO confusion_pairs (${Object.keys({ id, ...rest })}) VALUES (${values.map(() => "?")})`,
        values,
      );
    }
    const contents = () =>
      ["lists", "list_entries", "confusion_pairs", "books", "user_kanji_notes", "sync_meta"].map(
        (table) => raw.prepare(`SELECT * FROM ${table}`).all(),
      );
    const before = contents();
    count = 0;
    return { before, contents, statements: () => count };
  }
  const restore = (onProgress?: () => void) =>
    db.alone((own) => importBackup(own, backup, onProgress));
  /** By another screen. It finds no room, and that ends a transaction too. */
  const SCREEN = "SELECT COUNT(*) FROM lists";

  it("restores nothing, whichever statement it ends at", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const whole = await device(Infinity);
    expect(await restore()).toMatchObject({ totalRows: 7, refusedRows: 1 });
    // The last three come after the commit: the clean-up, and the look for the mark.
    const upToCommit = whole.statements() - 3;
    expect(upToCommit).toBeGreaterThan(30);
    // The first is BEGIN, which cannot end one.
    for (let failing = 1; failing < upToCommit; failing++) {
      db.close();
      const { before, contents } = await device(failing);
      await expect(restore(), `statement ${failing}`).rejects.toThrow("could not store");
      expect(contents(), `statement ${failing}`).toEqual(before);
    }
  });

  it("restores the whole of it while a screen reads", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { contents } = await device(Infinity);
    await restore();
    const whole = contents().slice(0, -1);
    db.close();

    const other = await device(Infinity);
    const reads: Promise<unknown>[] = [];
    await restore(() => reads.push(db.getAllAsync(SCREEN), db.getFirstAsync(SCREEN)));
    expect(reads.length).toBeGreaterThan(5);
    await Promise.all(reads);
    expect(other.contents().slice(0, -1)).toEqual(whole);
  });
});

it("reports a refusal on a phone without opening the recovery screen", async () => {
  db = createNativeTestDb();
  await expect(db.runAsync(entry("none"))).rejects.toThrow();
  expect(captureException).toHaveBeenCalledOnce();
  expect(notifyDbError).not.toHaveBeenCalled();
});
