/**
 * What becomes of a transaction that fails, and of what the app saves meanwhile, on
 * both platforms. The faults are SQLite's own, under the wrapper: on a phone the
 * driver says nothing of them.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type Database from "better-sqlite3";
import { createNativeTestDb } from "@/test/native-user-db";
import { connect, createSyncServer } from "@/test/sync-server";
import { createMigratedDb, createTestDb } from "@/test/test-db";
import { importListToDb, type JitenExportFile } from "@/lib/list-transfer";
import { changeDataOwner, getDataOwner, setDataOwner } from "./data-owner";
import { sync } from "./sync-engine";
import { wipeAccountData } from "./sync-helpers";
import type { WrappedUserDb } from "./user-db";

vi.mock("@/components/GlobalErrorHandler", () => ({ notifyDbError: vi.fn() }));
vi.mock("@/lib/sentry", () => ({ captureException: vi.fn(), captureMessage: vi.fn() }));

const T = "2026-01-01T00:00:00.000Z";
const SAVE = "INSERT INTO app_flags (key, value) VALUES ('mine', 'saved')";

/** Called before each statement. What it throws is what the statement fails with. */
type Fault = (sql: string, raw: Database.Database) => void;
let raw: Database.Database;
let db: WrappedUserDb;
let server: Database.Database;
let fault: Fault | null;

/** As SQLite does when it finds no room: the transaction is gone, too. */
function diskFull(): never {
  if (raw.inTransaction) raw.exec("ROLLBACK");
  throw Object.assign(new Error("database or disk is full"), { code: "SQLITE_FULL" });
}

function withFaults(target: Database.Database): Database.Database {
  const call =
    (statement: any, name: string, sql: string) =>
    (...args: any[]) => {
      if (sql !== "SELECT changes() AS changes") fault?.(sql, target);
      return statement[name](...args);
    };
  return new Proxy(target, {
    get(_, name) {
      if (name !== "prepare")
        return Reflect.get(target, name).bind?.(target) ?? Reflect.get(target, name);
      return (sql: string) => {
        const statement: any = target.prepare(sql);
        return {
          reader: statement.reader,
          run: call(statement, "run", sql),
          all: call(statement, "all", sql),
          get: call(statement, "get", sql),
          iterate: call(statement, "iterate", sql),
        };
      };
    },
  });
}

const rows = (sql: string) => raw.prepare(sql).all() as Record<string, unknown>[];
const count = (from: string) => rows(`SELECT COUNT(*) AS n FROM ${from}`)[0].n;
const syncNow = () => sync(db, connect(server), { userId: "me" });

/** Do `then` before the statement of that number to match. */
function at(match: RegExp, number: number, then: () => void): Fault {
  let seen = 0;
  return (sql) => {
    if (match.test(sql) && ++seen === number) then();
  };
}
const both =
  (...faults: Fault[]): Fault =>
  (sql, target) =>
    faults.forEach((f) => f(sql, target));

/** The app saves something in the middle, and is told how that went. */
function userSaves(match: RegExp, number = 3) {
  let saving: Promise<unknown> | undefined;
  return {
    fault: at(match, number, () => (saving = db.runAsync(SAVE).then(() => "saved", String))),
    outcome: async () => [await saving, count("app_flags WHERE key = 'mine'")],
  };
}

const list: JitenExportFile = {
  format: "jiten-list-v1",
  list: { name: "shared", description: null, flashcardMode: "srs" },
  entries: Array.from({ length: 10 }, (_, i) => ({ entryId: i, addedAt: T })),
} as unknown as JitenExportFile;

describe.each([
  ["web", createTestDb],
  ["native", createNativeTestDb],
])("on %s", (_, open) => {
  beforeEach(async () => {
    for (const level of ["log", "warn", "error"] as const)
      vi.spyOn(console, level).mockImplementation(() => {});
    server = createSyncServer();
    fault = null;
    raw = createMigratedDb();
    db = open(withFaults(raw));
    await setDataOwner(db, "me");
    // Both sides know each other, and then another device adds this.
    expect((await syncNow()).ok).toBe(true);
    for (let i = 0; i < 10; i++) {
      server.exec(
        `INSERT INTO user_kanji_notes (literal, mnemonic, updated_at) VALUES ('k${i}', 'm', '${T}')`,
      );
      server.exec(`INSERT INTO practice_sessions (id, session_id, practice_mode, started_at, duration_ms, total_items, correct_count)
        VALUES ('s${i}', 's${i}', 'typing', '${T}', 1000, 1, 1)`);
    }
    server.exec("INSERT OR REPLACE INTO sync_meta (key, value) VALUES ('push_version', '7')");
  });
  afterEach(() => {
    vi.restoreAllMocks();
    raw.close();
    server.close();
  });
  const NOTE = /INTO user_kanji_notes/;
  const SESSION = /INTO practice_sessions/;

  it.each([
    ["at a row", NOTE, 5],
    ["at the commit", /^COMMIT/, 1],
  ])("keeps a save made during a sync page that fails %s", async (_, match, number) => {
    const save = userSaves(NOTE);
    fault = both(save.fault, at(match, number, diskFull));
    const result = await syncNow();
    expect(await save.outcome()).toEqual(["saved", 1]);
    expect(result.ok).toBe(false);
  });

  it.each([
    ["at a row", NOTE, 5],
    ["at the commit", /^COMMIT/, 1],
    ["at a session", SESSION, 5],
    ["at the sessions' commit", /^COMMIT/, 2],
  ])(
    "takes the rest of a sync page that failed %s with the next sync",
    async (_, match, number) => {
      fault = at(match, number, diskFull);
      const first = await syncNow();
      fault = null;
      const next = await syncNow();
      expect([count("user_kanji_notes"), count("practice_sessions")]).toEqual([10, 10]);
      expect([first.ok, next.ok]).toEqual([false, true]);
    },
  );

  it("has a save wait for a part of a large page only", async () => {
    for (let i = 0; i < 1000; i++)
      server.exec(
        `INSERT INTO user_kanji_notes (literal, mnemonic, updated_at) VALUES ('n${i}', 'm', '${T}')`,
      );
    let written = 0;
    let writtenWhenSaved = 0;
    const save = at(NOTE, 1, () => {
      void db.runAsync(SAVE).then(() => (writtenWhenSaved = written));
    });
    fault = both(save, (sql) => void (NOTE.test(sql) && written++));
    expect((await syncNow()).ok).toBe(true);
    expect(written).toBe(1010);
    expect(writtenWhenSaved).toBeGreaterThan(0);
    expect(writtenWhenSaved).toBeLessThan(300);
  });

  describe("with 1,000 cards for one list", () => {
    const CARD = /INTO srs_cards/;
    const LIST = `INSERT INTO lists (id, name, is_default, created_at, updated_at)
      VALUES ('default-x', 'x', 1, '${T}', '${T}')`;
    beforeEach(() => {
      server.pragma("foreign_keys = OFF");
      for (let i = 0; i < 1000; i++)
        server.exec(`INSERT INTO srs_cards (id, list_id, entry_id, due, stability, difficulty,
            elapsed_days, scheduled_days, reps, lapses, state, created_at, updated_at)
          VALUES ('c${i}', 'default-x', ${i}, '', 0, 0, 0, 0, 1, 0, 0, '${T}', '${T}')`);
    });

    it("takes them all if the list goes and comes back meanwhile", async () => {
      await db.runAsync(LIST);
      let remaking: Promise<unknown> | undefined;
      fault = at(CARD, 50, () => {
        remaking = (async () => {
          await db.runAsync("DELETE FROM lists");
          for (let i = 0; i < 20; i++) await db.getAllAsync("SELECT 1");
          await db.runAsync(LIST);
        })();
      });
      const result = await syncNow();
      await remaking;
      // Those written before the list went keep their place without one, or go with it.
      expect(result.ok).toBe(true);
      expect(count("srs_cards")).toBeGreaterThanOrEqual(800);
    });

    it.each([
      ["at a row", CARD, 5],
      ["at the commit", /^COMMIT/, 1],
    ])("looks for parents again after a failure %s", async (_, match, number) => {
      fault = at(match, number, diskFull);
      const result = await syncNow();
      fault = null;
      expect(result.ok).toBe(false);
      expect(raw.pragma("foreign_keys", { simple: true })).toBe(1);
    });
  });

  it("does not pass over sessions for which there was no room", async () => {
    fault = (sql) => {
      if (SESSION.test(sql)) diskFull();
    };
    const first = await syncNow();
    fault = null;
    await syncNow();
    expect([first.ok, count("practice_sessions")]).toEqual([false, 10]);
  });

  it.each([
    ["at a row", /INTO list_entries/, 5],
    ["at the commit", /^COMMIT/, 1],
  ])(
    "keeps a save made during a list import that fails %s, and says so",
    async (_, match, number) => {
      const save = userSaves(/INTO list_entries/);
      fault = both(save.fault, at(match, number, diskFull));
      const result = await importListToDb(db, list, false).then(
        () => "imported",
        () => "failed",
      );
      expect(await save.outcome()).toEqual(["saved", 1]);
      expect([result, count("lists"), count("list_entries")]).toEqual(["failed", 0, 0]);
    },
  );

  it("changes the account wholly or not at all, whatever a screen reads meanwhile", async () => {
    for (const id of ["a", "b"])
      await db.runAsync(
        "INSERT INTO lists (id, name, created_at, updated_at) VALUES (?, 'n', ?, ?)",
        [id, T, T],
      );
    await db.runAsync(
      "INSERT INTO books (id, title, created_at, updated_at) VALUES ('b', 'b', ?, ?)",
      [T, T],
    );
    const SCREEN = "SELECT COUNT(*) FROM books";
    let reading: Promise<unknown> | undefined;
    fault = both(
      at(/^DELETE FROM books/, 1, () => (reading = db.getAllAsync(SCREEN).catch(() => {}))),
      (sql) => {
        if (sql === SCREEN && raw.inTransaction) diskFull();
      },
    );
    const result = await changeDataOwner(db, "next", wipeAccountData).then(
      () => "done",
      () => "failed",
    );
    await reading;
    fault = null;
    const owner = await getDataOwner(db);
    const left = [count("lists"), count("books")];
    expect([[result, owner, ...left]]).toEqual(
      result === "done" ? [["done", "next", 0, 0]] : [["failed", "me", 2, 1]],
    );
  });
});
