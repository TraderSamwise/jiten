import { describe, expect, it } from "vitest";
import { createTestDb } from "@/test/test-db";
import {
  CLOUD_APPEND_TABLES,
  DATA_CATEGORIES,
  deleteSelectedData,
  LOCAL_APPEND_TABLES,
  hasLocalData,
  wipeAccountData,
} from "./sync-helpers";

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

  it("has every table of the user's in a category of Delete Data", async () => {
    const db = createTestDb();
    const cleared = new Set<string>();
    const watched = {
      ...db,
      runAsync: async (sql: string, params?: any[]) => {
        const table = /^(?:DELETE FROM|UPDATE) (\w+)/.exec(sql)?.[1];
        if (table) cleared.add(table);
        return db.runAsync(sql, params);
      },
    };
    await deleteSelectedData(watched, null, new Set(Object.keys(DATA_CATEGORIES)));
    const tables = await db.getAllAsync<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
    );
    // What the app notes for itself.
    const own = ["app_flags", "sync_meta"];
    const missed = tables.map(({ name }) => name).filter((name) => !cleared.has(name));
    expect(missed.filter((name) => !own.includes(name))).toEqual([]);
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
