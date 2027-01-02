import { describe, test, expect, beforeEach, afterAll, vi } from "vitest";
import { createMigratedDb, createTestDb } from "@/test/test-db";
import { getUserDrizzle } from "@/db/drizzle";
import type { UserDrizzle } from "@/db/drizzle";
import {
  addEntryToList,
  removeEntryFromList,
  getEntryListIds,
  addKanjiToList,
  removeKanjiFromList,
  getKanjiListIds,
} from "./quick-bookmark";
import { generateId } from "@/db/helpers";
import { hydrateUserStores } from "@/lib/hydrate-user-stores";
import { useBookmarkStore } from "@/stores/bookmarks";
import { useListsStore } from "@/stores/lists";
import type { WrappedUserDb } from "@/db/user-db";

let rawDb: WrappedUserDb & { close: () => void };
let db: UserDrizzle;

beforeEach(() => {
  if (rawDb) rawDb.close();
  rawDb = createTestDb();
  db = getUserDrizzle(rawDb);
  // Reset bookmark store
  useBookmarkStore.setState({ bookmarkedIds: new Set(), listIdsByKey: new Map() });
});

afterAll(() => {
  if (rawDb) rawDb.close();
});

// Helper: create a user list
async function createList(id: string, name: string, isDefault = false) {
  const now = new Date().toISOString();
  await rawDb.runAsync(
    "INSERT INTO lists (id, name, is_default, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
    [id, name, isDefault ? 1 : 0, now, now],
  );
}

// Helper: add entry to a default list (bypassing quick-bookmark to simulate seed data)
async function seedDefaultListEntry(listId: string, entryId: number) {
  const now = new Date().toISOString();
  await rawDb.runAsync(
    "INSERT INTO list_entries (id, list_id, entry_id, added_at, updated_at) VALUES (?, ?, ?, ?, ?)",
    [generateId(), listId, entryId, now, now],
  );
}

// ─── Entry bookmarking ───

describe("addEntryToList", () => {
  test("adds entry and updates bookmark store", async () => {
    await createList("my-list", "My List");
    await addEntryToList(db, 1001, "my-list");

    const ids = await getEntryListIds(db, 1001);
    expect(ids).toEqual(["my-list"]);
    expect(useBookmarkStore.getState().bookmarkedIds.has("e:1001")).toBe(true);
  });
});

describe("where a new word goes", () => {
  test("after words that came from the cloud without a position", async () => {
    await createList("my-list", "My List");
    for (const id of ["a", "b"])
      await rawDb.runAsync(
        "INSERT INTO list_entries (id, list_id, entry_id, added_at) VALUES (?, 'my-list', 1, 'then')",
        [id],
      );
    await addEntryToList(db, 1001, "my-list");
    await addEntryToList(db, 1002, "my-list");
    const positions = await rawDb.getAllAsync(
      "SELECT entry_id, position FROM list_entries WHERE entry_id > 1000 ORDER BY position",
    );
    expect(positions).toEqual([
      { entry_id: 1001, position: 2 },
      { entry_id: 1002, position: 3 },
    ]);
  });
});

describe("removeEntryFromList", () => {
  test("removes entry and clears bookmark store when no lists remain", async () => {
    await createList("my-list", "My List");
    await addEntryToList(db, 1001, "my-list");
    expect(useBookmarkStore.getState().bookmarkedIds.has("e:1001")).toBe(true);

    await removeEntryFromList(db, 1001, "my-list");
    expect(useBookmarkStore.getState().bookmarkedIds.has("e:1001")).toBe(false);
  });

  test("keeps bookmark when entry is still in another user list", async () => {
    await createList("list-a", "List A");
    await createList("list-b", "List B");
    await addEntryToList(db, 1001, "list-a");
    await addEntryToList(db, 1001, "list-b");

    await removeEntryFromList(db, 1001, "list-a");
    expect(useBookmarkStore.getState().bookmarkedIds.has("e:1001")).toBe(true);

    await removeEntryFromList(db, 1001, "list-b");
    expect(useBookmarkStore.getState().bookmarkedIds.has("e:1001")).toBe(false);
  });

  test("clears bookmark even when entry exists in a default list", async () => {
    await createList("default-jlpt-n5", "JLPT N5", true);
    await createList("my-list", "My List");
    await seedDefaultListEntry("default-jlpt-n5", 1001);
    await addEntryToList(db, 1001, "my-list");

    // Entry is in both default and user list — bookmarked
    expect(useBookmarkStore.getState().bookmarkedIds.has("e:1001")).toBe(true);

    // Remove from user list — should unbookmark even though default list still has it
    await removeEntryFromList(db, 1001, "my-list");
    expect(useBookmarkStore.getState().bookmarkedIds.has("e:1001")).toBe(false);
  });
});

describe("getEntryListIds", () => {
  test("excludes default lists", async () => {
    await createList("default-jlpt-n5", "JLPT N5", true);
    await createList("my-list", "My List");
    await seedDefaultListEntry("default-jlpt-n5", 1001);
    await addEntryToList(db, 1001, "my-list");

    const ids = await getEntryListIds(db, 1001);
    expect(ids).toEqual(["my-list"]);
  });

  test("excludes soft-deleted entries", async () => {
    await createList("my-list", "My List");
    await addEntryToList(db, 1001, "my-list");
    await removeEntryFromList(db, 1001, "my-list");

    const ids = await getEntryListIds(db, 1001);
    expect(ids).toEqual([]);
  });
});

// ─── Kanji bookmarking ───

describe("addKanjiToList", () => {
  test("adds kanji and updates bookmark store", async () => {
    await createList("my-list", "My List");
    await addKanjiToList(db, "食", "my-list");

    const ids = await getKanjiListIds(db, "食");
    expect(ids).toEqual(["my-list"]);
    expect(useBookmarkStore.getState().bookmarkedIds.has("k:食")).toBe(true);
  });
});

describe("removeKanjiFromList", () => {
  test("clears bookmark even when kanji exists in a default list", async () => {
    await createList("default-kanji", "Default Kanji", true);
    await createList("my-list", "My List");

    // Seed into default list
    const now = new Date().toISOString();
    await rawDb.runAsync(
      "INSERT INTO list_entries (id, list_id, entry_id, kanji_literal, added_at, updated_at) VALUES (?, ?, 0, ?, ?, ?)",
      [generateId(), "default-kanji", "食", now, now],
    );

    await addKanjiToList(db, "食", "my-list");
    expect(useBookmarkStore.getState().bookmarkedIds.has("k:食")).toBe(true);

    await removeKanjiFromList(db, "食", "my-list");
    expect(useBookmarkStore.getState().bookmarkedIds.has("k:食")).toBe(false);
  });
});

// ─── Showing the bookmark before the write lands ───

/**
 * Saving a word used to wait on a MAX(position), two INSERTs and, on the way
 * out, two UPDATEs and a SELECT before the button could change. These pin the
 * order: the store moves first, and goes back if the write throws.
 */
describe("the store moves before the database does", () => {
  test("an entry is bookmarked before its insert finishes", async () => {
    await createList("my-list", "My List");
    let bookmarkedDuringWrite = false;
    const watched = new Proxy(db, {
      get(target, prop, receiver) {
        bookmarkedDuringWrite ||= useBookmarkStore.getState().bookmarkedIds.has("e:1001");
        return Reflect.get(target, prop, receiver) as unknown;
      },
    }) as UserDrizzle;

    await addEntryToList(watched, 1001, "my-list");
    expect(bookmarkedDuringWrite).toBe(true);
  });

  test("a failed insert puts the store back", async () => {
    await createList("my-list", "My List");
    const broken = {
      insert: () => {
        throw new Error("no room on disk");
      },
      select: db.select.bind(db),
    } as unknown as UserDrizzle;

    await expect(addEntryToList(broken, 1001, "my-list")).rejects.toThrow("no room on disk");
    expect(useBookmarkStore.getState().bookmarkedIds.has("e:1001")).toBe(false);
  });

  test("a failed removal puts the store back", async () => {
    await createList("my-list", "My List");
    await addEntryToList(db, 1001, "my-list");
    const broken = {
      update: () => {
        throw new Error("database is locked");
      },
    } as unknown as UserDrizzle;

    await expect(removeEntryFromList(broken, 1001, "my-list")).rejects.toThrow(
      "database is locked",
    );
    expect(useBookmarkStore.getState().bookmarkedIds.has("e:1001")).toBe(true);
  });
});

describe("the screen and the database agree", () => {
  const shown = () => ({
    lists: [...(useBookmarkStore.getState().listIdsByKey.get("e:1001") ?? [])],
    count: useListsStore.getState().lists.find((l) => l.id === "one")?.entryCount,
  });

  test.each([
    ["adding", addEntryToList, ["one"], 1],
    ["removing", removeEntryFromList, [], 0],
  ])("when %s is refused at the card, after the entry", async (_name, write, lists, count) => {
    await createList("one", "One");
    if (write === removeEntryFromList) await addEntryToList(db, 1001, "one");
    await useListsStore.getState().load(rawDb);
    const refuseCards =
      <T extends unknown[], R>(run: (sql: string, ...rest: T) => Promise<R>) =>
      async (sql: string, ...rest: T) => {
        if (/^(insert|update).*srs_cards/i.test(sql)) throw new Error("refused");
        return run(sql, ...rest);
      };
    const refusing = getUserDrizzle({
      ...rawDb,
      runAsync: refuseCards(rawDb.runAsync),
      getAllAsync: refuseCards(rawDb.getAllAsync) as WrappedUserDb["getAllAsync"],
    });
    await expect(write(refusing, 1001, "one")).rejects.toThrow();
    expect(await getEntryListIds(db, 1001)).toEqual(lists);
    expect(shown()).toEqual({ lists, count });
  });

  test("when a word is saved while the bookmarks are being read", async () => {
    await createList("one", "One");
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const slow = {
      ...rawDb,
      getAllAsync: async (sql: string, params?: unknown[]) => {
        const rows = await rawDb.getAllAsync(sql, params);
        await held;
        return rows;
      },
    } as WrappedUserDb;
    const loading = useBookmarkStore.getState().load(slow);
    await addEntryToList(db, 1001, "one");
    release();
    await loading;
    expect(shown().lists).toEqual(["one"]);
  });

  test("after quick taps on several words, with some writes refused and the stores reloading", async () => {
    let seed = 5;
    const random = (n: number) => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return (seed >> 8) % n;
    };
    const tick = () => new Promise((resolve) => setImmediate(resolve));
    const words = [
      { key: "e:1", add: addEntryToList, remove: removeEntryFromList, id: 1 },
      { key: "e:2", add: addEntryToList, remove: removeEntryFromList, id: 2 },
      { key: "k:食", add: addKanjiToList, remove: removeKanjiFromList, id: "食" },
    ] as const;
    await createList("one", "One");
    await createList("two", "Two");

    for (let round = 0; round < 250; round++) {
      await rawDb.runAsync("DELETE FROM list_entries");
      await rawDb.runAsync("DELETE FROM srs_cards");
      await addEntryToList(db, 1, "one");
      // As the app starts: nothing read yet, and taps do not wait for it.
      useBookmarkStore.setState({ bookmarkedIds: new Set(), listIdsByKey: new Map() });
      useListsStore.setState({ lists: [] });
      const slow =
        <R>(run: (sql: string, params?: unknown[]) => Promise<R>) =>
        async (sql: string, params?: unknown[]) => {
          for (let wait = random(4); wait > 0; wait--) await tick();
          if (/^(insert|update)/i.test(sql) && random(7) === 0) throw new Error("refused");
          return run(sql, params);
        };
      const slowDb = {
        ...rawDb,
        runAsync: slow(rawDb.runAsync),
        getAllAsync: slow(rawDb.getAllAsync),
      } as WrappedUserDb;
      const taps: Promise<unknown>[] = [hydrateUserStores(slowDb)];
      for (let wait = random(12); wait > 0; wait--) await tick();
      for (let tap = 2 + random(7); tap > 0; tap--) {
        const word = words[random(3)];
        const list = ["one", "two"][random(2)];
        const held = useBookmarkStore.getState().listIdsByKey.get(word.key)?.has(list);
        const write = held ? word.remove : word.add;
        taps.push(write(getUserDrizzle(slowDb), word.id as never, list).catch(() => {}));
        if (random(3) === 0) taps.push(hydrateUserStores(slowDb));
        if (random(2)) await tick();
      }
      await Promise.all(taps);

      const rows = await rawDb.getAllAsync<{ list: string; key: string }>(
        `SELECT list_id AS list, COALESCE('k:' || kanji_literal, 'e:' || entry_id) AS key
         FROM list_entries WHERE deleted_at IS NULL`,
      );
      const onScreen = [...useBookmarkStore.getState().listIdsByKey].flatMap(([key, lists]) =>
        [...lists].map((list) => `${key} ${list}`),
      );
      expect(onScreen.sort()).toEqual(rows.map((r) => `${r.key} ${r.list}`).sort());
      for (const list of useListsStore.getState().lists) {
        const held = rows.filter((r) => r.list === list.id);
        expect(list.entryCount).toBe(held.length);
        expect(list.kanjiCount).toBe(held.filter((r) => r.key.startsWith("k:")).length);
      }
    }
  });

  test("when the bookmarks are read during a save that takes long, which they do not wait for", async () => {
    await createList("one", "One");
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const slow = getUserDrizzle({
      ...rawDb,
      getAllAsync: async (sql, params) => {
        await held;
        return rawDb.getAllAsync(sql, params);
      },
    });
    const saving = addEntryToList(slow, 1001, "one");
    await useBookmarkStore.getState().load(rawDb);
    expect(shown().lists).toEqual(["one"]);
    release();
    await saving;
    expect(shown().lists).toEqual(["one"]);
  });

  test("a review session's own list does not make a word look saved", async () => {
    await createList("_smart_one", "Smart Review");
    await seedDefaultListEntry("_smart_one", 1001);
    await useBookmarkStore.getState().load(rawDb);
    expect(shown().lists).toEqual([]);
    expect(await getEntryListIds(db, 1001)).toEqual([]);
  });
});

describe("which lists hold a key", () => {
  test("an entry in two lists stays bookmarked after leaving one", async () => {
    await createList("one", "One");
    await createList("two", "Two");
    await addEntryToList(db, 1001, "one");
    await addEntryToList(db, 1001, "two");

    await removeEntryFromList(db, 1001, "one");

    expect(useBookmarkStore.getState().bookmarkedIds.has("e:1001")).toBe(true);
    expect([...(useBookmarkStore.getState().listIdsByKey.get("e:1001") ?? [])]).toEqual(["two"]);
  });

  test("it stops being bookmarked when the last list lets it go", async () => {
    await createList("one", "One");
    await addEntryToList(db, 1001, "one");

    await removeEntryFromList(db, 1001, "one");

    expect(useBookmarkStore.getState().bookmarkedIds.has("e:1001")).toBe(false);
    expect(useBookmarkStore.getState().listIdsByKey.has("e:1001")).toBe(false);
  });
});

/**
 * Two toggles of the same word in flight at once: the first to finish must
 * not reconcile against a database that has not yet heard about the second.
 */
describe("two saves of the same word at once", () => {
  test("the later one survives the earlier one's reconcile", async () => {
    await createList("one", "One");
    await createList("two", "Two");
    await addEntryToList(db, 1001, "one");

    // An insert that does not land until we say so.
    let release!: () => void;
    const landed = new Promise<void>((resolve) => {
      release = resolve;
    });
    const held = new Proxy(db, {
      get(target, prop, receiver) {
        if (prop !== "insert") return Reflect.get(target, prop, receiver) as unknown;
        return (...args: unknown[]) => {
          const builder = (target.insert as (...a: unknown[]) => unknown)(...args) as {
            values: (...a: unknown[]) => { onConflictDoNothing: () => Promise<unknown> };
          };
          return {
            values: (...rows: unknown[]) => ({
              onConflictDoNothing: async () => {
                await landed;
                return builder.values(...rows).onConflictDoNothing();
              },
            }),
          };
        };
      },
    }) as UserDrizzle;

    // What the button would show, every time the store moves.
    const shown: boolean[] = [];
    const unsubscribe = useBookmarkStore.subscribe((state) =>
      shown.push(state.bookmarkedIds.has("e:1001")),
    );

    const adding = addEntryToList(held, 1001, "two");
    await removeEntryFromList(db, 1001, "one");
    release();
    await adding;
    unsubscribe();

    expect(useBookmarkStore.getState().bookmarkedIds.has("e:1001")).toBe(true);
    expect([...(useBookmarkStore.getState().listIdsByKey.get("e:1001") ?? [])]).toEqual(["two"]);
    // And it never blinked off on the way: the word was saved throughout.
    expect(shown).not.toContain(false);
  });
});

/** Taps do not wait for each other, and a write takes several statements. */
describe("toggling faster than the database writes", () => {
  let slow: UserDrizzle;

  beforeEach(async () => {
    await createList("one", "One");
    await useListsStore.getState().load(rawDb);
    const later = <T>(run: () => Promise<T>) =>
      new Promise<T>((resolve, reject) => setImmediate(() => run().then(resolve, reject)));
    slow = getUserDrizzle({
      ...rawDb,
      getAllAsync: (sql, params) => later(() => rawDb.getAllAsync(sql, params)),
      runAsync: (sql, params) => later(() => rawDb.runAsync(sql, params)),
    });
  });

  const live = async (table: "list_entries" | "srs_cards") =>
    (await rawDb.getAllAsync(`SELECT id FROM ${table} WHERE deleted_at IS NULL`)).length;

  test.each([
    ["on, off", [true, false], 0],
    ["on, off, on", [true, false, true], 1],
    ["on, on", [true, true], 1],
    ["on, off, on, off", [true, false, true, false], 0],
  ])("%s leaves what the last tap asked for", async (_name, taps, expected) => {
    for (const [add, remove, id] of [
      [addEntryToList, removeEntryFromList, 1001],
      [addKanjiToList, removeKanjiFromList, "食"],
    ] as const) {
      await rawDb.runAsync("DELETE FROM list_entries");
      await rawDb.runAsync("DELETE FROM srs_cards");
      useBookmarkStore.setState({ bookmarkedIds: new Set(), listIdsByKey: new Map() });
      useListsStore.getState().updateList("one", { entryCount: 0 });

      await Promise.all(taps.map((on) => (on ? add : remove)(slow, id as never, "one")));
      expect(await live("list_entries")).toBe(expected);
      expect(await live("srs_cards")).toBe(expected);
      expect(useBookmarkStore.getState().bookmarkedIds.size).toBe(expected);
      expect(useListsStore.getState().lists[0].entryCount).toBe(expected);
    }
  });
});

describe("which lists of the user have a word", () => {
  test("is found without a look at the words of the built-in lists", async () => {
    const raw = createMigratedDb();
    const plan = (sql: string, params: unknown[]) =>
      (raw.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...params) as { detail: string }[])
        .map(({ detail }) => detail)
        .join("\n");
    const asked: string[] = [];
    const db = createTestDb(raw);
    const { getAllAsync } = db;
    db.getAllAsync = ((sql: string, params: unknown[] = []) => {
      if (/"list_entries"/.test(sql)) asked.push(plan(sql, params));
      return getAllAsync(sql, params as any);
    }) as typeof getAllAsync;
    await getEntryListIds(getUserDrizzle(db), 1001);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatch(
      /list_entries USING INDEX idx_list_entries_list_position \(list_id=\?/,
    );
  });
});
