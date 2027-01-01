/**
 * @vitest-environment jsdom
 *
 * A database an older release wrote, opened by the real providers.
 */
import React from "react";
import Database from "better-sqlite3";
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { likeOpSqlite } from "@/test/native-user-db";
import { card, day, fill, insert, oldUserDb, RELEASES, type Platform } from "@/test/old-user-db";
import { connect, createSyncServer } from "@/test/sync-server";
import { seedDefaultListsIfNeeded } from "@/lib/seed-default-lists";
import { setDataOwner } from "./data-owner";
import { moveCardsInCloud } from "./moved-cards";
import { sync } from "./sync-engine";
import { resetLocalUserData } from "./sync-helpers";
import { shifted } from "./sync-local";
import { hasUnsentChanges, queueUnsentChanges } from "./unsent-changes";
import type { WrappedUserDb } from "./user-db";
import * as migrations from "./migrate-native";
import { isForSpeed, partAddedBy, USER_DB_MIGRATIONS } from "./user-migrations";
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
vi.mock("expo-file-system");
vi.mock("expo-file-system/legacy");
vi.mock("@/components/CoverApp", () => ({ CoverApp: ({ children }: any) => children }));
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
  indexes: file
    .prepare("SELECT name, sql FROM sqlite_master WHERE type = 'index' ORDER BY name")
    .all(),
  triggers: file
    .prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' ORDER BY name")
    .all(),
  // By name, as a column that was made up for comes last.
  columns: file
    .prepare(
      `SELECT t.name AS "table", c.name, c.type, c."notnull", c.dflt_value, c.pk
       FROM sqlite_master t, pragma_table_info(t.name) c WHERE t.type = 'table' ORDER BY 1, 2`,
    )
    .all(),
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
  if (level) {
    const fixed = {
      ...row,
      [table === "lists" ? "id" : "list_id"]: `default-jlpt-n${level}-kanji`,
    };
    // The cloud has to hear of a card that moves.
    return table === "srs_cards"
      ? { ...fixed, updated_at: shifted(`${row.updated_at}`, 5) }
      : fixed;
  }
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
  // The first of them can still have a list of the user's marked as built in.
  for (const release of [36, 57, 87]) {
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

/** Fails as it runs, and not before. */
const REFUSED = "UPDATE never SET x = -1";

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
  it("on native, is made up for if it was the only one", SLOW, () =>
    interruptEach("native", "refused"),
  );
});

describe("an index that cannot be made or dropped", () => {
  const refuse = (file: Database.Database, what: RegExp) =>
    new Proxy(file, {
      get(target, key) {
        const value = Reflect.get(target, key, target);
        if (key !== "exec" && key !== "prepare")
          return typeof value === "function" ? value.bind(target) : value;
        return (sql: string) => {
          if (what.test(sql)) throw new Error("database disk image is malformed");
          return value.call(target, sql);
        };
      },
    });

  it.each(PLATFORMS)(
    "does not keep the app from opening on %s, and is dropped later",
    async (platform) => {
      const file = oldUserDb(87, platform);
      fill(file, 87, platform);
      const old = ["idx_list_entries_list", "idx_review_logs_card"];
      // As the builds before made them.
      file.exec(`CREATE INDEX IF NOT EXISTS idx_list_entries_list ON list_entries(list_id);
        CREATE INDEX IF NOT EXISTS idx_review_logs_card ON review_logs(card_id)`);
      const refusing = refuse(file, /^\s*DROP INDEX/i);
      for (let i = 0; i < 2; i++) expect(await launch(platform, refusing)).not.toBeNull();
      expect(old.map((name) => has(file, name))).toEqual([true, true]);
      expect(file.pragma("user_version", { simple: true })).toBe(USER_DB_MIGRATIONS.length);
      expect(await launch(platform, file)).not.toBeNull();
      expect(old.map((name) => has(file, name))).toEqual([false, false]);
    },
  );

  it.each(PLATFORMS)(
    "does not keep the app from opening on %s, and is made later",
    async (platform) => {
      const file = oldUserDb(87, platform);
      fill(file, 87, platform);
      const refusing = refuse(file, /^\s*CREATE[^]*idx_books_library/i);
      for (let i = 0; i < 2; i++) expect(await launch(platform, refusing)).not.toBeNull();
      expect(has(file, "idx_books_library")).toBe(false);
      expect(await launch(platform, file)).not.toBeNull();
      expect(has(file, "idx_books_library")).toBe(true);
    },
  );

  it.each(PLATFORMS)(
    "does not keep the app from opening on %s without any room",
    async (platform) => {
      // Only for what makes it faster: a new column needs room, and the app needs the column.
      const step = USER_DB_MIGRATIONS.findLastIndex((sql) => !isForSpeed(sql)) + 1;
      expect(step).toBeLessThan(USER_DB_MIGRATIONS.length);
      const file = oldUserDb(step, platform);
      fill(file, step, platform);
      // All else that a launch writes once was written by the release before.
      await launch(platform, file);
      file.exec(`DROP INDEX idx_books_library;
        CREATE INDEX idx_list_entries_list ON list_entries(list_id)`);
      file.pragma(`user_version = ${step}`);
      for (let i = 0; i < 2; i++)
        expect(await launch(platform, failingAt(file, 0, "full").file)).not.toBeNull();
      expect(await launch(platform, file)).not.toBeNull();
      expect(has(file, "idx_books_library")).toBe(true);
      expect(has(file, "idx_list_entries_list")).toBe(false);
      expect(file.pragma("user_version", { simple: true })).toBe(USER_DB_MIGRATIONS.length);
    },
  );
});

describe("a step that an earlier release skipped on native", () => {
  const upgraded = () => {
    const file = oldUserDb(USER_DB_MIGRATIONS.length);
    fill(file, USER_DB_MIGRATIONS.length);
    return file;
  };
  const parts = USER_DB_MIGRATIONS.flatMap((sql) => partAddedBy(sql) ?? []);
  const drop = (file: Database.Database, part: string) => {
    const [table, column] = part.split(".");
    if (column) file.exec(`ALTER TABLE ${table} DROP COLUMN ${column}`);
    else if (part.startsWith("idx_")) file.exec(`DROP INDEX ${part}`);
    else if (part.endsWith("_after_future_date")) file.exec(`DROP TRIGGER ${part}`);
    else file.exec(`DROP TABLE ${part}`);
  };

  it("is made up for, whichever table, column, index or trigger it was to add", SLOW, async () => {
    const whole = upgraded();
    await launch("native", whole);
    const { columns, indexes, triggers } = state(whole);
    let dropped = 0;
    for (const part of parts) {
      const file = upgraded();
      try {
        drop(file, part);
      } catch {
        // Another part needs it, so an upgrade without it did not get through.
        continue;
      }
      dropped++;
      expect(await launch("native", file), part).not.toBeNull();
      expect(state(file), part).toMatchObject({ columns, indexes, triggers });
    }
    expect(dropped).toBeGreaterThan(68);
  });

  it("takes the values of a column it lacked from the cloud", async () => {
    const server = createSyncServer();
    const syncs = async (db: WrappedUserDb) => {
      await setDataOwner(db, "me");
      expect(await sync(db, connect(server), { userId: "me" })).toMatchObject({ ok: true });
    };
    const tablet = upgraded();
    await launch("native", tablet, async (db) => {
      await db.runAsync("UPDATE lists SET new_per_session = 40 WHERE id = 'mine'");
      await syncs(db);
    });

    const phone = upgraded();
    drop(phone, "lists.new_per_session");
    // As it was before this release, which adds the column as it opens.
    const older = vi.spyOn(migrations, "migrateNative").mockResolvedValue(true);
    await launch("native", phone, syncs);
    older.mockRestore();
    expect(parts).toContain("lists.new_per_session");
    expect(phone.prepare("SELECT * FROM lists").get()).not.toHaveProperty("new_per_session");

    await launch("native", phone, syncs);
    const kept = "SELECT new_per_session FROM lists WHERE id = 'mine'";
    expect(phone.prepare(kept).pluck().get()).toBe(40);
    expect(server.prepare(kept).pluck().get()).toBe(40);
  });

  it("dates what it left without a date, once, and has it sent", async () => {
    const server = createSyncServer();
    const syncs = async (db: WrappedUserDb) => {
      await setDataOwner(db, "me");
      expect(await sync(db, connect(server), { userId: "me" })).toMatchObject({ ok: true });
    };
    const [WORDS, PAIRS] = ["list_entries WHERE list_id = 'mine'", "confusion_pairs"];
    const dates = (db: Database.Database, from: string) =>
      db.prepare(`SELECT updated_at FROM ${from}`).pluck().all();
    const undate = () =>
      file.exec(`UPDATE list_entries SET updated_at = NULL, position = NULL WHERE list_id = 'mine';
        UPDATE confusion_pairs SET updated_at = NULL`);

    const file = upgraded();
    undate();
    const older = vi.spyOn(migrations, "migrateNative").mockResolvedValue(true);
    for (let i = 0; i < 2; i++) await launch("native", file, syncs);
    older.mockRestore();
    expect([dates(server, WORDS), dates(server, PAIRS)]).toEqual([[], []]);

    await launch("native", file, syncs);
    for (const db of [file, server]) {
      expect(dates(db, WORDS)).toEqual([day(1), day(1), day(1)]);
      expect(dates(db, PAIRS)).toEqual([day(3)]);
    }
    // No list lacks places only because a step was skipped.
    const placed = "SELECT COUNT(position) FROM list_entries WHERE list_id = 'mine'";
    expect(file.prepare(placed).pluck().get()).toBe(0);

    undate();
    await launch("native", file);
    expect(dates(file, PAIRS)).toEqual([null]);
  });

  it("does not keep the app from opening if a newer release did away with it", async () => {
    const file = upgraded();
    file.exec(`DROP INDEX idx_confusion_pairs_unique;
      ALTER TABLE confusion_pairs DROP COLUMN confusion_type`);
    file.pragma("user_version = 1000");
    expect(await launch("native", file)).not.toBeNull();
    expect(file.pragma("user_version", { simple: true })).toBe(1000);
  });
});

describe("a step that is refused at every launch, on native", () => {
  const refuseAll = (file: Database.Database, refused: RegExp) => {
    return new Proxy(file, {
      get(target, key) {
        if (key === "prepare")
          return (sql: string) => target.prepare(refused.test(sql) ? REFUSED : sql);
        const value = Reflect.get(target, key, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  };

  // Releases before 77 marked a list of the user's as built in if it was named like one.
  it.each([36, 57, 76])(
    "costs the user nothing, whatever they do meanwhile (%i)",
    async (release) => {
      const dictionary = {
        getAllAsync: async () => [{ literal: "日", id: 1 }],
        getFirstAsync: async () => null,
      } as unknown as Parameters<typeof seedDefaultListsIfNeeded>[1];

      for (const refused of [
        /UPDATE lists SET configured = 1/,
        /UPDATE lists SET is_default = 0/,
        /UPDATE list_entries SET updated_at = added_at/,
      ]) {
        const server = createSyncServer();
        const uses = async (db: WrappedUserDb) => {
          await seedDefaultListsIfNeeded(db, dictionary);
          await setDataOwner(db, "me");
          await queueUnsentChanges(db, connect(server));
          expect(await sync(db, connect(server), { userId: "me" })).toMatchObject({ ok: true });
        };
        const file = oldUserDb(release);
        fill(file, release);
        file.exec("CREATE TABLE never (x CHECK (x > 0)); INSERT INTO never VALUES (1)");
        const opened = await launch("native", refuseAll(file, refused), async (db) => {
          await uses(db);
          expect(await hasUnsentChanges(db)).toBe(true);
          // A lesson of the course, which makes its built-in list.
          const at = { created_at: day(20), updated_at: day(20) };
          const id = "default-rtk-lesson-1";
          insert(file, "lists", { id, name: "RTK Lesson 1", is_default: 1, ...at });
          insert(file, "srs_cards", { ...card("lesson", id), ...at });
          await expect(resetLocalUserData(db)).rejects.toThrow("Restart the app");
        });
        expect(opened).not.toBeNull();
        expect(file.pragma("user_version", { simple: true })).toBeLessThan(
          USER_DB_MIGRATIONS.length,
        );

        for (let i = 0; i < 2; i++) expect(await launch("native", file, uses)).not.toBeNull();
        expect(file.pragma("user_version", { simple: true })).toBe(USER_DB_MIGRATIONS.length);
        for (const db of [file, server]) {
          const count = (from: string) => db.prepare(`SELECT COUNT(*) FROM ${from}`).pluck().get();
          expect(count("lists WHERE id IN ('mine', 'own') AND is_default = 0")).toBe(2);
          expect(count("list_entries WHERE list_id IN ('mine', 'own')"), String(refused)).toBe(4);
          expect(count("srs_cards WHERE list_id = 'own'")).toBe(1);
          expect(count("srs_cards WHERE id = 'lesson' AND deleted_at IS NULL")).toBe(1);
          expect(count("confusion_pairs")).toBe(release > 36 ? 1 : 0);
        }
        const made = "SELECT COUNT(*) FROM lists WHERE id = 'default-jlpt-n5-words'";
        expect(file.prepare(made).pluck().get()).toBe(1);
      }
    },
  );

  it("lets no card move to a built-in list from the user's own, but from an old one after it", async () => {
    const server = createSyncServer();
    const syncs = async (db: WrappedUserDb) => {
      await setDataOwner(db, "me");
      expect(await sync(db, connect(server), { userId: "me" })).toMatchObject({ ok: true });
    };
    await launch("native", oldUserDb(57), syncs);
    // The builds of 7 March 2026 sent lists marked as built in, whoever had made them.
    const at = { is_default: 1, created_at: day(0), updated_at: day(2) };
    insert(server, "lists", { id: "own", name: "JLPT N5 Words", ...at, created_at: day(1) });
    for (const n of [5, 4])
      insert(server, "lists", { id: `random${n}`, name: `JLPT N${n} Kanji`, ...at });
    insert(server, "srs_cards", card("theirs", "random5"));

    const file = oldUserDb(57);
    fill(file, 57);
    file.exec("CREATE TABLE never (x CHECK (x > 0)); INSERT INTO never VALUES (1)");
    const listsOf = (db: Database.Database) =>
      db
        .prepare("SELECT list_id FROM srs_cards WHERE id IN ('own-card', 'theirs') ORDER BY id")
        .pluck()
        .all();
    await launch("native", refuseAll(file, /UPDATE lists SET is_default = 0/), syncs);
    for (const db of [file, server]) expect(listsOf(db)).toEqual(["own", "random5"]);
    // Now the old built-in lists go, and with them what their ids stood for here.
    for (let i = 0; i < 2; i++) await launch("native", file, syncs);
    for (const db of [file, server]) expect(listsOf(db)).toEqual(["own", "default-jlpt-n5-kanji"]);
  });

  it("does not hold up the others, if it is an index", async () => {
    const file = oldUserDb(87);
    fill(file, 87);
    file.exec(`DROP INDEX idx_confusion_pairs_unique;
      UPDATE confusion_pairs SET kanji_literal_a = '日', kanji_literal_b = '月';
      INSERT INTO confusion_pairs SELECT 'again', entry_id_a, kanji_literal_a, entry_id_b,
        kanji_literal_b, confusion_type, confusion_count, last_confused_at, created_at, updated_at,
        deleted_at FROM confusion_pairs`);
    for (let i = 0; i < 2; i++) expect(await launch("native", file)).not.toBeNull();
    expect(file.pragma("user_version", { simple: true })).toBe(USER_DB_MIGRATIONS.length);
    expect(file.prepare("SELECT COUNT(*) FROM confusion_pairs").pluck().get()).toBe(2);
  });
});

it.each([0, ...RELEASES])(
  "moves cards out of old lists in a cloud that no sync has readied (%i migrations)",
  async (release) => {
    // An empty cloud, or one that was last written by that release.
    const server = createSyncServer();
    for (const sql of USER_DB_MIGRATIONS.slice(0, release)) server.exec(sql);
    if (release > 0) {
      const at = { is_default: 1, created_at: day(0), updated_at: day(0) };
      insert(server, "lists", { id: "old", name: "JLPT N5 Kanji", ...at });
      insert(server, "lists", { id: "old too", name: "JLPT N4 Kanji", ...at });
      insert(server, "srs_cards", card("a", "old"));
    }
    const isMarked = server
      .prepare("SELECT 1 FROM pragma_table_info('lists') WHERE name = 'is_default'")
      .get();
    const file = oldUserDb(USER_DB_MIGRATIONS.length);
    await launch("web", file, (db) => moveCardsInCloud(db, connect(server)));
    const lists = server.prepare("SELECT list_id FROM srs_cards").pluck().all();
    expect(lists).toEqual(release === 0 ? [] : [isMarked ? "default-jlpt-n5-kanji" : "old"]);
  },
);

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
