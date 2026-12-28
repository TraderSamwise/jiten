/**
 * @vitest-environment jsdom
 *
 * A database an older release wrote, opened by the real providers.
 *
 * `it.fails` marks a fault that exists today. Fixing one turns its test red; drop
 * the `.fails` in the same change.
 */
import React from "react";
import Database from "better-sqlite3";
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { likeOpSqlite } from "@/test/native-user-db";
import { day, fill, insert, oldUserDb, RELEASES, type Platform } from "@/test/old-user-db";
import { connect, createSyncServer } from "@/test/sync-server";
import { setDataOwner } from "./data-owner";
import { sync } from "./sync-engine";
import type { WrappedUserDb } from "./user-db";
import { USER_DB_MIGRATIONS } from "./user-migrations";
import * as native from "./user-provider.native";
import * as web from "./user-provider.web";

const device = vi.hoisted(() => ({ file: null as unknown }));
vi.mock("@op-engineering/op-sqlite", () => ({
  open: () => likeOpSqlite(device.file as Database.Database),
}));
vi.mock("expo-sqlite", () => ({
  openDatabaseAsync: async () => {
    const db = device.file as Database.Database;
    return {
      execAsync: async (sql: string) => void db.exec(sql),
      getAllAsync: async (sql: string, params: unknown[] = []) => db.prepare(sql).all(...params),
      getFirstAsync: async (sql: string, params: unknown[] = []) =>
        db.prepare(sql).get(...params) ?? null,
      runAsync: async (sql: string, params: unknown[] = []) => {
        const statement = db.prepare(sql);
        if (statement.reader) return { changes: statement.all(...params).length };
        return statement.run(...params);
      },
    };
  },
}));
vi.mock("@/components/GlobalErrorHandler", () => ({ notifyDbError: vi.fn() }));
vi.mock("@/components/DbRecoveryScreen", () => ({
  DATABASE_INIT: "Database Init",
  setRecoveryDb: vi.fn(),
  DbRecoveryScreen: () => null,
}));

/** Another window that gives the databases up at once: with none, each open waits 300 ms. */
class OtherWindow {
  onmessage: ((event: { data: unknown }) => void) | null = null;
  postMessage(message: { type: string }) {
    if (message.type === "please-release")
      queueMicrotask(() => this.onmessage?.({ data: { type: "released" } }));
  }
  close() {}
}
vi.stubGlobal("BroadcastChannel", OtherWindow);

const PLATFORMS: Platform[] = ["native", "web"];
const providers = { native, web };
/** Hundreds of launches. */
const SLOW = { timeout: 30_000 };

beforeEach(() => {
  for (const level of ["log", "warn", "error"] as const)
    vi.spyOn(console, level).mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** Launches the app on a database, and ends it again. Null if the database did not open. */
async function launch(
  platform: Platform,
  file: Database.Database,
  whileOpen?: (db: WrappedUserDb) => Promise<void>,
): Promise<WrappedUserDb | null> {
  const { UserDatabaseProvider, useUserDb } = providers[platform];
  // The provider closes its connection, and the file outlives that.
  device.file = new Proxy(file, {
    get(target, key) {
      if (key === "close") return () => {};
      const value = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  file.pragma("foreign_keys = ON");
  const screen: { db: WrappedUserDb | null } = { db: null };
  const Screen = () => {
    const db = useUserDb();
    React.useEffect(() => void (screen.db = db), [db]);
    return null;
  };
  const failed = () =>
    vi.mocked(console.error).mock.calls.some(([first]) => String(first).includes("Init error"));
  vi.mocked(console.error).mockClear();
  const view = render(
    <UserDatabaseProvider userId="local">
      <Screen />
    </UserDatabaseProvider>,
  );
  await vi.waitFor(() => expect(screen.db !== null || failed()).toBe(true), {
    interval: 1,
    timeout: 20_000,
  });
  const opened = screen.db;
  if (opened) await whileOpen?.(opened);
  // What a launch tidies up without waiting for it.
  await new Promise((resolve) => setTimeout(resolve, 1));
  view.unmount();
  return opened;
}

const TABLES = [
  "lists",
  "list_entries",
  "srs_cards",
  "review_logs",
  "books",
  "user_kanji_notes",
  "practice_events",
  "practice_sessions",
  "confusion_pairs",
  "confusion_events",
  "game_scores",
  "furigana_pins",
  "course_progress",
];
type Row = Record<string, unknown>;

const has = (file: Database.Database, table: string) =>
  file.prepare("SELECT 1 FROM sqlite_master WHERE name = ?").get(table) !== undefined;
const contents = (file: Database.Database): Record<string, Row[]> =>
  Object.fromEntries(
    TABLES.filter((table) => has(file, table)).map((table) => [
      table,
      file.prepare(`SELECT * FROM ${table} ORDER BY 1`).all() as Row[],
    ]),
  );
/** Everything that must not depend on how the upgrade went. */
const state = (file: Database.Database) => ({
  rows: contents(file),
  schema: file.prepare("SELECT name, sql FROM sqlite_master ORDER BY name").all(),
  version: file.pragma("user_version", { simple: true }),
  flags: file.prepare("SELECT key FROM app_flags ORDER BY key").pluck().all(),
});

/** What upgrading is meant to change, for the rows `fill` makes. */
function expected(table: string, row: Row, release: number): Row | null {
  const builtIn = String(row.id).startsWith("random") || String(row.id).startsWith("built-in");
  // The release of 2 March 2026 re-seeds the built-in lists, and drops the cards in them.
  if (builtIn && release < 77 && table !== "books") return null;
  if (row.id === "own" && row.is_default) return { ...row, is_default: 0 };
  if (String(row.id) === "random") return { ...row, id: "default-yume-juuya" };
  const level = /^random(\d)$/.exec(String(table === "lists" ? row.id : row.list_id))?.[1];
  if (level)
    return { ...row, [table === "lists" ? "id" : "list_id"]: `default-jlpt-n${level}-kanji` };
  return row;
}

describe.each(PLATFORMS)("a database of an older release on %s", (platform) => {
  it.each(RELEASES)("keeps every row (%i migrations)", async (release) => {
    const file = oldUserDb(release, platform);
    fill(file, release, platform);
    const before = contents(file);
    expect(await launch(platform, file)).not.toBeNull();
    // Found intact by `repairOnce`, rather than let through because the check failed.
    if (platform === "web") expect(file.pragma("application_id", { simple: true })).toBe(75);

    const after = contents(file);
    for (const [table, rows] of Object.entries(before)) {
      const kept = rows.flatMap((row) => expected(table, row, release) ?? []);
      expect(after[table], table).toHaveLength(kept.length);
      expect(after[table], table).toEqual(
        expect.arrayContaining(kept.map((row) => expect.objectContaining(row))),
      );
    }
    expect(file.pragma("user_version", { simple: true })).toBe(USER_DB_MIGRATIONS.length);
    const words = "SELECT entry_id FROM list_entries WHERE list_id = 'mine' ORDER BY position";
    expect(file.prepare(words).pluck().all()).toEqual([1, 2, 3]);
  });

  it("goes on where an upgrade was cut off, at any step", SLOW, async () => {
    await interruptEach(platform, "killed");
  });
});

/**
 * Runs the upgrade once for each statement that writes, stopping it there, and
 * then starts the app again. The result must be that of an upgrade left alone.
 */
async function interruptEach(platform: Platform, how: "killed" | "refused" | "full") {
  for (const release of [57, 87]) {
    const make = () => {
      const file = oldUserDb(release, platform);
      fill(file, release, platform);
      return file;
    };
    const whole = make();
    const { file: counted, writes } = failingAt(whole, Infinity, how);
    await launch(platform, counted);
    const wanted = state(whole);
    expect(writes()).toBeGreaterThan(20);
    for (let step = 0; step < writes(); step++) {
      const file = make();
      await launch(platform, failingAt(file, step, how).file);
      // As the next open does with a transaction the app was killed in.
      if (file.inTransaction) file.exec("ROLLBACK");
      expect(await launch(platform, file), `${release}, step ${step}`).not.toBeNull();
      expect(state(file), `${release}, step ${step}`).toEqual(wanted);
    }
  }
}

const WRITES = /^\s*(PRAGMA user_version =|CREATE|ALTER|INSERT|UPDATE|DELETE)/i;

/** The app is killed at a write; or that write is refused; or it and all that follow are. */
function failingAt(file: Database.Database, step: number, how: "killed" | "refused" | "full") {
  let writes = 0;
  let killed = false;
  const check = (sql: string) => {
    if (killed) throw new Error("killed");
    if (!WRITES.test(sql)) return;
    const reached = how === "full" ? writes >= step : writes === step;
    writes++;
    if (!reached) return;
    killed = how === "killed";
    if (killed) throw new Error("killed");
    throw Object.assign(new Error("database or disk is full"), { code: "SQLITE_FULL" });
  };
  const failing = new Proxy(file, {
    get(target, key) {
      if (key === "exec")
        return (sql: string) => {
          check(sql);
          target.exec(sql);
        };
      if (key === "prepare")
        return (sql: string) => {
          if (killed) throw new Error("killed");
          const statement = target.prepare(sql);
          const run =
            (name: "run" | "all" | "get" | "iterate") =>
            (...params: unknown[]) => {
              check(sql);
              return statement[name](...params);
            };
          const reader = statement.reader;
          return {
            reader,
            run: run("run"),
            all: run("all"),
            get: run("get"),
            iterate: run("iterate"),
          };
        };
      const value = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  return { file: failing, writes: () => writes };
}

describe("a write the database cannot store", () => {
  it.each(PLATFORMS)("on %s, is made up for once there is room", SLOW, (platform) =>
    interruptEach(platform, "full"),
  );

  it("on web, is made up for if it was the only one", SLOW, () => interruptEach("web", "refused"));

  // op-sqlite hides the error, so the step is counted as done and never comes back.
  it.fails("on native, is made up for if it was the only one", () =>
    interruptEach("native", "refused"),
  );
});

it.each(PLATFORMS)("survives an older app being put back, on %s", async (platform) => {
  const file = oldUserDb(87, platform);
  fill(file, 87, platform);
  await launch(platform, file);
  const upgraded = state(file);

  const newer = USER_DB_MIGRATIONS.splice(92);
  try {
    await launch(platform, file, async (db) => {
      await db.runAsync(
        "INSERT INTO list_entries (id, list_id, entry_id, added_at, position) VALUES ('new', 'mine', 4, ?, 3)",
        [day(20)],
      );
    });
  } finally {
    USER_DB_MIGRATIONS.push(...newer);
  }
  expect(await launch(platform, file)).not.toBeNull();
  expect(file.prepare("SELECT position FROM list_entries WHERE id = 'new'").pluck().get()).toBe(3);
  file.exec("DELETE FROM list_entries WHERE id = 'new'");
  expect(state(file)).toEqual(upgraded);
});

// The lists only reach today's app from release 77, and the books from any before it.
describe.each([57, 77])("built-in rows made twice, before they had fixed ids (%i)", (release) => {
  const twice = () => {
    const file = oldUserDb(release);
    const at = { is_default: 1, created_at: day(0), updated_at: day(0) };
    for (const id of ["one", "two"]) {
      insert(file, "lists", { id, name: "RTK Lesson 1", ...at });
      insert(file, "books", { id, title: "夢十夜", ...at });
    }
    return file;
  };

  it("open on native", async () => {
    expect(await launch("native", twice())).not.toBeNull();
  });

  it("open on web", async () => {
    expect(await launch("web", twice())).not.toBeNull();
  });
});

it("ranks a long list in one pass", SLOW, async () => {
  const file = oldUserDb(87);
  insert(file, "lists", { id: "long", name: "x", created_at: day(0), updated_at: day(0) });
  const add = file.prepare(
    "INSERT INTO list_entries (id, list_id, entry_id, added_at) VALUES (?, 'long', ?, ?)",
  );
  file.transaction(() => {
    for (let i = 0; i < 20_000; i++) add.run(`${(i * 7919) % 20_000}`, i, day(1));
  })();
  const start = performance.now();
  await launch("native", file);
  // Counting the entries before each one took 44 seconds here.
  expect(performance.now() - start).toBeLessThan(5_000);
  const moved = "SELECT COUNT(*) FROM list_entries WHERE position <> entry_id";
  expect(file.prepare(moved).pluck().get()).toBe(0);
});

it("does not undo what other devices did while this one was away", async () => {
  const server = createSyncServer();
  const phone = oldUserDb(87);
  const tablet = oldUserDb(87);
  for (const file of [phone, tablet]) {
    insert(file, "lists", { id: "mine", name: "x", created_at: day(0), updated_at: day(0) });
    for (const [i, id] of ["kept", "removed"].entries())
      insert(file, "list_entries", {
        id,
        list_id: "mine",
        entry_id: i + 1,
        added_at: day(1),
        updated_at: day(1),
      });
  }
  const syncs = async (db: WrappedUserDb) => {
    await setDataOwner(db, "me");
    expect(await sync(db, connect(server), { userId: "me" })).toMatchObject({ ok: true });
  };
  await launch("native", phone, syncs);
  await launch("native", phone, async (db) => {
    const at = day(100);
    await db.runAsync(
      "UPDATE list_entries SET deleted_at = ?, updated_at = ? WHERE id = 'removed'",
      [at, at],
    );
    // Its cursor is today's, and this edit is meant to be later than its last sync.
    await db.runAsync("UPDATE sync_meta SET value = '' WHERE key = 'last_pushed_at'");
    await syncs(db);
  });

  await launch("native", tablet, syncs);
  const left = "SELECT id FROM list_entries WHERE deleted_at IS NULL";
  expect(server.prepare(left).pluck().all()).toEqual(["kept"]);
  expect(tablet.prepare(left).pluck().all()).toEqual(["kept"]);
});
