import { describe, expect, it, vi } from "vitest";
import { createNativeTestDb } from "@/test/native-user-db";
import { createTestDb, withStatements } from "@/test/test-db";
import type { WrappedUserDb } from "./user-db";
import { changeDataOwner, setDataOwner } from "./data-owner";
import {
  CLOUD_APPEND_TABLES,
  DATA_CATEGORIES,
  deleteSelectedData,
  LOCAL_APPEND_TABLES,
  hasLocalData,
  wipeAccountData,
} from "./sync-helpers";
import { needsCloud } from "./unsent-changes";

vi.mock("@/components/GlobalErrorHandler", () => ({ notifyDbError: () => {} }));

describe("sync helper table contracts", () => {
  it("keeps only practice session summaries in live cloud append sync", () => {
    expect(CLOUD_APPEND_TABLES.map((table) => table.name)).toEqual(["practice_sessions"]);
  });

  it("retains the raw history tables locally", () => {
    expect(LOCAL_APPEND_TABLES.map((table) => table.name)).toEqual([
      "review_logs",
      "practice_events",
      "practice_sessions",
      "confusion_events",
      "game_scores",
    ]);
  });

  it("forgets all about an earlier cloud when data gets an owner, whatever is noted", async () => {
    for (const signIn of [
      (db: WrappedUserDb) => setDataOwner(db, "ann"),
      (db: WrappedUserDb) => changeDataOwner(db, "ann", async () => {}),
    ]) {
      const db = createTestDb();
      await db.runAsync(
        "INSERT INTO sync_meta (key, value) VALUES ('data_owner', 'ann'), ('remote_schema_version', '99'), ('of a later release', 'y')",
      );
      await signIn(db);
      const { value } = (await db.getFirstAsync<{ value: string }>(
        "SELECT value FROM sync_meta WHERE key = 'data_owner'",
      ))!;
      expect(value).toBe("ann@");
      const keys = await db.getAllAsync<{ key: string }>("SELECT key FROM sync_meta");
      expect(keys.filter(({ key }) => !["data_owner", "last_change_stored"].includes(key))).toEqual(
        [],
      );
      db.close();
    }
  });

  it("wipes every table there is before another account comes in", async () => {
    const db = createTestDb();
    const wiped: string[] = [];
    await db.runAsync(
      "INSERT INTO sync_meta (key, value) VALUES ('data_owner', 'ann'), ('x', 'y')",
    );
    await db.runAsync(
      "INSERT INTO app_flags (key, value) VALUES ('simple_intervals_repaired', ?)",
      [new Date().toISOString()],
    );
    await wipeAccountData({
      ...db,
      runAsync: async (sql, params) => {
        wiped.push(...(/(?<=^DELETE FROM )\w+/.exec(sql) ?? []));
        return db.runAsync(sql, params);
      },
    });
    const tables = await db.getAllAsync<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
    );
    expect(wiped.sort()).toEqual(tables.map((table) => table.name).sort());
    expect(await db.getAllAsync("SELECT key FROM sync_meta")).toEqual([{ key: "data_owner" }]);
    expect(await db.getAllAsync("SELECT key FROM app_flags")).toEqual([]);
    db.close();
  });

  it.each([
    ["web", createTestDb],
    ["native", createNativeTestDb],
  ])("leaves no row in any table when the account changes, on %s", async (_, open) => {
    const db = open();
    const tables = (
      await db.getAllAsync<{ name: string }>(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
      )
    ).map((table) => table.name);
    const count = async () => {
      const rows: Record<string, number> = {};
      for (const name of tables)
        rows[name] = (await db.getFirstAsync<{ n: number }>(
          `SELECT COUNT(*) AS n FROM ${name}`,
        ))!.n;
      return rows;
    };
    // Rows that belong to each other, as every id is the same, and some that belong to none.
    await db.runAsync("PRAGMA foreign_keys = OFF");
    for (const name of tables) {
      const columns = await db.getAllAsync<{ name: string; type: string }>(
        `PRAGMA table_info(${name})`,
      );
      for (const id of ["a", "b"])
        await db.runAsync(
          `INSERT INTO ${name} VALUES (${columns.map(() => "?").join(", ")})`,
          columns.map((column) =>
            column.type === "TEXT" ? (column.name === "list_id" ? "a" : id) : id === "a" ? 1 : 2,
          ),
        );
    }
    await db.runAsync("PRAGMA foreign_keys = ON");
    expect(Object.values(await count()).every((n) => n === 2)).toBe(true);

    const deletedOneByOne: string[] = [];
    const watched = withStatements(db, (own) => ({
      runAsync: async (sql, params) => {
        // With them on, SQLite looks at every row of a table that has any.
        const keys = await own.getFirstAsync<{ foreign_keys: number }>("PRAGMA foreign_keys");
        if (/^DELETE FROM (lists|list_entries|srs_cards|review_logs)$/.test(sql))
          if (keys!.foreign_keys === 1) deletedOneByOne.push(sql);
        return own.runAsync(sql, params);
      },
    }));
    await changeDataOwner(watched, "next", wipeAccountData);
    const { sync_meta: notes, ...rows } = await count();
    expect(Object.entries(rows).filter(([, n]) => n > 0)).toEqual([]);
    expect(notes).toBeGreaterThan(0);
    const values = await db.getAllAsync<{ value: string }>("SELECT value FROM sync_meta");
    expect(values.map(({ value }) => value).filter((value) => /^[ab]$/.test(value))).toEqual([]);
    expect(deletedOneByOne).toEqual([]);
    expect(await db.getFirstAsync("PRAGMA foreign_keys")).toEqual({ foreign_keys: 1 });
    db.close();
  });

  it("deletes the reviews without a look at each, and all that was chosen or nothing", async () => {
    const db = createTestDb();
    await db.runAsync(
      `INSERT INTO srs_cards (id, entry_id, due, stability, difficulty, elapsed_days,
         scheduled_days, reps, lapses, state, created_at, updated_at)
       VALUES ('c', 1, '', 0, 0, 0, 0, 0, 0, 0, '', '')`,
    );
    await db.runAsync("INSERT INTO review_logs VALUES ('r', 'c', 3, 0, '', 0, 0, 0, 0, '')");
    await db.runAsync(
      "INSERT INTO review_marks (id, entry_id, marked_at) VALUES ('m', 1, '2026-12-01')",
    );
    const left = () =>
      db.getFirstAsync(
        `SELECT (SELECT COUNT(*) FROM srs_cards WHERE deleted_at IS NULL) AS cards,
           (SELECT COUNT(*) FROM review_logs) AS reviews, (SELECT COUNT(*) FROM review_marks) AS marks`,
      );
    let keys: unknown;
    let isBroken = true;
    const watched = withStatements(db, (own) => ({
      runAsync: async (sql, params) => {
        if (sql === "DELETE FROM review_logs")
          keys = await own.getFirstAsync("PRAGMA foreign_keys");
        if (isBroken && sql === "DELETE FROM review_marks") throw new Error("disk I/O error");
        return own.runAsync(sql, params);
      },
    }));
    const deleting = () => deleteSelectedData(watched, null, new Set(["flashcards", "marks"]));
    await expect(deleting()).rejects.toThrow("disk I/O error");
    expect(await left()).toEqual({ cards: 1, reviews: 1, marks: 1 });
    isBroken = false;
    await deleting();
    expect(await left()).toEqual({ cards: 0, reviews: 0, marks: 0 });
    expect(keys).toEqual({ foreign_keys: 0 });
    expect(await db.getFirstAsync("PRAGMA foreign_keys")).toEqual({ foreign_keys: 1 });
    db.close();
  });

  it("deletes no list without having the built-in ones made anew", async () => {
    const db = createTestDb();
    await db.runAsync(
      "INSERT INTO lists (id, name, created_at, updated_at) VALUES ('l', 'l', '', '')",
    );
    await db.runAsync("INSERT INTO app_flags (key, value) VALUES ('default_lists_seeded_v3', '1')");
    const failing = withStatements(db, (own) => ({
      runAsync: async (sql, params) => {
        if (sql.startsWith("DELETE FROM app_flags")) throw new Error("disk I/O error");
        return own.runAsync(sql, params);
      },
    }));
    const lists = new Set(["lists"]);
    await expect(deleteSelectedData(failing, null, lists)).rejects.toThrow("disk I/O error");
    expect(await db.getAllAsync("SELECT id FROM lists WHERE deleted_at IS NULL")).toHaveLength(1);
    // Nor does it wait for a cloud that does not answer.
    const silent = { execute: () => new Promise(() => {}) } as never;
    void deleteSelectedData(db, silent, new Set(["lists", "games"]));
    await vi.waitFor(async () =>
      expect(await db.getAllAsync("SELECT key FROM app_flags")).toEqual([]),
    );
    expect(await db.getAllAsync("SELECT id FROM lists WHERE deleted_at IS NULL")).toEqual([]);
    db.close();
  });

  it("has every table of the user's in a category of Delete Data", async () => {
    const db = createTestDb();
    const cleared = new Set<string>();
    const watched = withStatements(db, (own) => ({
      runAsync: async (sql, params) => {
        const table = /^(?:DELETE FROM|UPDATE) (\w+)/.exec(sql)?.[1];
        if (table) cleared.add(table);
        return own.runAsync(sql, params);
      },
    }));
    await deleteSelectedData(watched, null, new Set(Object.keys(DATA_CATEGORIES)));
    const tables = await db.getAllAsync<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
    );
    // What the app notes for itself. Of `built_in_lists` it marks the rows that there are.
    const own = ["app_flags", "sync_meta", "built_in_lists"];
    const missed = tables.map(({ name }) => name).filter((name) => !cleared.has(name));
    expect(missed.filter((name) => !own.includes(name))).toEqual([]);
    db.close();
  });

  /** The same rule as for a single book, see `deleteBook()`. */
  it.each([
    ["without an account, of every book", null, 0, { saved: null, taken: null, seen: null }],
    ["of a book that was only opened", "data_owner", 0, { saved: "s", taken: "t", seen: null }],
    [
      "before the owner is noted",
      "remote_schema_version",
      0,
      { saved: "s", taken: "t", seen: null },
    ],
    ["also if it was deleted before", "data_owner", 1, { saved: "s", taken: "t", seen: null }],
    ["also without an account", null, 1, { saved: null, taken: null, seen: null }],
  ])("empties the text at once where no cloud hears of it: %s", async (_, owner, before, left) => {
    const db = createTestDb();
    if (owner) await db.runAsync("INSERT INTO sync_meta (key, value) VALUES (?, 'ann')", [owner]);
    if (owner)
      await db.runAsync("INSERT INTO sync_meta (key, value) VALUES ('removed_book:taken', '1')");
    await db.runAsync(
      `INSERT INTO books (id, title, raw_content, saved, created_at, updated_at, deleted_at)
       SELECT column1, 'T', column2, column3, '2026-12-01', '2026-12-01', IIF(?, '2026-12-02', NULL)
       FROM (VALUES ('saved', 's', 1), ('taken', 't', 0), ('seen', 'p', 0))`,
      [before],
    );
    const books = async () =>
      db.getAllAsync<{ id: string; text: string | null; deleted: number }>(
        "SELECT id, raw_content AS text, deleted_at IS NOT NULL AS deleted FROM books",
      );
    await deleteSelectedData(db, null, new Set(["lists", "notes"]));
    expect((await books()).map(({ text }) => text)).toEqual(["s", "t", "p"]);
    await deleteSelectedData(db, null, new Set(["books"]));
    const now = await books();
    expect(Object.fromEntries(now.map(({ id, text }) => [id, text]))).toEqual(left);
    expect(now.every(({ deleted }) => deleted)).toBe(true);
    db.close();
  });

  it("makes no database for books that were only opened, once they are deleted", async () => {
    const db = createTestDb();
    await setDataOwner(db, "ann");
    await db.runAsync(
      `INSERT INTO books (id, title, raw_content, saved, created_at, updated_at)
       VALUES ('seen', 'T', 'p', 0, '2026-12-01', '2026-12-01')`,
    );
    await deleteSelectedData(db, null, new Set(["books"]));
    expect(await needsCloud(db)).toBe(false);
    expect(await db.getAllAsync("SELECT raw_content FROM books")).toEqual([{ raw_content: null }]);
    db.close();
  });

  it("clears the words marked for review, and asks nothing of the cloud for it", async () => {
    const db = createTestDb();
    await db.runAsync(
      "INSERT INTO review_marks (id, entry_id, marked_at) VALUES ('m', 1, '2026-12-01')",
    );
    const asked: unknown[] = [];
    const turso = { execute: async (sql: unknown) => void asked.push(sql) } as never;
    await deleteSelectedData(db, turso, new Set(["notes"]));
    expect(await db.getAllAsync("SELECT id FROM review_marks")).toHaveLength(1);
    await deleteSelectedData(db, turso, new Set(["marks"]));
    expect(await db.getAllAsync("SELECT id FROM review_marks")).toEqual([]);
    expect(asked).toEqual([]);
    db.close();
  });

  it("does not take a read that failed for a device without data", async () => {
    const db = { ...createTestDb(), getFirstAsync: async () => null };
    await expect(hasLocalData(db)).rejects.toThrow("could not be read");
    db.close();
  });

  it("does not treat default seeded SRS cards as meaningful local data", async () => {
    const db = createTestDb();
    const now = new Date().toISOString();
    try {
      await db.runAsync(
        "INSERT INTO lists (id, name, is_default, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
        ["default-n5", "JLPT N5 Words", 1, now, now],
      );
      await db.runAsync(
        "INSERT INTO srs_cards (id, list_id, entry_id, due, stability, difficulty, elapsed_days, scheduled_days, reps, lapses, state, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        ["c-default", "default-n5", 123, now, 0, 0, 0, 0, 0, 0, 0, now, now],
      );

      await expect(hasLocalData(db)).resolves.toBe(false);
    } finally {
      db.close();
    }
  });

  it("treats non-default SRS cards as meaningful local data", async () => {
    const db = createTestDb();
    const now = new Date().toISOString();
    try {
      await db.runAsync(
        "INSERT INTO lists (id, name, is_default, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
        ["custom-list", "Custom", 0, now, now],
      );
      await db.runAsync(
        "INSERT INTO srs_cards (id, list_id, entry_id, due, stability, difficulty, elapsed_days, scheduled_days, reps, lapses, state, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        ["c-user", "custom-list", 123, now, 0, 0, 0, 0, 0, 0, 0, now, now],
      );

      await expect(hasLocalData(db)).resolves.toBe(true);
    } finally {
      db.close();
    }
  });
});
