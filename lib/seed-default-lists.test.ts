import Database from "better-sqlite3";
import { describe, test, expect, beforeEach, afterAll, vi } from "vitest";
import { createNativeTestDb } from "@/test/native-user-db";
import { createTestDb } from "@/test/test-db";
import { importBackup } from "./data-backup";
import { attemptBackup } from "@/test/backup";
import {
  seedDefaultBookIfNeeded,
  makeDefaultListId,
  seedDefaultListsIfNeeded,
} from "./seed-default-lists";
import { deleteSelectedData } from "@/db/sync-helpers";
import type { Frames } from "@/db/course";
import type { WrappedUserDb } from "@/db/user-db";
import { isEdit } from "@/db/web-lock";
import type * as SQLite from "expo-sqlite";

vi.mock("@/components/GlobalErrorHandler", () => ({ notifyDbError: () => {} }));
vi.mock("@/lib/sentry", () => ({ captureException: () => {} }));

let db: WrappedUserDb & { close: () => void };

beforeEach(() => {
  if (db) db.close();
  db = createTestDb();
});

afterAll(() => {
  if (db) db.close();
});

// ─── makeDefaultListId ───

describe("makeDefaultListId", () => {
  test("produces deterministic kebab-case IDs", () => {
    expect(makeDefaultListId("JLPT N5 Kanji")).toBe("default-jlpt-n5-kanji");
    expect(makeDefaultListId("Jouyou Grade 1")).toBe("default-jouyou-grade-1");
  });

  test("is stable across calls", () => {
    const a = makeDefaultListId("JLPT N5 Kanji");
    const b = makeDefaultListId("JLPT N5 Kanji");
    expect(a).toBe(b);
  });
});

// ─── seedDefaultBookIfNeeded ───

describe("seedDefaultBookIfNeeded", () => {
  test("inserts the default book on first call", async () => {
    await seedDefaultBookIfNeeded(db);

    const book = await db.getFirstAsync<{ title: string; is_default: number }>(
      "SELECT title, is_default FROM books WHERE id = ?",
      [makeDefaultListId("yume-juuya")],
    );
    expect(book).toBeTruthy();
    expect(book!.title).toBe("夢十夜");
    expect(book!.is_default).toBe(1);
  });

  test("sets the app flag after seeding", async () => {
    await seedDefaultBookIfNeeded(db);

    const flag = await db.getFirstAsync<{ value: string }>(
      "SELECT value FROM app_flags WHERE key = 'default_book_seeded'",
    );
    expect(flag).toBeTruthy();
    expect(flag!.value).toBe("1");
  });

  test("is idempotent — second call does nothing", async () => {
    await seedDefaultBookIfNeeded(db);
    await seedDefaultBookIfNeeded(db);

    const books = await db.getAllAsync("SELECT id FROM books WHERE id = ?", [
      makeDefaultListId("yume-juuya"),
    ]);
    expect(books).toHaveLength(1);
  });

  test("gives its text to a row that a restore or a sync put there first", async () => {
    const id = makeDefaultListId("yume-juuya");
    await db.runAsync(
      `INSERT INTO books (id, title, char_offset, is_default, created_at, updated_at)
       VALUES (?, '夢十夜', 500, 1, 'then', 'then')`,
      [id],
    );
    await seedDefaultBookIfNeeded(db);

    const book = await db.getFirstAsync<Record<string, unknown>>(
      "SELECT char_offset, updated_at, length(raw_content) > 0 AS has_text FROM books WHERE id = ?",
      [id],
    );
    expect(book).toEqual({ char_offset: 500, updated_at: "then", has_text: 1 });
  });

  test("gives its text to one that a sync brings later, under any id", async () => {
    await seedDefaultBookIfNeeded(db);
    await db.runAsync("UPDATE books SET raw_content = NULL, char_offset = 43");
    await db.runAsync(`INSERT INTO books (id, title, is_default, created_at, updated_at)
      VALUES ('old', '夢十夜', 1, 'then', 'then'), ('user''s', 'x', 0, 'then', 'then')`);
    await seedDefaultBookIfNeeded(db);

    const books = await db.getAllAsync(
      "SELECT id, length(raw_content) > 0 AS has_text, char_offset FROM books ORDER BY id",
    );
    expect(books).toEqual([
      { id: makeDefaultListId("yume-juuya"), has_text: 1, char_offset: 43 },
      { id: "old", has_text: 1, char_offset: 0 },
      { id: "user's", has_text: null, char_offset: 0 },
    ]);
  });

  test("does not keep the library from showing if that text cannot be stored", async () => {
    await seedDefaultBookIfNeeded(db);
    await db.runAsync("UPDATE books SET raw_content = NULL");
    await db.runAsync(`CREATE TRIGGER disk_full BEFORE UPDATE ON books
      BEGIN SELECT RAISE(ABORT, 'database or disk is full'); END`);
    await expect(seedDefaultBookIfNeeded(db)).resolves.toBeUndefined();
  });

  test("is no edit of the user's when it only looks for a missing text", async () => {
    await seedDefaultBookIfNeeded(db);
    const run = vi.spyOn(db, "runAsync");
    await seedDefaultBookIfNeeded(db);
    expect(run.mock.calls.map(([sql]) => isEdit(sql))).toEqual([false]);
  });

  test("leaves a text that is already there", async () => {
    await db.runAsync(
      `INSERT INTO books (id, title, raw_content, is_default, created_at, updated_at)
       VALUES (?, '夢十夜', 'restored', 1, 'then', 'then')`,
      [makeDefaultListId("yume-juuya")],
    );
    await seedDefaultBookIfNeeded(db);
    expect(await db.getFirstAsync("SELECT raw_content FROM books")).toEqual({
      raw_content: "restored",
    });
  });

  test("skips if flag already set", async () => {
    // Set flag before calling
    await db.runAsync("INSERT INTO app_flags (key, value) VALUES ('default_book_seeded', '1')");

    await seedDefaultBookIfNeeded(db);

    const books = await db.getAllAsync("SELECT id FROM books");
    expect(books).toHaveLength(0);
  });
});

// ─── seedDefaultListsIfNeeded ───

/** A course with as many kanji in each lesson. */
const course = (perLesson: number): Frames =>
  new Map(
    Array.from({ length: 56 * perLesson }, (_, i) => [
      `c${i}`,
      { index: i + 1, keyword: null, lesson: Math.floor(i / perLesson) + 1 },
    ]),
  );

describe("seedDefaultListsIfNeeded", () => {
  // Create a minimal mock dictDb that returns empty results
  // so we can test the flag/idempotency logic without real dict data
  function createMockDictDb(): SQLite.SQLiteDatabase {
    return {
      getAllAsync: async () => [],
      getFirstAsync: async () => null,
    } as unknown as SQLite.SQLiteDatabase;
  }

  test("sets kanji flag after seeding", async () => {
    const dictDb = createMockDictDb();
    await seedDefaultListsIfNeeded(db, dictDb);

    const flag = await db.getFirstAsync<{ value: string }>(
      "SELECT value FROM app_flags WHERE key = 'default_lists_seeded_v3'",
    );
    expect(flag).toBeTruthy();
  });

  test("sets vocab flag after seeding", async () => {
    const dictDb = createMockDictDb();
    await seedDefaultListsIfNeeded(db, dictDb);

    const flag = await db.getFirstAsync<{ value: string }>(
      "SELECT value FROM app_flags WHERE key = 'default_vocab_lists_seeded_v2'",
    );
    expect(flag).toBeTruthy();
  });

  describe.each([
    ["the website", () => createTestDb()],
    ["a phone", () => createNativeTestDb()],
  ])("on %s", (_, makeUserDb) => {
    test.each([
      ["the level of its own", true, { "N5 Kanji": "日", "N3 Kanji": "机英" }],
      ["the level by words, before version 29", false, { "N5 Kanji": "日机", "N4 Kanji": "英" }],
    ])("lists kanji by %s", async (_, hasColumn, expected) => {
      const userDb = makeUserDb();
      const dict = new Database(":memory:");
      dict.exec(`CREATE TABLE entries (id INTEGER, common INTEGER, priority INTEGER, jlpt_level INTEGER);
        CREATE TABLE kanji_characters (literal TEXT, grade INTEGER, jlpt_level INTEGER, frequency_rank INTEGER);
        INSERT INTO kanji_characters VALUES ('日', NULL, 5, 1), ('机', NULL, 5, 2), ('英', NULL, 4, 3), ('嬉', NULL, NULL, 4);`);
      if (hasColumn)
        dict.exec(`ALTER TABLE kanji_characters ADD COLUMN jlpt_list_level INTEGER;
          UPDATE kanji_characters SET jlpt_list_level = CASE literal WHEN '日' THEN 5 WHEN '嬉' THEN NULL ELSE 3 END`);
      const dictDb = {
        getAllAsync: async (sql: string, params: unknown[] = []) =>
          dict.prepare(sql).all(...params),
      } as unknown as SQLite.SQLiteDatabase;
      await seedDefaultListsIfNeeded(userDb, dictDb);
      const made = await userDb.getAllAsync<{ name: string; kanji: string }>(
        `SELECT l.name, group_concat(e.kanji_literal, '') AS kanji FROM lists l
         JOIN (SELECT * FROM list_entries ORDER BY position) e ON e.list_id = l.id
         WHERE l.name LIKE 'JLPT%' GROUP BY l.id`,
      );
      expect(Object.fromEntries(made.map((l) => [l.name.replace("JLPT ", ""), l.kanji]))).toEqual(
        expected,
      );
      dict.close();
      userDb.close();
    });
  });

  test("is idempotent — second call returns false", async () => {
    const dictDb = createMockDictDb();
    const first = await seedDefaultListsIfNeeded(db, dictDb);
    expect(first).toBe(true);

    const second = await seedDefaultListsIfNeeded(db, dictDb);
    expect(second).toBe(false);
  });

  test("makes lists again that an old build deleted behind the flag", async () => {
    const dictDb = {
      getAllAsync: async (sql: string) =>
        sql.includes("FROM entries") ? [{ id: 1 }] : [{ literal: "日" }],
      getFirstAsync: async () => null,
    } as unknown as SQLite.SQLiteDatabase;
    await seedDefaultListsIfNeeded(db, dictDb);
    const names = () => db.getAllAsync("SELECT name FROM lists ORDER BY name");
    const all = await names();
    // Deleted by the user, so it stays that way.
    const id = makeDefaultListId("JLPT N5 Kanji");
    await db.runAsync("UPDATE lists SET deleted_at = 'then' WHERE id = ?", [id]);
    expect(await seedDefaultListsIfNeeded(db, dictDb)).toBe(false);

    await db.runAsync("DELETE FROM lists WHERE name NOT LIKE 'RTK%'");
    expect(await seedDefaultListsIfNeeded(db, dictDb)).toBe(true);
    expect(await names()).toEqual(all);
    expect(await seedDefaultListsIfNeeded(db, dictDb)).toBe(false);
  });

  test("finishes making lists again after being cut short", async () => {
    const dictDb = (dies: boolean) => {
      let reads = 0;
      return {
        getAllAsync: async () => {
          if (dies && ++reads > 3) throw new Error("killed");
          return [{ id: 1, literal: "日" }];
        },
        getFirstAsync: async () => null,
      } as unknown as SQLite.SQLiteDatabase;
    };
    for (const key of ["default_lists_seeded_v3", "default_vocab_lists_seeded_v2"])
      await db.runAsync("INSERT INTO app_flags (key, value) VALUES (?, '1')", [key]);
    await expect(seedDefaultListsIfNeeded(db, dictDb(true))).rejects.toThrow("killed");
    await seedDefaultListsIfNeeded(db, dictDb(false));

    const count = (table: string) => db.getFirstAsync(`SELECT COUNT(*) AS n FROM ${table}`);
    const made = await db.getAllAsync("SELECT id FROM lists WHERE name NOT LIKE 'RTK%'");
    expect(made).toHaveLength(16);
    expect(await count("list_entries")).toEqual(await count("lists"));
  });

  test("takes no more statements for more words, and loses none if random ids are the same", async () => {
    const seed = async (words: number) => {
      const device = createTestDb();
      let statements = 0;
      const counted = (to: WrappedUserDb): WrappedUserDb => ({
        ...to,
        runAsync: (sql, params) => (statements++, to.runAsync(sql, params)),
        alone: (work) => to.alone((own) => work(counted(own))),
      });
      const rows = Array.from({ length: words }, (_, i) => ({ id: i + 1, literal: `k${i}` }));
      const dictDb = { getAllAsync: async () => rows } as unknown as SQLite.SQLiteDatabase;
      await seedDefaultListsIfNeeded(counted(device), dictDb, course(words));
      const stored = await device.getFirstAsync<{ n: number }>(
        "SELECT COUNT(*) AS n FROM list_entries",
      );
      device.close();
      return { statements, wordsPerList: stored!.n / 72 };
    };
    const few = await seed(1);
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    const many = await seed(500).finally(() => vi.restoreAllMocks());
    expect(few.wordsPerList).toBe(1);
    expect(many).toEqual({ statements: few.statements, wordsPerList: 500 });
  });

  test("makes each list once when two runs overlap", async () => {
    const dictDb = {
      getAllAsync: async () => [{ id: 1, literal: "日" }],
      getFirstAsync: async () => null,
    } as unknown as SQLite.SQLiteDatabase;
    const runs = [seedDefaultListsIfNeeded(db, dictDb), seedDefaultListsIfNeeded(db, dictDb)];
    expect(await Promise.all(runs)).toEqual([true, false]);
    const count = (table: string) => db.getFirstAsync(`SELECT COUNT(*) AS n FROM ${table}`);
    expect(await count("list_entries")).toEqual(await count("lists"));
  });

  const dictDb = {
    getAllAsync: async (sql: string) =>
      sql.includes("FROM entries")
        ? [{ id: 1 }, { id: 2 }]
        : [{ literal: "日" }, { literal: "月" }],
    getFirstAsync: async () => null,
  } as unknown as SQLite.SQLiteDatabase;

  test("lets a backup win over a list made anew after the user deleted it", async () => {
    await seedDefaultListsIfNeeded(db, dictDb);
    const id = makeDefaultListId("JLPT N5 Kanji");
    // Later than the list was made, which can be within the same millisecond.
    await new Promise((resolve) => setTimeout(resolve, 2));
    await db.runAsync("UPDATE lists SET study_position = 1, updated_at = ? WHERE id = ?", [
      new Date().toISOString(),
      id,
    ]);
    const { tables } = await attemptBackup(db);
    await deleteSelectedData(db, null, new Set(["lists"]));
    await seedDefaultListsIfNeeded(db, dictDb);
    const place = () => db.getFirstAsync("SELECT study_position FROM lists WHERE id = ?", [id]);
    expect(await place()).toEqual({ study_position: 0 });
    await importBackup(db, JSON.stringify({ version: 1, tables }));
    expect(await place()).toEqual({ study_position: 1 });
  });

  // The app has no way to add or remove words in a built-in list, so they are the dictionary's.
  test.each([
    ["web", createTestDb],
    ["native", createNativeTestDb],
  ])("leaves built-in lists from a backup as they were on %s", async (_, open) => {
    const contents = async (device: WrappedUserDb) => ({
      lists: await device.getAllAsync("SELECT * FROM lists ORDER BY id"),
      cards: await device.getAllAsync("SELECT * FROM srs_cards ORDER BY id"),
      words: await device.getAllAsync(
        `SELECT list_id, entry_id, kanji_literal, position FROM list_entries
         WHERE deleted_at IS NULL ORDER BY list_id, position`,
      ),
    });
    const then = "2026-01-01T00:00:00.000Z";

    await seedDefaultListsIfNeeded(db, dictDb, course(2));
    for (const name of ["JLPT N5 Kanji", "JLPT N5 Words", "RTK Lesson 1"]) {
      const id = makeDefaultListId(name);
      await db.runAsync(
        `UPDATE lists SET study_position = 1, flashcard_mode = 'srs', configured = 1,
           new_per_session = 7, updated_at = ? WHERE id = ?`,
        [then, id],
      );
      await db.runAsync(
        `INSERT INTO srs_cards (id, list_id, entry_id, due, stability, difficulty, elapsed_days,
           scheduled_days, reps, lapses, state, created_at, updated_at)
         VALUES (?, ?, 1, ?, 3, 5, 1, 4, 2, 0, 2, ?, ?)`,
        [id, id, then, then, then],
      );
    }
    const before = await contents(db);
    const { tables } = await attemptBackup(db);

    const device = open();
    await importBackup(device, JSON.stringify({ version: 1, tables }));
    expect(await seedDefaultListsIfNeeded(device, dictDb, course(2))).toBe(true);
    expect(await contents(device)).toEqual(before);
    device.close();
  });

  test("makes the lessons only with the course, also where an earlier build noted them", async () => {
    const dictDb = {
      getAllAsync: async () => [{ id: 1, literal: "日" }],
    } as unknown as SQLite.SQLiteDatabase;
    const lessons = () => db.getAllAsync("SELECT id FROM lists WHERE name LIKE 'RTK%'");
    await db.runAsync("INSERT INTO app_flags (key, value) VALUES ('rtk_lessons_seeded', '1')");
    await seedDefaultListsIfNeeded(db, dictDb);
    expect(await lessons()).toEqual([]);

    expect(await seedDefaultListsIfNeeded(db, dictDb, course(2))).toBe(true);
    expect(await lessons()).toHaveLength(56);
    expect(
      await db.getAllAsync(
        "SELECT kanji_literal FROM list_entries WHERE list_id = ? ORDER BY position",
        [makeDefaultListId("RTK Lesson 2")],
      ),
    ).toEqual([{ kanji_literal: "c2" }, { kanji_literal: "c3" }]);
    // They stay as they are without it, and with it again.
    expect(await seedDefaultListsIfNeeded(db, dictDb)).toBe(false);
    expect(await seedDefaultListsIfNeeded(db, dictDb, course(2))).toBe(false);
  });

  test.each([
    ["in the order of the course if it was not begun", 0, undefined, ["c2", "c3"]],
    ["in that order too after Reset Progress", 0, null, ["c2", "c3"]],
    ["at the end if it was", 1, undefined, ["c3", "c2"]],
    ["at the end if its first word was failed", 0, "rtk-entry:2:c3", ["c3", "c2"]],
  ])("fills a lesson that Learn has put a kanji in, %s", async (_, place, after, kanji) => {
    const id = makeDefaultListId("RTK Lesson 2");
    await db.runAsync(
      `INSERT INTO lists (id, name, is_default, study_position, created_at, updated_at)
       VALUES (?, 'RTK Lesson 2', 1, ?, 'a', 'a')`,
      [id, place],
    );
    await db.runAsync(
      `INSERT INTO list_entries (id, list_id, entry_id, kanji_literal, position, added_at)
       VALUES ('rtk-entry:2:c3', ?, 0, 'c3', 4, 'a')`,
      [id],
    );
    if (after !== undefined)
      await db.runAsync("INSERT INTO app_flags (key, value) VALUES (?, ?)", [
        `study_place:${id}`,
        JSON.stringify({ after }),
      ]);
    await seedDefaultListsIfNeeded(db, dictDb, course(2));
    expect(
      await db.getAllAsync(
        "SELECT kanji_literal FROM list_entries WHERE list_id = ? ORDER BY position",
        [id],
      ),
    ).toEqual(kanji.map((kanji_literal) => ({ kanji_literal })));
  });

  test("skips if flags already set", async () => {
    await db.runAsync("INSERT INTO app_flags (key, value) VALUES ('default_lists_seeded_v3', '1')");
    await db.runAsync(
      "INSERT INTO app_flags (key, value) VALUES ('default_vocab_lists_seeded_v2', '1')",
    );
    await db.runAsync("INSERT INTO app_flags (key, value) VALUES ('rtk_lessons_seeded', '1')");

    const dictDb = createMockDictDb();
    const result = await seedDefaultListsIfNeeded(db, dictDb);
    expect(result).toBe(false);

    // No lists should have been created
    const lists = await db.getAllAsync("SELECT id FROM lists");
    expect(lists).toHaveLength(0);
  });

  test("drops a list with a random id, and leaves the words of one that is there", async () => {
    // As after a refresh from the cloud, with a word that this dictionary lacks
    const now = new Date().toISOString();
    const oldListId = makeDefaultListId("JLPT N5 Kanji");
    await db.runAsync(
      "INSERT INTO lists (id, name, is_default, created_at, updated_at) VALUES (?, ?, 1, ?, ?)",
      [oldListId, "JLPT N5 Kanji", now, now],
    );
    await db.runAsync(
      "INSERT INTO list_entries (id, list_id, entry_id, added_at) VALUES (?, ?, 0, ?)",
      ["entry-1", oldListId, now],
    );

    const dictDb = createMockDictDb();
    await seedDefaultListsIfNeeded(db, dictDb);

    // One of a build that gave them random ids
    await db.runAsync("DELETE FROM app_flags");
    await db.runAsync(
      "INSERT INTO lists (id, name, is_default, created_at, updated_at) VALUES ('random', 'JLPT N4 Words', 1, ?, ?)",
      [now, now],
    );
    await db.runAsync(
      "INSERT INTO list_entries (id, list_id, entry_id, added_at) VALUES ('entry-2', 'random', 7, ?)",
      [now],
    );
    await seedDefaultListsIfNeeded(db, dictDb);
    expect(await db.getAllAsync("SELECT id FROM lists")).toEqual([{ id: oldListId }]);
    expect(await db.getAllAsync("SELECT id FROM list_entries")).toEqual([{ id: "entry-1" }]);
  });
});
