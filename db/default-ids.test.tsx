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
import { listPins, setPin } from "@/lib/furigana-pins";
import { importBackup } from "@/lib/data-backup";
import { singleList } from "@/lib/list-scope";
import {
  seedDefaultBookIfNeeded,
  seedDefaultListsIfNeeded,
  UNTOUCHED_DATE,
} from "@/lib/seed-default-lists";
import { answerInPlace, nextSequentialCards } from "@/lib/study-place";
import { STARTER_BOOK_CONTENT } from "@/lib/starter-book-content";
import { likeOpSqlite } from "@/test/native-user-db";
import { connect, createSyncServer } from "@/test/sync-server";
import { createMigratedDb } from "@/test/test-db";
import { getUserDrizzle } from "./drizzle";
import { dropSpareCards } from "./missing-cards";
import { moveCardsInCloud } from "./moved-cards";
import { sync } from "./sync-engine";
import { resetLocalUserData } from "./sync-helpers";
import { DATA_OWNER_KEY } from "./sync-local";
import { CARDS_MOVED_KEY, COMPARED_VERSION_KEY, shifted } from "./sync-local";
import { queueUnsentChanges } from "./unsent-changes";
import type { WrappedUserDb } from "./user-db";
import * as native from "./user-provider.native";
import * as web from "./user-provider.web";

const mocks = vi.hoisted(() => ({ file: null as unknown, notifyDbError: vi.fn() }));
vi.mock("@op-engineering/op-sqlite", () => ({
  open: () => ({ ...likeOpSqlite(mocks.file as Database.Database), close: () => {} }),
}));
vi.mock("expo-sqlite", () => ({
  openDatabaseAsync: async () => {
    // Every open of the file shares one connection, and a statement takes a while.
    const db = mocks.file as Database.Database;
    const soon = async <T,>(work: () => T): Promise<T> => {
      await new Promise((resolve) => setImmediate(resolve));
      return work();
    };
    return {
      execAsync: (sql: string) => soon(() => void db.exec(sql)),
      getAllAsync: (sql: string, params: unknown[] = []) =>
        soon(() => db.prepare(sql).all(...params)),
      getFirstAsync: (sql: string, params: unknown[] = []) =>
        soon(() => db.prepare(sql).get(...params) ?? null),
      runAsync: (sql: string, params: unknown[] = []) => soon(() => db.prepare(sql).run(...params)),
    };
  },
}));
vi.mock("@/components/GlobalErrorHandler", () => ({ notifyDbError: mocks.notifyDbError }));
vi.mock("expo-file-system");
vi.mock("@/components/CoverApp", () => ({ CoverApp: ({ children }: any) => children }));
vi.mock("expo-file-system/legacy");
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
    ...{ elapsed_days: 0, scheduled_days: 0, reps, lapses: 0, state: 2 },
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
    accounts = ["local"],
  ): Promise<WrappedUserDb | null> {
    mocks.file = file;
    file.pragma("foreign_keys = ON");
    vi.mocked(console.error).mockClear();
    const screen = { db: null as WrappedUserDb | null, startedInTransaction: false };
    const Screen = () => {
      const db = useUserDb();
      React.useEffect(() => {
        screen.db = db;
        if (db) screen.startedInTransaction ||= file.inTransaction;
      }, [db]);
      return null;
    };
    const app = (userId: string) => (
      <UserDatabaseProvider userId={userId}>
        <Screen />
      </UserDatabaseProvider>
    );
    const view = render(app(accounts[0]));
    for (const account of accounts.slice(1)) view.rerender(app(account));
    const failed = () =>
      vi.mocked(console.error).mock.calls.some(([first]) => String(first).includes("Init error"));
    await vi.waitFor(() => expect(screen.db !== null || failed()).toBe(true), 5000);
    expect(screen.startedInTransaction).toBe(false);
    const opened = screen.db;
    if (opened) await whileOpen?.(opened);
    view.unmount();
    return opened;
  }

  it("opens with two starter books, and drops the one nobody has touched", async () => {
    const file = oldDb();
    addBook(file, "one", 5);
    addBook(file, "two", 3);
    addBook(file, "read", 2, { char_offset: 40 });
    expect(await launch(file)).not.toBeNull();
    expect(live(file, "books", "id, char_offset, is_default")).toEqual([
      `${STARTER} 0 1`,
      "read 40 0",
    ]);

    const before = contents(file);
    expect(await launch(file)).not.toBeNull();
    expect(contents(file)).toEqual(before);
  });

  it("keeps both places if both starter books were read, the last under its own id", async () => {
    const file = oldDb();
    addBook(file, "one", 5, { char_offset: 10 });
    addBook(file, "two", 3, { scroll_position: 0.5 });
    expect(await launch(file)).not.toBeNull();
    expect(live(file, "books", "id, char_offset, scroll_position, is_default")).toEqual([
      `${STARTER} 0 0.5 1`,
      "one 10 0 0",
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
    // A kanji is not known by its entry, which is 0 for all.
    for (const kanji of ["日", "月"])
      insert(file, "list_entries", {
        ...{ id: kanji, list_id: "two", entry_id: 0, kanji_literal: kanji, position: 9 },
        ...{ added_at: day(1), updated_at: day(1) },
      });
    addCard(file, "a", "one", 4);
    addCard(file, "b", "two", 2);
    insert(file, "review_marks", {
      id: "m",
      entry_id: 1,
      list_id: "one",
      marked_at: new Date().toISOString(),
    });
    insert(file, "practice_events", {
      ...{ id: "p", entry_id: 1, list_id: "two", practice_mode: "x", correct: 1 },
      reviewed_at: day(2),
    });
    insert(file, "game_scores", {
      ...{ id: "score", list_id: "two", game_type: "x", game_mode: "x", speed_preset: "x" },
      ...{ score: 1, matches_made: 1, triples_made: 0, max_combo: 1, accuracy: 1 },
      ...{ duration_ms: 1, played_at: day(2) },
    });
    expect(await launch(file)).not.toBeNull();

    expect(live(file, "lists", "id, study_position")).toEqual([`${WORDS} 2`]);
    const words = live(file, "list_entries", "list_id, entry_id, COALESCE(kanji_literal, '')");
    expect(words.sort()).toEqual(
      ["0 日", "0 月", "1 ", "2 ", "3 "].map((word) => `${WORDS} ${word}`).sort(),
    );
    expect(live(file, "srs_cards", "id, list_id, reps")).toEqual([`a ${WORDS} 4`, `b ${WORDS} 2`]);
    for (const table of ["game_scores", "review_marks", "practice_events"])
      expect(file.prepare(`SELECT list_id FROM ${table}`).pluck().all()).toEqual([WORDS]);
    expect(file.pragma("foreign_key_check")).toEqual([]);

    const before = contents(file);
    expect(await launch(file)).not.toBeNull();
    expect(contents(file)).toEqual(before);
  });

  it.each([
    ["one copy of each word", ""],
    ["its words twice", "b"],
  ])("goes on at the same word in a list that was there twice, with %s", async (_what, twin) => {
    const file = oldDb();
    addList(file, "one", 3);
    addList(file, "two", 5, { study_position: 3, flashcard_mode: "add_order" });
    for (const list of ["one", "two"])
      for (const word of [1, 2, 3, 4, 5, 6]) addWord(file, list, word, word);
    if (twin)
      file.exec(
        `INSERT INTO list_entries (id, list_id, entry_id, added_at, position, updated_at)
         SELECT id || '${twin}', list_id, entry_id, added_at, position, updated_at
         FROM list_entries`,
      );
    await launch(file, async (db) => {
      expect(await nextWords(db)).toEqual([4, 5, 6]);
    });
  });

  const nextWords = async (db: WrappedUserDb) =>
    (await nextSequentialCards(getUserDrizzle(db), WORDS, 99, async (rows) => rows)).map(
      (row) => row.entry_id,
    );
  const addAnswer = (file: Database.Database, listId: string, entryId: number) =>
    insert(file, "practice_events", {
      ...{ id: `${listId}-${entryId}`, entry_id: entryId, list_id: listId, correct: 1 },
      ...{ practice_mode: "flashcard", reviewed_at: day(4) },
    });

  it.each([
    ["few of its answers are known", [1, 2, 3, 4, 5, 6], [1, 2, 3, 4, 5, 6], [5, 6]],
    ["it lacks words from before the place", [3, 4, 5, 6, 7, 8], [1, 2, 3, 4, 5, 6], [7, 8]],
    ["the other has another order", [1, 2, 3, 4, 5, 6], [4, 5, 6], [5, 6]],
    ["the other has more words", [1, 2, 3, 4, 5], [1, 2, 3, 4, 5, 9], [5, 9]],
  ])("keeps the place in one of two lists if %s", async (_what, own, others, next) => {
    const file = oldDb();
    addList(file, "one", 3);
    addList(file, "two", 5, { study_position: 4 });
    own.forEach((word) => addWord(file, "two", word, word));
    others.forEach((word, i) => addWord(file, "one", word, others.length < 6 ? i : word));
    addAnswer(file, "one", 1);
    addAnswer(file, "two", 2);
    await launch(file, async (db) => {
      expect(await nextWords(db)).toEqual(next);
      const words = [...new Set([...own, ...others])].sort();
      expect(live(file, "list_entries", "entry_id").map(Number).sort()).toEqual(words);
    });
  });

  it("asks a failed word again though the list got its id at a later launch", async () => {
    const file = oldDb();
    addList(file, "one", 3);
    for (const word of [1, 2, 3, 4, 5]) addWord(file, "one", word, word);
    addBook(file, "book", 3);
    file.exec("CREATE TRIGGER fails BEFORE UPDATE ON books BEGIN SELECT RAISE(ABORT, 'full'); END");
    await launch(file, async (db) => {
      for (const word of [1, 2, 3])
        await answerInPlace(getUserDrizzle(db), "one", `one-${word}`, word !== 2);
    });
    file.exec("DROP TRIGGER fails");
    await launch(file, async (db) => expect(await nextWords(db)).toEqual([2, 4, 5]));
    expect(file.prepare("SELECT key FROM app_flags WHERE key LIKE 'study_place:%'").all()).toEqual([
      { key: `study_place:${WORDS}` },
    ]);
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
    expect(live(file, "books", "id, char_offset")).toEqual([`${STARTER} 0`, "two 40"]);
  });

  it.each([
    ["a write", "UPDATE books"],
    ["the commit", "COMMIT"],
  ])("opens if %s is refused, changes nothing, and tries again", async (_what, refused) => {
    const file = oldDb();
    addList(file, "one", 3);
    addWord(file, "one", 1, 1);
    addBook(file, "book", 3);
    const before = contents(file).slice(0, 5);
    // A full disk ends the transaction as well.
    const full = () => {
      file.exec("ROLLBACK");
      throw Object.assign(new Error("database or disk is full"), { code: "SQLITE_FULL" });
    };
    const fullDevice = new Proxy(file, {
      get(target, key) {
        const value = Reflect.get(target, key, target);
        if (key !== "prepare") return typeof value === "function" ? value.bind(target) : value;
        return (sql: string) =>
          target.inTransaction && sql.trim().startsWith(refused)
            ? { reader: false, run: full }
            : target.prepare(sql);
      },
    });
    const opened = await launch(fullDevice, async (db) => {
      expect(file.inTransaction).toBe(false);
      expect(await db.getFirstAsync("PRAGMA foreign_keys")).toEqual({ foreign_keys: 1 });
    });
    expect(opened).not.toBeNull();
    expect(contents(file).slice(0, 5)).toEqual(before);
    expect(mocks.notifyDbError).not.toHaveBeenCalled();

    expect(await launch(file)).not.toBeNull();
    expect(live(file, "lists")).toEqual([WORDS]);
    expect(live(file, "list_entries", "list_id")).toEqual([WORDS]);
    expect(live(file, "books")).toEqual([STARTER]);
  });

  it("keeps the words of a list whose double was deleted", async () => {
    const file = oldDb();
    addList(file, "one", 9, { deleted_at: day(9) });
    addList(file, "two", 3);
    addWord(file, "two", 1, 1);
    expect(await launch(file)).not.toBeNull();
    expect(live(file, "lists")).toEqual([WORDS]);
    expect(live(file, "list_entries", "list_id")).toEqual([WORDS]);
  });

  it("keeps the readings pinned in a starter book, under its new id or its own", async () => {
    const file = oldDb();
    addBook(file, "one", 5);
    await launch(file, async (db) => {
      file.exec(`DELETE FROM app_flags; UPDATE books SET id = 'one'`);
      await setPin(db, "one", "人", "ひと");
    });
    await launch(file, async (db) => {
      expect(await listPins(db, STARTER)).toEqual(new Map([["人", "ひと"]]));
      file.exec("DELETE FROM app_flags");
      addBook(file, "two", 6);
      await setPin(db, "two", "人", "じん");
    });
    await launch(file, async (db) => {
      expect(live(file, "books")).toEqual([STARTER, "two"]);
      expect(await listPins(db, STARTER)).toEqual(new Map([["人", "ひと"]]));
      expect(await listPins(db, "two")).toEqual(new Map([["人", "じん"]]));
    });
  });

  it.each([
    ["taken out of the library", { saved: 0 }],
    ["deleted", { deleted_at: day(9) }],
  ])("keeps the second starter book if the first was %s", async (_what, first) => {
    const file = oldDb();
    addBook(file, STARTER, 9, first);
    addBook(file, "two", 3);
    expect(await launch(file)).not.toBeNull();
    expect(live(file, "books", "id, saved, is_default")).toContain("two 1 0");
  });

  // What another open leaves half done is seen by the app, and its own BEGIN fails.
  it("is over before the app starts, if the account changes meanwhile", async () => {
    const file = oldDb();
    for (let i = 0; i < 20; i++) addList(file, `${i}`, 3, { name: `RTK Lesson ${i}` });
    expect(await launch(file, undefined, ["one", "two"])).not.toBeNull();
    expect(live(file, "lists")).toHaveLength(20);
    expect(live(file, "lists").every((id) => id.startsWith("default-"))).toBe(true);
    expect(mocks.notifyDbError).not.toHaveBeenCalled();
  });

  describe("with other devices", () => {
    const BOOK = "id, char_offset, raw_content IS NOT NULL";
    let server: ReturnType<typeof createSyncServer>;
    beforeEach(() => void (server = createSyncServer()));
    const onlySyncs = async (db: WrappedUserDb) => {
      await db.runAsync("INSERT OR REPLACE INTO sync_meta (key, value) VALUES (?, 'user@')", [
        DATA_OWNER_KEY,
      ]);
      expect(await sync(db, connect(server), { userId: "user" })).toMatchObject({ ok: true });
    };
    const syncs = async (db: WrappedUserDb) => {
      await seedDefaultBookIfNeeded(db);
      await onlySyncs(db);
    };
    /** Two of each, as of March. */
    const doubled = () => {
      const file = oldDb();
      file.exec("INSERT INTO app_flags (key, value) VALUES ('default_book_seeded', '1')");
      addList(file, "one", 3);
      addList(file, "two", 5);
      for (const list of ["one", "two"]) addWord(file, list, 1, 1);
      addCard(file, "a", "one", 4);
      addCard(file, "b", "two", 2);
      addBook(file, "one", 5);
      addBook(file, "two", 3, { char_offset: 40 });
      return file;
    };

    it("sends no double, and takes none back", async () => {
      const file = doubled();
      const other = oldDb();
      await launch(file, syncs);
      await launch(other, syncs);
      await launch(file, syncs);
      for (const each of [file, other]) {
        expect(live(each, "books", BOOK)).toEqual([`${STARTER} 0 1`, "two 40 1"]);
        // Both have progress, so both stay, and a study session copes with that.
        expect(live(each, "srs_cards", "id, list_id")).toEqual([`a ${WORDS}`, `b ${WORDS}`]);
      }
      expect(server.prepare("SELECT COUNT(*) FROM srs_cards").pluck().get()).toBe(2);
      expect(live(file, "lists")).toEqual([WORDS]);
      expect(live(other, "lists")).toEqual([]);
      expect(live(file, "list_entries", "entry_id")).toEqual(["1"]);
      await launch(file, (db) => dropSpareCards(db, singleList(WORDS)));
      expect(live(file, "srs_cards")).toEqual(["a", "b"]);
    });

    it.each([
      ["was not read here", { char_offset: 0 }, 5000],
      ["was read here too", { char_offset: 10 }, 5000],
      ["was read last here", { char_offset: 6000, updated_at: day(25) }, 6000],
    ])("undoes nothing done elsewhere since, if the second book %s", async (_what, here, place) => {
      const phone = oldDb();
      phone.exec("INSERT INTO app_flags (key, value) VALUES ('default_ids_migrated', '1')");
      addBook(phone, STARTER, 8, { char_offset: 7 });
      addBook(phone, "two", 20, { char_offset: 5000 });
      addList(phone, WORDS, 3);
      addCard(phone, "a", WORDS, 4);
      addCard(phone, "b", WORDS, 30);
      phone.exec(`UPDATE srs_cards SET updated_at = '${day(20)}' WHERE id = 'b'`);
      await launch(phone, syncs);

      const stale = doubled();
      stale.exec("DELETE FROM books");
      addBook(stale, STARTER, 5);
      addBook(stale, "two", 3, here);
      for (const each of [stale, phone, stale]) await launch(each, syncs);
      for (const each of [server, stale]) {
        expect(live(each, "books", "id, char_offset")).toEqual([`${STARTER} 7`, `two ${place}`]);
        expect(live(each, "srs_cards", "id, reps")).toEqual(["a 4", "b 30"]);
      }
      expect(live(stale, "books", BOOK)).toEqual([`${STARTER} 7 1`, `two ${place} 1`]);
    });

    describe("the cards of a list that got its fixed id", () => {
      const FLAGS = `INSERT OR REPLACE INTO app_flags (key, value)
        VALUES ('default_ids_migrated', '1'), ('default_book_seeded', '1')`;
      /** As a build of 7 March 2026 left it: random ids, and the lists were not sent. */
      const older = () => {
        const file = oldDb();
        file.exec(FLAGS);
        addList(file, "one", 3);
        addWord(file, "one", 1, 1);
        addCard(file, "a", "one", 4);
        return file;
      };
      /** As builds from then until JTN-87 did it, which kept the date of the cards. */
      const movedBefore = (file: Database.Database) => {
        file.pragma("foreign_keys = OFF");
        for (const table of ["list_entries", "srs_cards"])
          file.exec(`UPDATE ${table} SET list_id = '${WORDS}' WHERE list_id = 'one'`);
        file.exec(`UPDATE lists SET id = '${WORDS}' WHERE id = 'one'`);
      };
      const updates = (file: Database.Database) =>
        file.exec("DELETE FROM app_flags WHERE key = 'default_ids_migrated'");
      /** The builds before JTN-87 sync, but do not look for such cards. */
      const olderBuildSyncs = async (db: WrappedUserDb) => {
        await onlySyncs(db);
        await db.runAsync("DELETE FROM sync_meta WHERE key = ?", [CARDS_MOVED_KEY]);
      };
      const review = (file: Database.Database, reps: number) =>
        file.exec(
          `UPDATE srs_cards SET reps = ${reps}, updated_at = '${new Date().toISOString()}'`,
        );
      /** As SyncProvider does it. */
      const appSyncs = async (db: WrappedUserDb) => {
        await queueUnsentChanges(db, connect(server));
        await onlySyncs(db);
      };
      const appHardSyncs = async (db: WrappedUserDb) => {
        await appSyncs(db);
        await resetLocalUserData(db);
        await onlySyncs(db);
      };
      const cards = (file: Database.Database) => live(file, "srs_cards", "id, list_id, reps");

      it("is known to the cloud and to other devices", async () => {
        const [file, other] = [older(), oldDb()];
        for (const each of [file, other]) await launch(each, appSyncs);
        expect(cards(server)).toEqual(["a one 4"]);
        updates(file);
        for (const each of [file, other]) await launch(each, appSyncs);
        for (const each of [server, file, other]) expect(cards(each)).toEqual([`a ${WORDS} 4`]);
        await launch(file, appHardSyncs);
        expect(cards(file)).toEqual([`a ${WORDS} 4`]);
      });

      it("keeps a later review from a device that knows the list by its old id", async () => {
        const [file, other] = [older(), oldDb()];
        for (const each of [file, other, file]) await launch(each, appSyncs);
        review(other, 9);
        await launch(other, onlySyncs);
        updates(file);
        for (const each of [file, other]) await launch(each, appSyncs);
        for (const each of [server, file, other]) expect(cards(each)).toEqual([`a ${WORDS} 9`]);
      });

      it.each([
        ["on the device that moved them", (file: Database.Database) => movedBefore(file), 4],
        [
          "and a later review from a device that has not",
          (file: Database.Database, other: Database.Database) => {
            movedBefore(file);
            review(other, 9);
          },
          9,
        ],
        [
          "and a later review on the device that has",
          (file: Database.Database) => {
            movedBefore(file);
            review(file, 7);
          },
          7,
        ],
      ])("is mended where an earlier build kept it to itself: %s", async (_what, change, reps) => {
        const [file, other] = [older(), oldDb()];
        for (const each of [file, other]) await launch(each, olderBuildSyncs);
        change(file, other);
        await launch(other, olderBuildSyncs);
        for (const each of [file, other]) await launch(each, appSyncs);
        for (const each of [server, file, other])
          expect(cards(each)).toEqual([`a ${WORDS} ${reps}`]);
        await launch(file, appHardSyncs);
        expect(cards(file)).toEqual([`a ${WORDS} ${reps}`]);
      });

      it("keeps what a repair did to it on each device, which went undated", async () => {
        const [file, other] = [older(), oldDb()];
        for (const each of [file, other]) await launch(each, olderBuildSyncs);
        movedBefore(file);
        for (const [n, each] of [file, other].entries())
          each.exec(`UPDATE srs_cards SET simple_interval = ${n + 3}, simple_relearning = 1`);
        for (const each of [file, other, file]) await launch(each, appSyncs);
        const repaired = (each: Database.Database) =>
          live(each, "srs_cards", "id, list_id, simple_interval, simple_relearning, updated_at");
        const moved = shifted(day(1), 5);
        expect(repaired(file)).toEqual([`a ${WORDS} 3 1 ${moved}`]);
        expect(repaired(other)).toEqual([`a ${WORDS} 4 1 ${moved}`]);
      });

      it("is still deleted elsewhere as a spare one, which dates it nearly like a move", async () => {
        const [file, other] = [older(), oldDb()];
        file.exec("UPDATE srs_cards SET state = 0");
        for (const each of [file, other]) await launch(each, appSyncs);
        file.exec(
          `UPDATE srs_cards SET deleted_at = '${day(9)}', updated_at = '${shifted(day(1), 1)}'`,
        );
        file.prepare("DELETE FROM sync_meta WHERE key = ?").run(COMPARED_VERSION_KEY);
        for (const each of [file, other]) await launch(each, appSyncs);
        for (const each of [server, file, other]) expect(cards(each)).toEqual([]);
      });

      it("is mended by the next sync if the cloud fails the first", async () => {
        const [file, other] = [older(), oldDb()];
        for (const each of [file, other]) await launch(each, olderBuildSyncs);
        movedBefore(file);
        review(other, 9);
        await launch(other, olderBuildSyncs);
        await launch(file, async (db) => {
          const cloud = connect(server);
          vi.spyOn(cloud, "migrate").mockRejectedValueOnce(new Error("HTTP status 502"));
          expect(await sync(db, cloud, { userId: "user" })).toMatchObject({ ok: false });
          expect(cards(file)).toEqual([`a ${WORDS} 4`]);
          expect(await sync(db, cloud, { userId: "user" })).toMatchObject({ ok: true });
        });
        for (const each of [server, file]) expect(cards(each)).toEqual([`a ${WORDS} 9`]);
      });

      it.each([
        ["", 1],
        [", also when another has pushed since", 2],
      ])("leaves the list its words though the cloud has the old one%s", async (_when, syncs) => {
        const file = older();
        await launch(file, appSyncs);
        addList(server, "one", 3);
        updates(file);
        for (let i = 0; i < syncs; i++) {
          await launch(file, appSyncs);
          server.exec("UPDATE sync_meta SET value = value + 1 WHERE key = 'push_version'");
        }
        expect(live(file, "list_entries", "id, list_id")).toEqual([`one-1 ${WORDS}`]);
        expect(cards(file)).toEqual([`a ${WORDS} 4`]);
      });

      it("leaves the list a word it had twice, when a second device has synced", async () => {
        const [file, other] = [older(), oldDb()];
        await launch(file, appSyncs);
        addList(server, "one", 3);
        // As a build sent it that did not make one of the two.
        for (const each of [file, server])
          insert(each, "list_entries", {
            ...{ id: "again", list_id: "one", entry_id: 1, position: 2 },
            ...{ added_at: day(1), updated_at: day(1) },
          });
        updates(file);
        for (const each of [file, other, file]) await launch(each, appSyncs);
        expect(live(file, "list_entries", "entry_id, list_id")).toContain(`1 ${WORDS}`);
      });

      it("is found by the list that the first builds sent, on a device that has no other hint", async () => {
        const [file, other] = [older(), oldDb()];
        insert(file, "practice_sessions", {
          ...{ id: "s", session_id: "s", list_id: "one", practice_mode: "x", started_at: day(4) },
          ...{ duration_ms: 1, total_items: 1, correct_count: 1 },
        });
        await launch(file, onlySyncs);
        addList(server, "one", 3);
        addList(server, "made with it", 3, { name: "JLPT N4 Words" });
        other.exec(FLAGS);
        for (let i = 0; i < 2; i++) await launch(other, appSyncs);
        for (const each of [server, other]) expect(cards(each)).toEqual([`a ${WORDS} 4`]);
        expect(server.prepare("SELECT list_id FROM practice_sessions").pluck().all()).toEqual([
          WORDS,
        ]);
      });

      it("stays in a list of the user's own that the cloud has marked as built in", async () => {
        const other = oldDb();
        await launch(other, onlySyncs);
        for (const [id, name] of [
          ["one", "JLPT N5 Kanji"],
          ["two", "JLPT N4 Kanji"],
        ])
          addList(server, id, 3, { name });
        // As old releases marked it for its name. The built-in ones were made together.
        addList(server, "own", 3, { created_at: day(2) });
        addCard(server, "a", "one", 4);
        addCard(server, "mine", "own", 4);
        await launch(other, async (db) => {
          await db.runAsync("DELETE FROM sync_meta WHERE key = ?", [CARDS_MOVED_KEY]);
          await appSyncs(db);
        });
        for (const each of [server, other])
          expect(cards(each)).toEqual(["a default-jlpt-n5-kanji 4", "mine own 4"]);
      });

      it("does not keep its list from its fixed id by coming from the cloud first", async () => {
        const file = older();
        for (const id of ["b", "c"]) {
          file.pragma("foreign_keys = OFF");
          addCard(file, id, WORDS, 4);
        }
        await launch(file, appSyncs);
        updates(file);
        await launch(file, appSyncs);
        expect(live(file, "lists")).toEqual([WORDS]);
        expect(live(file, "list_entries", "list_id")).toEqual([WORDS]);
        for (const each of [server, file])
          expect(cards(each)).toEqual(["a", "b", "c"].map((id) => `${id} ${WORDS} 4`));
      });

      it("takes all of a card that another device has only filled in", async () => {
        const [file, other] = [older(), oldDb()];
        for (const each of [file, other]) await launch(each, appSyncs);
        // As `resendColumns` does it, or as a restored card without `deleted_at` finds it.
        server.exec(`UPDATE srs_cards SET simple_run = 3, updated_at = '${shifted(day(1), 1)}';
          UPDATE sync_meta SET value = value + 1 WHERE key = 'push_version'`);
        await launch(other, appSyncs);
        expect(live(other, "srs_cards", "id, simple_run")).toEqual(["a 3"]);
      });

      it("brings columns that are new to a device, though it was moved since", async () => {
        const [file, other] = [older(), oldDb()];
        for (const each of [file, other]) await launch(each, appSyncs);
        server.exec(`UPDATE srs_cards SET simple_run = 3, updated_at = '${shifted(day(1), 5)}';
          UPDATE sync_meta SET value = value + 1 WHERE key = 'push_version'`);
        other.exec(`UPDATE srs_cards SET updated_at = '${day(1)}';
          UPDATE sync_meta SET value = replace(value, ',"simple_run"', '')
          WHERE key = 'columns_cache'`);
        await launch(other, appSyncs);
        expect(live(other, "srs_cards", "id, simple_run")).toEqual(["a 3"]);
      });

      it("leaves the user's own cards alone, and those never studied unsent", async () => {
        const file = older();
        addList(file, "mine", 3, { name: "Mine", is_default: 0 });
        addList(file, "gone", 3, { name: "Gone", is_default: 0, deleted_at: day(4) });
        for (const list of ["mine", "gone"]) addCard(file, `of ${list}`, list, 4);
        addCard(file, "new", "one", 0);
        file.exec(`UPDATE srs_cards SET state = 0, updated_at = '${UNTOUCHED_DATE}'
          WHERE id = 'new'`);
        await launch(file, appSyncs);
        updates(file);
        await launch(file, appSyncs);
        expect(cards(server)).toEqual([`a ${WORDS} 4`, "of gone gone 4", "of mine mine 4"]);
        const dates = "SELECT id, updated_at FROM srs_cards WHERE id != 'a' ORDER BY id";
        expect(file.prepare(dates).raw().all()).toEqual([
          ["new", UNTOUCHED_DATE],
          ["of gone", day(1)],
          ["of mine", day(1)],
        ]);
      });

      it("asks the cloud once, and writes nothing if no card is in an old list", async () => {
        const file = older();
        await launch(file, appSyncs);
        updates(file);
        await launch(file, appSyncs);
        // It stays there, though its cards have moved.
        addList(server, "one", 3);
        addList(server, "made with it", 3, { name: "JLPT N4 Words" });
        const cloud = connect(server);
        const [batch, migrate] = [vi.spyOn(cloud, "batch"), vi.spyOn(cloud, "migrate")];
        await launch(file, async (db) => {
          await db.runAsync("DELETE FROM sync_meta WHERE key = ?", [CARDS_MOVED_KEY]);
          for (let i = 0; i < 2; i++) await moveCardsInCloud(db, cloud);
        });
        expect(batch).toHaveBeenCalledOnce();
        expect(migrate).not.toHaveBeenCalled();
      });
    });

    describe("the words of a list that the cloud has under its old id", () => {
      const dictionary = {
        getAllAsync: async (sql: string, [level]: number[]) =>
          sql.includes("FROM entries") && level === 5 ? [1, 2, 3].map((id) => ({ id })) : [],
        getFirstAsync: async () => null,
      } as unknown as Parameters<typeof seedDefaultListsIfNeeded>[1];
      const opensLists = (db: WrappedUserDb) => seedDefaultListsIfNeeded(db, dictionary);
      const addBuiltIn = (file: Database.Database) => {
        addList(file, "one", 3);
        addList(file, "two", 3, { name: "JLPT N4 Words" });
      };
      /** With a list of the user's own that has the same name. */
      const addAll = (file: Database.Database) => {
        addBuiltIn(file);
        addList(file, "mine", 3, { is_default: 0, created_at: day(2) });
        for (const word of [1, 2, 3]) addWord(file, "one", word, word);
        for (const word of [1, 9]) addWord(file, "mine", word, word);
      };
      const wordsBy = (file: Database.Database, columns = "list_id, entry_id") =>
        live(file, "list_entries", columns).sort();
      const MINE = ["mine 1", "mine 9"];
      const ALL = [...[1, 2, 3].map((word) => `${WORDS} ${word}`), ...MINE];

      // As the builds of 7 March 2026 sent them, before words had a position.
      beforeEach(async () => {
        await launch(oldDb(), onlySyncs);
        addAll(server);
        server.exec(`UPDATE list_entries SET position = NULL;
          INSERT OR REPLACE INTO sync_meta (key, value) VALUES ('push_version', '5')`);
      });

      it("stay when another device fills in a column that the cloud had without values", async () => {
        const [file, other] = [oldDb(), oldDb()];
        addAll(file);
        addCard(file, "a", "one", 4);
        file.exec(`INSERT INTO app_flags (key, value)
          VALUES ('default_lists_seeded_v3', '1'), ('default_vocab_lists_seeded_v2', '1')`);
        await launch(file, onlySyncs);
        // It took the words after it had looked for old ids, and gave them places. An older
        // build noted that the cloud has no such column.
        await launch(other, onlySyncs);
        other.exec(`UPDATE list_entries SET position = entry_id;
          UPDATE sync_meta SET value = replace(value, ',"position"', '')
          WHERE key = 'columns_cache'`);
        addBuiltIn(other);
        await launch(other, onlySyncs);
        expect(wordsBy(server, "position, updated_at")).toEqual(
          [1, 1, 2, 3, 9].map((place) => `${place} ${shifted(day(1), 1)}`),
        );
        for (const whileOpen of [onlySyncs, opensLists, onlySyncs]) {
          await launch(file, whileOpen);
          expect(wordsBy(file)).toEqual(ALL);
          expect(live(file, "srs_cards", "id, list_id, reps")).toEqual([`a ${WORDS} 4`]);
        }
        expect(wordsBy(other)).toEqual([...MINE, "one 1", "one 2", "one 3"]);
      });

      it.each([
        ["before the first sync", []],
        ["after a sync, as Settings has it", [onlySyncs]],
      ])("stay when they come from a backup without deletions, %s", async (_when, first) => {
        const old = oldDb();
        addAll(old);
        const rows = (table: string) =>
          (old.prepare(`SELECT * FROM ${table}`).all() as Row[]).map(
            ({ deleted_at: _, ...row }) => row,
          );
        const tables = { lists: rows("lists"), list_entries: rows("list_entries") };
        const file = oldDb();
        await launch(file, async (db) => {
          for (const step of first) await step(db);
          await importBackup(db, JSON.stringify({ version: 1, tables }));
          for (const step of [onlySyncs, opensLists, onlySyncs]) {
            await step(db);
            const inLists = wordsBy(file).filter((word) => !word.startsWith("one "));
            expect(inLists).toEqual(ALL);
            expect(live(file, "lists")).toEqual(["default-jlpt-n4-words", WORDS, "mine"]);
          }
        });
      });

      // Earlier builds took a list for a built-in one that an old release had marked so.
      it("go back to a list of the user's own when they are newer there", async () => {
        const file = oldDb();
        addList(file, WORDS, 3);
        for (const word of [1, 2]) addWord(file, WORDS, word, word);
        insert(file, "list_entries", {
          ...{ id: "mine-9", list_id: WORDS, entry_id: 9, position: 9 },
          ...{ added_at: day(1), updated_at: day(1) },
        });
        server.exec(`UPDATE list_entries SET updated_at = '${day(4)}' WHERE id = 'mine-9'`);
        await launch(file, onlySyncs);
        expect(wordsBy(file)).toEqual(
          expect.arrayContaining([`${WORDS} 1`, `${WORDS} 2`, ...MINE]),
        );
        expect(live(file, "lists")).toEqual([WORDS, "mine"]);
      });
    });

    /** Without a look at the library until the next launch. */
    const hardSyncs = async (db: WrappedUserDb) => {
      await syncs(db);
      await resetLocalUserData(db);
      await onlySyncs(db);
    };

    // Its own row, live under the old id, is what a sync that compares would bring back.
    it.each([
      ["read", 40],
      ["never used", 0],
    ])("leaves a starter book as it is that the cloud knows: %s", async (_what, place) => {
      const file = oldDb();
      const notUpdated = oldDb();
      for (const each of [file, notUpdated]) {
        // As on a build of 7 March 2026.
        each.exec(`INSERT INTO app_flags (key, value)
          VALUES ('default_ids_migrated', '1'), ('default_book_seeded', '1')`);
        addBook(each, "old", 5, { char_offset: place });
        await launch(each, syncs);
      }
      file.exec("DELETE FROM app_flags WHERE key = 'default_ids_migrated'");
      for (const whileOpen of [syncs, hardSyncs, hardSyncs, syncs]) {
        await launch(file, whileOpen);
        expect(live(file, "books", "id, char_offset")).toEqual([`old ${place}`]);
      }
      await launch(notUpdated, syncs);
      for (const each of [file, notUpdated])
        expect(live(each, "books", BOOK)).toEqual([`old ${place} 1`]);
    });

    // A hard sync clears the flag that says the library has made its starter book.
    it.each([
      ["deleted", { deleted_at: day(5) }, []],
      ["removed from the library", { saved: 0, char_offset: 40 }, ["old 40 0"]],
    ])("does not bring back a starter book that was %s", async (_what, change, books) => {
      const file = oldDb();
      file.exec(`INSERT INTO app_flags (key, value) VALUES ('default_book_seeded', '1');
        INSERT INTO sync_meta (key, value)
        VALUES ('remote_schema_version', '1'), ('removed_book:old', '1')`);
      addBook(file, "old", 5, change);
      const thenOpensLibrary = async (db: WrappedUserDb) => {
        await hardSyncs(db);
        await seedDefaultBookIfNeeded(db);
      };
      for (const whileOpen of [hardSyncs, thenOpensLibrary, thenOpensLibrary, syncs]) {
        await launch(file, whileOpen);
        expect(live(file, "books", "id, char_offset, saved")).toEqual(books);
      }
    });

    it("does not take the double it dropped for one the user deleted", async () => {
      const file = oldDb();
      file.exec("INSERT INTO app_flags (key, value) VALUES ('default_book_seeded', '1')");
      // One that was never opened is not sent, but that the other was dropped is.
      addBook(file, "unsent", 1, { updated_at: UNTOUCHED_DATE });
      addBook(file, "sent", 5);
      await launch(file, hardSyncs);
      expect(live(file, "books")).toEqual([STARTER]);
      await launch(file, syncs);
      expect(live(file, "books", BOOK)).toEqual([`${STARTER} 0 1`]);
    });

    // After a hard sync the library makes a starter book, if it is opened before the relaunch.
    it.each([
      ["has the same one", "old", 0, ["old 0 1"]],
      ["reads one of its own", STARTER, 43, [`${STARTER} 43 1`, "old 0 1"]],
    ])("takes no starter book from a device that %s", async (_what, id, place, books) => {
      const [here, there] = [oldDb(), oldDb()];
      for (const file of [here, there])
        file.exec(`INSERT INTO app_flags (key, value)
            VALUES ('default_ids_migrated', '1'), ('default_book_seeded', '1')`);
      addBook(there, "old", 5);
      addBook(here, id, 6, { char_offset: place });
      for (const file of [there, here, there]) await launch(file, syncs);

      await launch(here, hardSyncs);
      await launch(here, syncs);
      await launch(here, async (db) => {
        await hardSyncs(db);
        await syncs(db);
      });
      for (const [n, file] of [here, there, here, there].entries()) {
        addList(file, `list ${n}`, 28, { is_default: 0 });
        await launch(file, syncs);
      }
      for (const file of [here, there]) expect(live(file, "books", BOOK)).toEqual(books);
    });

    it("keeps the library's own starter book if the other one was deleted", async () => {
      const file = oldDb();
      file.exec("INSERT INTO sync_meta (key, value) VALUES ('remote_schema_version', '1')");
      addBook(file, STARTER, 1, { updated_at: UNTOUCHED_DATE });
      addBook(file, "old", 5, { deleted_at: day(5) });
      await launch(file, syncs);
      expect(live(file, "books")).toEqual([STARTER]);
    });

    it("keeps the starter book the user left when deleting its double, through a hard sync", async () => {
      const file = oldDb();
      file.exec("INSERT INTO sync_meta (key, value) VALUES ('remote_schema_version', '1')");
      addBook(file, STARTER, 1, { updated_at: UNTOUCHED_DATE });
      addBook(file, "old", 5, { deleted_at: day(5) });
      await launch(file, async (db) => {
        await hardSyncs(db);
        await seedDefaultBookIfNeeded(db);
      });
      expect(live(file, "books", BOOK)).toEqual([`${STARTER} 0 1`]);
    });

    it("runs again after a hard sync, and leaves no book without its text", async () => {
      const file = oldDb();
      file.exec("INSERT INTO app_flags (key, value) VALUES ('default_ids_migrated', '1')");
      addBook(file, "two", 5, { char_offset: 40 });
      await launch(file, async (db) => {
        await syncs(db);
        await resetLocalUserData(db);
        await syncs(db);
      });
      expect(live(file, "books", BOOK)).toEqual([`${STARTER} 0 1`, "two 40 0"]);

      await launch(file, syncs);
      expect(live(file, "books", BOOK)).toEqual(["two 40 1"]);
      expect(file.prepare("SELECT raw_content FROM books WHERE id = 'two'").pluck().get()).toBe(
        STARTER_BOOK_CONTENT,
      );
    });
  });
});
