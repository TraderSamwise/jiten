/**
 * A write SQLite refuses must raise an error on a phone, as it does on web. The
 * native driver says nothing; test/native-user-db.ts fails in the same way.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createNativeTestDb } from "@/test/native-user-db";
import { createTestDb } from "@/test/test-db";
import { importBackup } from "@/lib/data-backup";
import { importListToDb, type JitenExportFile } from "@/lib/list-transfer";
import type { WrappedUserDb } from "./user-db";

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
    expect(result.failed.map(({ table }) => table)).toEqual(["list_entries"]);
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

it("reports a refusal on a phone without opening the recovery screen", async () => {
  db = createNativeTestDb();
  await expect(db.runAsync(entry("none"))).rejects.toThrow();
  expect(captureException).toHaveBeenCalledOnce();
  expect(notifyDbError).not.toHaveBeenCalled();
});
