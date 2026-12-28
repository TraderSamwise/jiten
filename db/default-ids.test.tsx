/**
 * @vitest-environment jsdom
 *
 * Databases from before built-in lists and the starter book had fixed ids, opened by
 * the real providers.
 */
import React from "react";
import type Database from "better-sqlite3";
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { seedDefaultBookIfNeeded } from "@/lib/seed-default-lists";
import { likeOpSqlite } from "@/test/native-user-db";
import { connect, createSyncServer } from "@/test/sync-server";
import { createMigratedDb } from "@/test/test-db";
import { sync } from "./sync-engine";
import type { WrappedUserDb } from "./user-db";
import * as native from "./user-provider.native";
import * as web from "./user-provider.web";

const mocks = vi.hoisted(() => ({ file: null as unknown, notifyDbError: vi.fn() }));
vi.mock("@op-engineering/op-sqlite", () => ({
  open: () => ({ ...likeOpSqlite(mocks.file as Database.Database), close: () => {} }),
}));
vi.mock("expo-sqlite", () => ({
  openDatabaseAsync: async () => {
    const db = mocks.file as Database.Database;
    return {
      execAsync: async (sql: string) => void db.exec(sql),
      getAllAsync: async (sql: string, params: unknown[] = []) => db.prepare(sql).all(...params),
      getFirstAsync: async (sql: string, params: unknown[] = []) =>
        db.prepare(sql).get(...params) ?? null,
      runAsync: async (sql: string, params: unknown[] = []) => db.prepare(sql).run(...params),
    };
  },
}));
vi.mock("@/components/GlobalErrorHandler", () => ({ notifyDbError: mocks.notifyDbError }));
vi.mock("@/components/DbRecoveryScreen", () => ({
  setRecoveryDb: vi.fn(),
  DbRecoveryScreen: () => null,
}));

beforeEach(() => {
  for (const level of ["log", "warn", "error"] as const)
    vi.spyOn(console, level).mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

const day = (n: number) => new Date(Date.UTC(2026, 2, n)).toISOString();
const WORDS = "default-jlpt-n5-words";
const STARTER = "default-yume-juuya";

function oldDb(): Database.Database {
  const file = createMigratedDb();
  file.pragma("user_version = 1000");
  return file;
}

type Row = Record<string, string | number | null>;
function insert(file: Database.Database, table: string, row: Row) {
  const names = Object.keys(row);
  file
    .prepare(`INSERT INTO ${table} (${names}) VALUES (${names.map((name) => `@${name}`)})`)
    .run(row);
}
const addList = (file: Database.Database, id: string, updated: number, more: Row = {}) =>
  insert(file, "lists", {
    ...{ id, name: "JLPT N5 Words", is_default: 1, created_at: day(1), updated_at: day(updated) },
    ...more,
  });
const addWord = (file: Database.Database, listId: string, entryId: number, position: number) =>
  insert(file, "list_entries", {
    ...{ id: `${listId}-${entryId}`, list_id: listId, entry_id: entryId, position },
    ...{ added_at: day(1), updated_at: day(1) },
  });
const addCard = (file: Database.Database, id: string, listId: string, reps: number) =>
  insert(file, "srs_cards", {
    ...{ id, entry_id: 1, list_id: listId, due: day(1), stability: 0, difficulty: 0 },
    ...{ elapsed_days: 0, scheduled_days: 0, reps, lapses: 0, state: 0 },
    ...{ created_at: day(1), updated_at: day(1) },
  });
const addBook = (file: Database.Database, id: string, updated: number, more: Row = {}) =>
  insert(file, "books", {
    ...{ id, title: "夢十夜", is_default: 1, raw_content: "text" },
    ...{ created_at: day(1), updated_at: day(updated), ...more },
  });

const TABLES = ["lists", "list_entries", "srs_cards", "review_logs", "books", "app_flags"];
const contents = (file: Database.Database) =>
  TABLES.map((table) => file.prepare(`SELECT * FROM ${table} ORDER BY 1`).all());
const live = (file: Database.Database, table: string, columns = "id") =>
  file
    .prepare(`SELECT ${columns} FROM ${table} WHERE deleted_at IS NULL ORDER BY id`)
    .raw()
    .all()
    .map((row) => (row as unknown[]).join(" "));

describe.each([
  ["native", native],
  ["web", web],
])("on %s", (_platform, { UserDatabaseProvider, useUserDb }) => {
  /** Null if the database did not open. */
  async function launch(
    file: Database.Database,
    whileOpen?: (db: WrappedUserDb) => Promise<unknown>,
  ): Promise<WrappedUserDb | null> {
    mocks.file = file;
    file.pragma("foreign_keys = ON");
    vi.mocked(console.error).mockClear();
    const screen: { db: WrappedUserDb | null } = { db: null };
    const Screen = () => {
      const db = useUserDb();
      React.useEffect(() => void (screen.db = db), [db]);
      return null;
    };
    const view = render(
      <UserDatabaseProvider userId="local">
        <Screen />
      </UserDatabaseProvider>,
    );
    const failed = () =>
      vi.mocked(console.error).mock.calls.some(([first]) => String(first).includes("Init error"));
    await vi.waitFor(() => expect(screen.db !== null || failed()).toBe(true), 5000);
    const opened = screen.db;
    if (opened) await whileOpen?.(opened);
    view.unmount();
    return opened;
  }

  it("opens with two starter books, and keeps the one that was read", async () => {
    const file = oldDb();
    addBook(file, "one", 5);
    addBook(file, "two", 3, { char_offset: 40 });
    expect(await launch(file)).not.toBeNull();
    expect(live(file, "books", "id, char_offset, is_default")).toEqual([`${STARTER} 40 1`]);

    const before = contents(file);
    expect(await launch(file)).not.toBeNull();
    expect(contents(file)).toEqual(before);
  });

  it("keeps both places if both starter books were read", async () => {
    const file = oldDb();
    addBook(file, "one", 5, { char_offset: 10 });
    addBook(file, "two", 3, { scroll_position: 0.5 });
    expect(await launch(file)).not.toBeNull();
    expect(live(file, "books", "id, char_offset, scroll_position, is_default")).toEqual([
      `${STARTER} 10 0 1`,
      "two 0 0.5 0",
    ]);
  });

  it("does not delete the starter book of a user who deleted its double", async () => {
    const file = oldDb();
    addBook(file, "one", 9, { char_offset: 40, deleted_at: day(9) });
    addBook(file, "two", 3);
    expect(await launch(file)).not.toBeNull();
    expect(live(file, "books")).toEqual([STARTER]);
    expect(file.prepare("SELECT deleted_at FROM books WHERE id = 'one'").pluck().get()).toBe(
      day(9),
    );
  });

  it("opens with two built-in lists of one name, and makes them one", async () => {
    const file = oldDb();
    addList(file, "one", 3);
    addList(file, "two", 5, { study_position: 2 });
    for (const list of ["one", "two"]) for (const word of [1, 2]) addWord(file, list, word, word);
    addWord(file, "one", 3, 3);
    addCard(file, "studied", "one", 4);
    addCard(file, "new", "two", 0);
    expect(await launch(file)).not.toBeNull();

    expect(live(file, "lists", "id, study_position")).toEqual([`${WORDS} 2`]);
    expect(live(file, "list_entries", "list_id, entry_id")).toEqual([
      `${WORDS} 1`,
      `${WORDS} 2`,
      `${WORDS} 3`,
    ]);
    expect(live(file, "srs_cards", "id, list_id")).toEqual([`studied ${WORDS}`]);
    expect(file.pragma("foreign_key_check")).toEqual([]);

    const before = contents(file);
    expect(await launch(file)).not.toBeNull();
    expect(contents(file)).toEqual(before);
  });

  // The web app stopped after it had moved the second list's words, at every launch.
  it("opens a database that an earlier launch left half done", async () => {
    const file = oldDb();
    addList(file, WORDS, 3);
    addList(file, "two", 5, { study_position: 2 });
    for (const word of [1, 2]) {
      addWord(file, WORDS, word, word);
      insert(file, "list_entries", {
        ...{ id: `two-${word}`, list_id: WORDS, entry_id: word, position: word + 2 },
        ...{ added_at: day(1), updated_at: day(1) },
      });
    }
    addBook(file, STARTER, 3);
    addBook(file, "two", 5, { char_offset: 40 });
    expect(await launch(file)).not.toBeNull();

    expect(live(file, "lists", "id, study_position")).toEqual([`${WORDS} 2`]);
    expect(live(file, "list_entries", "entry_id, position")).toEqual(["1 1", "2 2"]);
    expect(live(file, "books", "id, char_offset")).toEqual([`${STARTER} 40`]);
  });

  it.each([
    ["a write", "SELECT RAISE(ABORT, 'disk is full')"],
    // A word of no list: noticed only as the transaction ends.
    [
      "the commit",
      "INSERT INTO list_entries (id, list_id, entry_id, added_at) VALUES ('x', 'x', 1, '')",
    ],
  ])("opens if %s is refused, changes nothing, and tries again", async (_what, failure) => {
    const file = oldDb();
    addList(file, "one", 3);
    addWord(file, "one", 1, 1);
    addBook(file, "book", 3);
    file.exec(`CREATE TRIGGER fails BEFORE UPDATE ON books BEGIN ${failure}; END`);
    const before = contents(file).slice(0, 5);
    const opened = await launch(file, async (db) => {
      expect(file.inTransaction).toBe(false);
      expect(await db.getFirstAsync("PRAGMA foreign_keys")).toEqual({ foreign_keys: 1 });
    });
    expect(opened).not.toBeNull();
    expect(contents(file).slice(0, 5)).toEqual(before);
    expect(mocks.notifyDbError).not.toHaveBeenCalled();

    file.exec("DROP TRIGGER fails");
    expect(await launch(file)).not.toBeNull();
    expect(live(file, "lists")).toEqual([WORDS]);
    expect(live(file, "list_entries", "list_id")).toEqual([WORDS]);
    expect(live(file, "books")).toEqual([STARTER]);
  });

  it("sends no double to another device, and takes none back", async () => {
    const server = createSyncServer();
    const syncs = async (db: WrappedUserDb) => {
      await seedDefaultBookIfNeeded(db);
      expect(await sync(db, connect(server))).toMatchObject({ ok: true });
    };
    const file = oldDb();
    file.exec("INSERT INTO app_flags (key, value) VALUES ('default_book_seeded', '1')");
    addList(file, "one", 3);
    addList(file, "two", 5);
    for (const list of ["one", "two"]) addWord(file, list, 1, 1);
    addCard(file, "a", "one", 4);
    addCard(file, "b", "two", 2);
    addBook(file, "one", 5);
    addBook(file, "two", 3, { char_offset: 40 });
    const other = oldDb();

    await launch(file, syncs);
    await launch(other, syncs);
    await launch(file, syncs);
    for (const each of [file, other]) {
      expect(live(each, "books", "id, char_offset")).toEqual([`${STARTER} 40`]);
      expect(live(each, "srs_cards", "id, list_id")).toEqual([`a ${WORDS}`]);
    }
    expect(live(file, "lists")).toEqual([WORDS]);
    expect(live(other, "lists")).toEqual([]);
    expect(live(file, "list_entries", "entry_id")).toEqual(["1"]);
  });
});
