/** Built-in lists are made by each device for itself, with entry ids of its own. */
import { afterEach, describe, expect, test, vi } from "vitest";
import type * as SQLite from "expo-sqlite";
import { getUserDrizzle } from "@/db/drizzle";
import { deleteSelectedData } from "@/db/sync-helpers";
import type { WrappedUserDb } from "@/db/user-db";
import { createNativeTestDb } from "@/test/native-user-db";
import { createTestDb, withStatements } from "@/test/test-db";
import { importBackup } from "./data-backup";
import { attemptBackup } from "@/test/backup";
import { dropDoubledWords } from "./doubled-words";
import { graduateFrames } from "./rtk-graduate";
import { makeDefaultListId, seedDefaultListsIfNeeded } from "./seed-default-lists";
import { answerInPlace, nextSequentialCards, undoInPlace } from "./study-place";

vi.mock("@/components/GlobalErrorHandler", () => ({ notifyDbError: () => {} }));
vi.mock("@/lib/sentry", () => ({ captureException: () => {} }));

const KANJI = ["日", "月", "火", "水"];
const dictDb = {
  getAllAsync: async (sql: string) =>
    sql.includes("FROM entries")
      ? KANJI.map((_, i) => ({ id: i + 1 }))
      : KANJI.map((literal) => ({ literal })),
  getFirstAsync: async () => null,
} as unknown as SQLite.SQLiteDatabase;

/** Two lessons, as a file tells built-in lists by their being made along with others. */
const frames = new Map(
  [...KANJI, "木"].map((literal, i) => [
    literal,
    { index: i + 1, keyword: null, lesson: i < KANJI.length ? 1 : 2 },
  ]),
);

const N5 = makeDefaultListId("JLPT N5 Kanji");
const T1 = "2026-06-01T00:00:00.000Z";
const T2 = "2026-06-02T00:00:00.000Z";

const open: { close: () => void }[] = [];
afterEach(() => {
  while (open.length) open.pop()!.close();
});

describe.each([
  ["web", createTestDb],
  ["native", createNativeTestDb],
])("on %s", (_, create) => {
  const openLists = (db: WrappedUserDb) => seedDefaultListsIfNeeded(db, dictDb, frames);
  async function device() {
    const db = create();
    open.push(db);
    await openLists(db);
    return db;
  }
  const backup = async (db: WrappedUserDb) => (await attemptBackup(db)).tables;
  const restore = async (db: WrappedUserDb, tables: Record<string, any[]>) => {
    const file = JSON.stringify({ version: 1, tables });
    const result = await importBackup(db, file);
    expect(result.failed).toEqual([]);
    expect(result.refusedRows).toBe(0);
    return result;
  };
  const study = (db: WrappedUserDb, place: number, at: string, id = N5) =>
    db.runAsync(
      `UPDATE lists SET study_position = ?, flashcard_mode = 'add_order', configured = 1,
         new_per_session = 7, updated_at = ? WHERE id = ?`,
      [place, at, id],
    );
  const addCard = (db: WrappedUserDb, id: string, listId = N5) =>
    db.runAsync(
      `INSERT INTO srs_cards (id, list_id, entry_id, kanji_literal, due, stability, difficulty,
         elapsed_days, scheduled_days, reps, lapses, state, created_at, updated_at)
       VALUES (?, ?, 0, '日', ?, 3, 5, 1, 4, 2, 0, 2, ?, ?)`,
      [id, listId, T1, T1, T1],
    );
  const words = async (db: WrappedUserDb, listId = N5) =>
    (
      await db.getAllAsync<{ w: string }>(
        `SELECT kanji_literal AS w FROM list_entries WHERE list_id = ? AND deleted_at IS NULL
         ORDER BY position, added_at, id`,
        [listId],
      )
    ).map((row) => row.w);
  const count = async (db: WrappedUserDb, from: string) =>
    (await db.getFirstAsync<{ n: number }>(`SELECT COUNT(*) AS n FROM ${from}`))!.n;
  const list = (db: WrappedUserDb, id = N5) =>
    db.getFirstAsync(
      `SELECT study_position, configured, new_per_session, deleted_at IS NULL AS live
       FROM lists WHERE id = ?`,
      [id],
    );
  const studied = (place: number) => ({
    study_position: place,
    configured: 1,
    new_per_session: 7,
    live: 1,
  });
  const everything = async (db: WrappedUserDb) =>
    Promise.all(
      ["lists", "list_entries", "srs_cards", "app_flags"].map((table) =>
        db.getAllAsync(`SELECT * FROM ${table} ORDER BY 1`),
      ),
    );
  /** As a restore left it: the words of another device beside those here. */
  const double = async (db: WrappedUserDb) => {
    await db.runAsync(
      `INSERT INTO list_entries (id, list_id, entry_id, kanji_literal, added_at, position)
       SELECT id || '-b', list_id, entry_id, kanji_literal, added_at || 'b', position
       FROM list_entries WHERE list_id IN (SELECT id FROM lists WHERE is_default = 1)`,
    );
  };

  describe("a restore beside built-in lists", () => {
    test("leaves each word once, also a second time, with cards, settings and place", async () => {
      const [old, here] = [await device(), await device()];
      const all = await count(here, "list_entries");
      await study(old, 3, T1);
      await addCard(old, "theirs");
      await addCard(here, "ours");
      const file = await backup(old);
      for (let time = 0; time < 2; time++) {
        await restore(here, file);
        expect(await count(here, "list_entries")).toBe(all);
        expect(await list(here)).toEqual(studied(3));
        expect(await count(here, "srs_cards WHERE state = 2 AND deleted_at IS NULL")).toBe(2);
      }
      expect(await openLists(here)).toBe(false);
      expect(await words(here)).toEqual(KANJI);
    });

    test("keeps the later place and settings of this device", async () => {
      const [old, here] = [await device(), await device()];
      await study(old, 1, T1);
      await study(here, 3, T2);
      await restore(here, await backup(old));
      expect(await list(here)).toEqual(studied(3));
    });

    test("changes nothing with a backup from this same device", async () => {
      const here = await device();
      await study(here, 2, T1);
      await addCard(here, "ours");
      const before = await everything(here);
      await restore(here, await backup(here));
      expect(await everything(here)).toEqual(before);
    });

    test("adds a word that only the backup has, and keeps one that only this device has", async () => {
      const [old, here] = [await device(), await device()];
      const own = "UPDATE list_entries SET kanji_literal = ? WHERE list_id = ? AND position = 3";
      await old.runAsync(own, ["木", N5]);
      await here.runAsync(own, ["金", N5]);
      await restore(here, await backup(old));
      expect((await words(here)).sort()).toEqual(["日", "月", "火", "木", "金"].sort());
    });

    test("takes a word made by the course for the same as the seeded one", async () => {
      const old = create();
      open.push(old);
      await graduateFrames(getUserDrizzle(old), [{ literal: "日", index: 1 } as any], 1);
      const here = await device();
      await restore(here, await backup(old));
      expect(await words(here, makeDefaultListId("RTK Lesson 1"))).toEqual(KANJI);
      expect(await count(here, "srs_cards WHERE deleted_at IS NULL")).toBe(1);
    });

    test("takes each word once from a backup that holds them twice", async () => {
      const [old, here] = [await device(), await device()];
      const all = await count(here, "list_entries");
      await double(old);
      const empty = create();
      open.push(empty);
      for (const db of [here, empty]) {
        await restore(db, await backup(old));
        expect(await count(db, "list_entries")).toBe(all);
      }
    });

    test("does not take a double that was done away with for a removed word", async () => {
      const [old, here] = [await device(), await device()];
      await double(old);
      await old.runAsync(
        "UPDATE list_entries SET deleted_at = ?, updated_at = ? WHERE id LIKE '%-b'",
        [T2, T2],
      );
      await restore(here, await backup(old));
      expect(await words(here)).toEqual(KANJI);
    });

    test("leaves everything as it was when it is cut off half way", async () => {
      const [old, here] = [await device(), await device()];
      await study(old, 3, T1);
      await old.runAsync("DELETE FROM list_entries WHERE list_id = ? AND position < 2", [N5]);
      await here.runAsync("DELETE FROM list_entries WHERE list_id = ? AND position > 1", [N5]);
      const before = await everything(here);
      const file = JSON.stringify({ version: 1, tables: await backup(old) });
      let left = 1;
      const cutOff = withStatements(here, (own) => ({
        runAsync: async (sql, params) => {
          if (/(INTO|UPDATE) list_entries/.test(sql) && left-- <= 0)
            throw new Error("Null connection");
          return own.runAsync(sql, params);
        },
      }));
      await expect(importBackup(cutOff, file)).rejects.toThrow("Null connection");
      expect(await everything(here)).toEqual(before);
      await restore(here, JSON.parse(file).tables);
      // The place is that of the file, so its words come first.
      expect(await words(here)).toEqual([...KANJI.slice(2), ...KANJI.slice(0, 2)]);
    });
  });

  describe("a backup from before the lists had fixed ids", () => {
    /** The random ids of those builds, in every table. */
    const withOldIds = (tables: Record<string, any[]>) => {
      const old = (id: unknown) =>
        typeof id === "string" && id.startsWith("default-") ? `random-${id}` : id;
      return Object.fromEntries(
        Object.entries(tables).map(([name, rows]) => [
          name,
          rows.map((row) => ({
            ...row,
            ...(name === "lists" ? { id: old(row.id) } : {}),
            ...("list_id" in row ? { list_id: old(row.list_id) } : {}),
          })),
        ]),
      );
    };

    test("goes into the lists this device has, or will make", async () => {
      const old = await device();
      await old.runAsync("UPDATE lists SET created_at = ?, updated_at = ?", [T1, T1]);
      await study(old, 3, T2);
      await addCard(old, "theirs");
      const file = withOldIds(await backup(old));
      const here = await device();
      const empty = create();
      open.push(empty);
      const [lists, entries] = [await count(here, "lists"), await count(here, "list_entries")];
      for (const db of [here, empty]) {
        await restore(db, file);
        await openLists(db);
        expect(await count(db, "lists")).toBe(lists);
        expect(await count(db, "list_entries")).toBe(entries);
        expect(await list(db)).toEqual(studied(3));
        expect(await db.getAllAsync("SELECT id, list_id FROM srs_cards")).toEqual([
          { id: "theirs", list_id: N5 },
        ]);
      }
    });

    test("keeps the settings and place of the one in use, if it holds a list twice", async () => {
      const [old, here] = [await device(), await device()];
      await old.runAsync("UPDATE lists SET created_at = ?, updated_at = ?", [T1, T1]);
      await study(old, 3, T2);
      const file = withOldIds(await backup(old));
      const later = "2026-07-01T00:00:00.000Z";
      const untouched = { study_position: 0, configured: 0, created_at: later, updated_at: later };
      const twin = file.lists
        .filter((row) => row.is_default)
        .map((row) => ({ ...row, ...untouched, id: `${row.id}-2` }));
      const lists = await count(here, "lists");
      await restore(here, { ...file, lists: [...twin, ...file.lists] });
      expect(await count(here, "lists")).toBe(lists);
      expect(await list(here)).toEqual(studied(3));
    });

    test("costs only the rows that are damaged", async () => {
      const here = await device();
      const file = withOldIds(await backup(here));
      file.lists[0] = { ...file.lists[0], name: null };
      const damaged = { ...file, game_scores: { not: "rows" } };
      const result = await importBackup(here, JSON.stringify({ version: 1, tables: damaged }));
      expect(result.failed.map(({ table }) => table)).toEqual(["game_scores"]);
      expect(result.succeeded).toContain("lists");
    });

    test("counts each thing that is no row, and restores all the rest", async () => {
      const [old, here] = [await device(), await device()];
      await study(old, 3, T1);
      await addCard(old, "theirs");
      const file = withOldIds(await backup(old));
      const noRows = [null, 7, "x", ["a"]];
      for (const table of ["lists", "list_entries", "srs_cards"])
        file[table].splice(1, 0, ...noRows);
      const result = await importBackup(here, JSON.stringify({ version: 1, tables: file }));
      expect(result.failed).toEqual([]);
      expect(result.refusedRows).toBe(3 * noRows.length);
      expect(await list(here)).toEqual(studied(3));
      expect(await words(here)).toEqual(KANJI);
      expect(await count(here, `srs_cards WHERE list_id = '${N5}'`)).toBe(1);
    });

    test("restores a list that has no id, and takes no row for one of it", async () => {
      for (const id of [null, undefined]) {
        const [old, here] = [await device(), await device()];
        await study(old, 3, T1);
        await addCard(old, "own");
        const file = withOldIds(await backup(old));
        const n5 = file.lists.find((row) => row.name === "JLPT N5 Kanji");
        file.lists = [{ ...n5, id }, file.lists.find((row) => row !== n5)];
        file.srs_cards = [{ ...file.srs_cards[0], list_id: null }, null, 7];
        const word = file.list_entries[0];
        file.list_entries = [
          7,
          7,
          { ...word, list_id: undefined },
          { ...word, id: "b", list_id: id },
        ];
        file.practice_events = [null];
        const result = await importBackup(here, JSON.stringify({ version: 1, tables: file }));
        // Two things among the cards, all four words and the one answer.
        expect(result.refusedRows).toBe(7);
        expect(result.succeeded).toEqual(expect.arrayContaining(["lists", "srs_cards"]));
        expect(await list(here)).toEqual(studied(3));
        expect(await words(here)).toEqual(KANJI);
        expect(await here.getAllAsync("SELECT id, list_id FROM srs_cards")).toEqual([
          { id: "own", list_id: null },
        ]);
        // The other list was made along with that one, so it is still a built-in one.
        expect(await count(here, "lists WHERE id NOT LIKE 'default-%'")).toBe(0);
      }
    });

    test("keeps a list with its words if a copy of it has a damaged date", async () => {
      const [old, here] = [await device(), await device()];
      await study(old, 3, T1);
      await addCard(old, "theirs");
      const file = withOldIds(await backup(old));
      const n5 = file.lists.find((row) => row.name === "JLPT N5 Kanji");
      file.lists.push({ ...n5, study_position: 2, created_at: T1, updated_at: T2 });
      await restore(here, file);
      expect(await list(here)).toEqual(studied(2));
      expect(await words(here)).toEqual(KANJI);
      expect(await count(here, `srs_cards WHERE list_id = '${N5}'`)).toBe(1);
      expect(await count(here, "lists WHERE id NOT LIKE 'default-%'")).toBe(0);
    });

    test("leaves the user a list of their own that was only named like one", async () => {
      const here = await device();
      const file = withOldIds(await backup(here));
      file.lists.push({ ...file.lists[0], id: "own", name: "JLPT N5 Kanji", created_at: T1 });
      file.list_entries.push({ ...file.list_entries[0], id: "word", list_id: "own" });
      await restore(here, file);
      await openLists(here);
      expect(
        await here.getAllAsync("SELECT id, is_default FROM lists WHERE name = 'JLPT N5 Kanji'"),
      ).toEqual(
        expect.arrayContaining([
          { id: "own", is_default: 0 },
          { id: N5, is_default: 1 },
        ]),
      );
      expect(await count(here, "list_entries WHERE list_id = 'own'")).toBe(1);
    });
  });

  describe("a backup made while the built-in lists were deleted", () => {
    test("deletes neither the lists here nor their words", async () => {
      const [old, here] = [await device(), await device()];
      await study(here, 2, T1);
      await old.runAsync(
        "INSERT INTO lists (id, name, created_at, updated_at) VALUES ('mine', 'mine', ?, ?)",
        [T1, T1],
      );
      await restore(here, await backup(old));
      await deleteSelectedData(old, null, new Set(["lists"]));
      const live = await count(here, "lists WHERE deleted_at IS NULL");
      await restore(here, await backup(old));
      // The deletion of a list of the user's own still counts.
      expect(await count(here, "lists WHERE deleted_at IS NULL")).toBe(live - 1);
      expect(await words(here)).toEqual(KANJI);
      expect(await list(here)).toEqual(studied(2));
    });

    test("does not delete them on the same device once they are made anew", async () => {
      const here = await device();
      await deleteSelectedData(here, null, new Set(["lists"]));
      const file = await backup(here);
      await openLists(here);
      const before = await everything(here);
      await restore(here, file);
      expect(await everything(here)).toEqual(before);
    });

    test("leaves an empty device to make them, with their cards", async () => {
      const old = await device();
      await addCard(old, "theirs");
      await deleteSelectedData(old, null, new Set(["lists"]));
      const empty = create();
      open.push(empty);
      await restore(empty, await backup(old));
      await openLists(empty);
      expect(await words(empty)).toEqual(KANJI);
      expect(await empty.getAllAsync("SELECT list_id FROM srs_cards")).toEqual([{ list_id: N5 }]);
    });
  });

  test("lists deleted here come back from an older backup, as ordinary ones do", async () => {
    const [old, here] = [await device(), await device()];
    const all = await count(here, "list_entries");
    const files = [await backup(old), await backup(here)];
    for (const file of files) {
      await deleteSelectedData(here, null, new Set(["lists"]));
      await restore(here, file);
      expect(await count(here, "lists WHERE deleted_at IS NOT NULL")).toBe(0);
      expect(await count(here, "list_entries WHERE deleted_at IS NULL")).toBe(all);
      expect(await words(here)).toEqual(KANJI);
    }
  });

  describe("lists that are already doubled", () => {
    test("are repaired when Lists opens, with their cards, settings and place", async () => {
      const here = await device();
      const all = await count(here, "list_entries");
      await study(here, 3, T1);
      await here.runAsync(
        "INSERT INTO lists (id, name, created_at, updated_at) VALUES ('mine', 'mine', ?, ?)",
        [T1, T1],
      );
      for (const id of ["a", "b"]) {
        await addCard(here, id);
        await here.runAsync(
          "INSERT INTO list_entries (id, list_id, entry_id, added_at) VALUES (?, 'mine', 1, ?)",
          [id, T1],
        );
      }
      await double(here);
      await openLists(here);
      const once = await everything(here);
      // The user's own list is not touched.
      expect(await count(here, "list_entries")).toBe(all + 2);
      expect(await words(here)).toEqual(KANJI);
      expect(await list(here)).toEqual(studied(3));
      expect(await count(here, "srs_cards WHERE deleted_at IS NULL")).toBe(2);
      await openLists(here);
      expect(await everything(here)).toEqual(once);
    });

    test("go on at the word the learner got to while they were doubled", async () => {
      const here = await device();
      await double(here);
      const drizzle = getUserDrizzle(here);
      const next = () => nextSequentialCards(drizzle, N5, 9, async (rows) => rows);
      const kanji = async () => (await next()).map((row) => row.kanji_literal);
      const entries = await next();
      expect(entries.map((row) => row.kanji_literal).join("")).toBe("日日月月火火水水");
      // One of the two 月 is failed, and only one 火 has been asked.
      for (const [i, correct] of [true, true, false, true, true].entries())
        await answerInPlace(drizzle, N5, entries[i].id, correct);
      expect(await kanji()).toEqual(["月", "火", "水", "水"]);

      // Cut off before the words are gone, then done again.
      const doubled = await everything(here);
      const cutOff = withStatements(here, (own) => ({
        runAsync: async (sql, params) => {
          if (sql.startsWith("DELETE FROM list_entries")) throw new Error("killed");
          return own.runAsync(sql, params);
        },
      }));
      await expect(dropDoubledWords(cutOff)).rejects.toThrow("killed");
      expect(await everything(here)).toEqual(doubled);
      await dropDoubledWords(here);
      const once = await everything(here);
      expect(await kanji()).toEqual(["月", "水"]);
      // Up to 日, as 月 was failed.
      expect(await list(here)).toMatchObject({ study_position: 1 });
      expect(await words(here)).toEqual(KANJI);
      await dropDoubledWords(here);
      expect(await everything(here)).toEqual(once);
      await answerInPlace(drizzle, N5, (await next())[0].id, true);
      expect(await list(here)).toMatchObject({ study_position: 3 });
    });

    test("keep the place behind a first word that was failed", async () => {
      const here = await device();
      await double(here);
      const drizzle = getUserDrizzle(here);
      const next = () => nextSequentialCards(drizzle, N5, 9, async (rows) => rows);
      const kanji = async () => (await next()).map((row) => row.kanji_literal);
      for (const [i, { id }] of (await next()).slice(0, 6).entries())
        await answerInPlace(drizzle, N5, id, i > 1);
      expect(await kanji()).toEqual(["日", "日", "水", "水"]);
      await dropDoubledWords(here);
      expect(await list(here)).toMatchObject({ study_position: 0 });
      expect(await kanji()).toEqual(["日", "水"]);
    });

    test("keep the place when an answer from before the repair is taken back", async () => {
      const here = await device();
      await double(here);
      const drizzle = getUserDrizzle(here);
      const next = () => nextSequentialCards(drizzle, N5, 9, async (rows) => rows);
      const entries = await next();
      for (const { id } of entries.slice(0, 4)) await answerInPlace(drizzle, N5, id, true);
      const last = await answerInPlace(drizzle, N5, entries[4].id, true);
      await dropDoubledWords(here);
      await undoInPlace(drizzle, N5, last);
      expect((await next()).map((row) => row.kanji_literal)).toEqual(["火", "水"]);
    });

    test("keep the place when the two copies are in different orders", async () => {
      const here = await device();
      await here.runAsync(
        `INSERT INTO list_entries (id, list_id, entry_id, kanji_literal, added_at, position)
         SELECT id || '-b', list_id, entry_id, kanji_literal, added_at || 'b', (position + 2) % 3
         FROM list_entries WHERE list_id = ? AND position < 3`,
        [N5],
      );
      const drizzle = getUserDrizzle(here);
      const next = async () =>
        (await nextSequentialCards(drizzle, N5, 9, async (rows) => rows)).map(
          (row) => row.kanji_literal,
        );
      const entries = await nextSequentialCards(drizzle, N5, 9, async (rows) => rows);
      expect(entries.map((row) => row.kanji_literal).join("")).toBe("日月月火火日水");
      for (const { id } of entries.slice(0, 6)) await answerInPlace(drizzle, N5, id, true);
      expect(await next()).toEqual(["水"]);
      await dropDoubledWords(here);
      expect(await next()).toEqual(["水"]);
      expect(await list(here)).toMatchObject({ study_position: 3 });
    });

    // An older build made no note of the word. It logged the answers to words, but none to a
    // kanji, so the few that a kanji list has since do not say how far it was studied.
    const WORDS = makeDefaultListId("JLPT N5 Words");
    test.each([
      ["before it was doubled", WORDS, "flashcard", 3, 3],
      ["after it was doubled", WORDS, "flashcard", 2, 2],
      ["and only a game was played", WORDS, "typing_game", 1, 3],
      ["and nothing was logged", WORDS, "flashcard", 0, 3],
      ["in a kanji list without answers", N5, "flashcard", 0, 3],
      ["in a kanji list with an answer from later", N5, "flashcard", 1, 3],
    ])("find the place counted %s", async (_when, id, mode, answered, place) => {
      const [here, other, empty] = [await device(), await device(), create()];
      open.push(empty);
      await double(here);
      await study(here, 3, T1, id);
      for (let word = 1; word <= answered; word++)
        await here.runAsync(
          `INSERT INTO practice_events
             (id, entry_id, kanji_literal, list_id, practice_mode, correct, reviewed_at)
           SELECT ?, entry_id, kanji_literal, list_id, ?, 1, ? FROM list_entries
           WHERE list_id = ? GROUP BY position ORDER BY position LIMIT 1 OFFSET ?`,
          [`answer ${word}`, mode, T1, id, word - 1],
        );
      const file = await backup(here);
      await openLists(here);
      for (const db of [other, empty]) await restore(db, file);
      for (const db of [here, other, empty]) expect(await list(db, id)).toEqual(studied(place));
    });

    test("bring a count beyond their last word back to the word it stood for", async () => {
      const here = await device();
      await double(here);
      await study(here, 6, T1);
      const other = await device();
      await restore(other, await backup(here));
      await openLists(here);
      for (const db of [here, other]) expect(await list(db)).toEqual(studied(3));
    });
  });
});
