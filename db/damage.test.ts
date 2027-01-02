/**
 * Databases that a build with its journal in memory damaged: that build's setting, writes
 * cut off half way, and then the shipping provider and recovery screen on what is left.
 */
import Database from "better-sqlite3";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { Origin, type BrowserWindow } from "@/test/browser-windows";
import { Opfs, startWorker, type SqliteWorker } from "@/test/sqlite-worker";
import { connect, createSyncServer } from "@/test/sync-server";
import { createMigratedDb, createTestDb } from "@/test/test-db";
import { importBackup } from "@/lib/data-backup";
import { fileOfText, openBackup } from "@/lib/backup-reader";
import { attemptBackup } from "@/test/backup";
import { makeDefaultListId } from "@/lib/seed-default-lists";
import { nextSequentialCards } from "@/lib/study-place";
import { mergeWordsAddedTwice } from "./added-twice";
import { DamagedDatabaseError, repairOnce } from "./damage";
import { setDataOwner } from "./data-owner";
import { getUserDrizzle } from "./drizzle";
import { sync } from "./sync-engine";
import { MUTABLE_TABLES } from "./sync-helpers";
import type { WrappedUserDb } from "./user-db";

vi.mock("@/lib/sentry", () => ({ captureException: () => {} }));

const T = "2026-01-01T00:00:00.000Z";
const LATER = "2026-02-01T00:00:00.000Z";
const CARDS = 300;
const numbers = (n: number) =>
  `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${n})`;
const addCards = (prefix: string, n: number) =>
  `INSERT INTO srs_cards (id, entry_id, list_id, due, stability, difficulty, elapsed_days,
     scheduled_days, reps, lapses, state, front_mode, created_at, updated_at)
   ${numbers(n)} SELECT '${prefix}' || (i * 7919 % 10007), i, 'l', '${T}', 0, 0, 0, 0, 1, 0, 2,
     hex(zeroblob(100)), '${T}', '${T}' FROM n`;

const origins: Origin[] = [];
afterEach(() => {
  while (origins.length) origins.pop()!.dispose();
});

function browser(opfs: Opfs) {
  const origin = new Origin(opfs);
  origins.push(origin);
  return origin;
}

const RECOVERY = "Database Error";
const isSettled = (page: BrowserWindow) => page.userDb !== null || page.text.includes(RECOVERY);

async function openApp(opfs: Opfs, signedIn?: boolean) {
  const page = await browser(opfs).open("A");
  if (signedIn !== undefined) page.setSignedIn(signedIn);
  await vi.waitFor(() => expect(isSettled(page)).toBe(true), 10_000);
  return page;
}

async function onWorker<T>(opfs: Opfs, work: (worker: SqliteWorker) => Promise<T>): Promise<T> {
  const worker = await startWorker(opfs);
  try {
    await worker.open();
    await worker.execAsync("PRAGMA temp_store = MEMORY");
    return await work(worker);
  } finally {
    await worker.closeVfs();
  }
}

const USER = "user";
const syncWith = async (db: WrappedUserDb, server: Database.Database) => {
  const result = await sync(db, connect(server), { userId: USER });
  expect(result.error).toBeUndefined();
};

/** The database as the old build had it, before the write that is cut off. It has synced. */
let intact: Opfs;
let cloud: Buffer;
beforeAll(async () => {
  const opfs = new Opfs();
  const { userDb: db } = await openApp(opfs);
  await db!.runAsync(
    `INSERT INTO lists (id, name, created_at, updated_at) VALUES ('l', 'l', '${T}', '${T}')`,
  );
  await db!.runAsync(addCards("card-", CARDS));
  await setDataOwner(db!, USER);
  const server = createSyncServer();
  await syncWith(db!, server);
  cloud = server.serialize();
  await db!.runAsync("UPDATE sync_meta SET value = ? WHERE key = 'last_sync_completed_at'", [
    new Date(Date.now() - 2 * 86_400_000).toISOString(),
  ]);
  await db!.runAsync("PRAGMA application_id = 0");
  while (origins.length) origins.pop()!.dispose();
  intact = opfs.copy();
}, 30_000);

/** What the old build left of these writes when its page died, at up to `points` points. */
async function cutOff(writes: string[], points: number, before = intact): Promise<Opfs[]> {
  const opfs = before.copy();
  const changes = await onWorker(opfs, async (worker) => {
    await worker.execAsync("PRAGMA journal_mode = MEMORY");
    await worker.execAsync("PRAGMA cache_size = 10");
    const recorded = (opfs.changes = []) as NonNullable<Opfs["changes"]>;
    for (const sql of writes) await worker.execAsync(sql);
    opfs.changes = null;
    return recorded;
  });
  const left: Opfs[] = [];
  const now = before.copy();
  const step = Math.max(1, Math.floor(changes.length / points));
  changes.forEach((change, i) => {
    now.apply(change);
    if (i % step === 0) left.push(now.copy());
  });
  return left;
}

const isIntact = async (worker: SqliteWorker) =>
  (await worker.getAllAsync<{ integrity_check: string }>("PRAGMA integrity_check(1)"))[0]
    .integrity_check === "ok";
const isChecked = async (worker: SqliteWorker) =>
  (await worker.getAllAsync<{ application_id: number }>("PRAGMA application_id"))[0]
    .application_id !== 0;
/** Read past every index. */
const idsIn = async (db: Pick<WrappedUserDb, "getAllAsync">, table: string) =>
  (await db.getAllAsync<{ id: string }>(`SELECT id FROM ${table} NOT INDEXED`)).map(({ id }) => id);

/** The first of them for which `test` holds, a database that cannot be read counting as no. */
async function firstWhere(left: Opfs[], test: (worker: SqliteWorker) => Promise<boolean>) {
  for (const opfs of left)
    if (await onWorker(opfs.copy(), test).catch(() => false)) return opfs.copy();
  throw new Error("none of them");
}

const ADD_MANY = ["BEGIN", addCards("new-", 300), "COMMIT"];
const MOVE_ALL = [
  `UPDATE srs_cards SET back_mode = hex(zeroblob(60)), due = '${LATER}', updated_at = '${LATER}'`,
];
const ADD_BOOKS = [1, 2, 3].map(
  (i) => `INSERT INTO books (id, title, raw_content, created_at, updated_at)
    VALUES ('b${i}', 'Book', '${"text ".repeat(20)}', '${T}', '${T}')`,
);

/** One save each, of cards that grow and shrink, so that rows move between pages. */
const reviews = (first: number, n: number, date: string) =>
  Array.from({ length: n }, (_, i) => {
    const random = ((first + i) * 48271) % 2147483647;
    return `UPDATE srs_cards SET back_mode = hex(zeroblob(${random % 250})), updated_at = '${date}'
      WHERE entry_id = ${(random % CARDS) + 1}`;
  });
/** What a review cut off leaves of a database that has been in use, with pages unevenly full. */
async function cutOffReviews(points: number): Promise<Opfs[]> {
  const used = intact.copy();
  await onWorker(used, async (worker) => {
    await worker.execAsync("PRAGMA journal_mode = TRUNCATE");
    await worker.execAsync(["BEGIN", ...reviews(1, 300, T), "COMMIT"].join(";"));
  });
  return cutOff(reviews(2000, 80, LATER), points, used);
}

const damagedIndexes = async () =>
  firstWhere(await cutOff(ADD_BOOKS, 1000), async (worker) => {
    const lost = await worker.getAllAsync(
      `SELECT id FROM books NOT INDEXED WHERE id NOT IN
         (SELECT id FROM books INDEXED BY sqlite_autoindex_books_1 ORDER BY id)`,
    );
    return lost.length > 0;
  });
/** Opens, but has lost cards that were in it before the write. */
const damagedTable = async () =>
  firstWhere(await cutOff(MOVE_ALL, 60), async (worker) => {
    const cards = await worker
      .getAllAsync("SELECT id FROM srs_cards NOT INDEXED")
      .catch(() => null);
    return !(await isIntact(worker)) && cards !== null && cards.length < CARDS;
  });
async function unopenable() {
  for (const opfs of await cutOff(ADD_MANY, 60)) {
    const reads = (worker: SqliteWorker) => worker.getAllAsync("SELECT id FROM lists");
    if (
      await onWorker(opfs.copy(), reads)
        .catch(() => true)
        .then((r) => r === true)
    )
      return opfs;
  }
  throw new Error("none of them");
}

const KEY_INDEX = { sqlite_autoindex_list_entries_1: "id" };

/** Makes these indexes, each given with its column, lose some words of lists. */
async function loseWords(
  worker: Pick<SqliteWorker, "execAsync" | "getAllAsync">,
  ids: string[],
  indexes: Record<string, string>,
) {
  const lost = ids.map((id) => `'${id}'`).join(", ");
  for (const [index, column] of Object.entries(indexes)) {
    await worker.execAsync(
      `CREATE INDEX part ON list_entries(${column}) WHERE id NOT IN (${lost})`,
    );
    const roots = await worker.getAllAsync<{ name: string; rootpage: number }>(
      "SELECT name, rootpage FROM sqlite_master WHERE type = 'index'",
    );
    const rootOf = new Map(roots.map((row) => [row.name, row.rootpage]));
    const swap = (to: string, from: string) =>
      `UPDATE sqlite_master SET rootpage = ${rootOf.get(from)} WHERE name = '${to}';`;
    await worker.execAsync(
      `PRAGMA writable_schema = ON; ${swap(index, "part")} ${swap("part", index)}
       PRAGMA writable_schema = RESET; DROP INDEX part;`,
    );
  }
}

describe("a database damaged by an earlier build", () => {
  it.each([
    ["many new cards", () => cutOff(ADD_MANY, 30)],
    ["every card changed", () => cutOff(MOVE_ALL, 30)],
    ["new books", () => cutOff(ADD_BOOKS, 30)],
    ["reviews", () => cutOffReviews(100)],
  ])(
    "is whole when it is called repaired: %s",
    async (name, make) => {
      const said = { fine: 0, damaged: 0 };
      for (const opfs of await make()) {
        const file = opfs.copy();
        const outcome = await onWorker(file, async (worker) => {
          await worker.execAsync("PRAGMA journal_mode = TRUNCATE");
          const cards = await idsIn(worker, "srs_cards").catch(() => null);
          await repairOnce(worker);
          expect(await isIntact(worker)).toBe(true);
          expect(await isChecked(worker)).toBe(true);
          // No row of the table came or went, and none stored before the write is missing.
          const now = await idsIn(worker, "srs_cards");
          expect(now).toEqual(cards);
          expect(now.filter((id) => id.startsWith("card-"))).toHaveLength(CARDS);
        }).catch((err) => err);
        if (outcome === undefined) said.fine += 1;
        else expect(String(outcome)).toMatch(/damaged|malformed/);
        if (outcome !== undefined) said.damaged += 1;
      }
      expect(said.fine).toBeGreaterThan(0);
      if (name !== "new books") expect(said.damaged).toBeGreaterThan(0);
    },
    60_000,
  );

  it("is repaired without a word, once", async () => {
    const opfs = await damagedIndexes();
    const page = await openApp(opfs);
    expect(page.text).toBe("App");
    expect(page.alerts).toEqual([]);
    page.crash();
    const asked: string[] = [];
    await onWorker(opfs, async (worker) => {
      expect(await isIntact(worker)).toBe(true);
      const triggers = "SELECT name FROM sqlite_master WHERE type = 'trigger'";
      expect(await worker.getAllAsync(triggers)).toHaveLength(MUTABLE_TABLES.length);
      await repairOnce({
        ...worker,
        getAllAsync: (sql: string) => (asked.push(sql), worker.getAllAsync(sql)),
      } as SqliteWorker);
    });
    expect(asked).toEqual(["PRAGMA application_id"]);
  }, 60_000);

  it("is repaired by one of two windows", async () => {
    const opfs = await damagedIndexes();
    const origin = browser(opfs);
    const pages = [await origin.open("A"), await origin.open("B", { visible: false })];
    await vi.waitFor(() => expect(pages.filter((page) => page.userDb)).toHaveLength(1), 10_000);
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(pages.filter((page) => page.userDb)).toHaveLength(1);
    expect(pages.some((page) => page.text.includes(RECOVERY))).toBe(false);
    for (const page of pages) page.crash();
    await onWorker(opfs, async (worker) => expect(await isIntact(worker)).toBe(true));
  }, 60_000);

  it("is repaired before the built-in rows get their fixed ids", async () => {
    const opfs = await damagedIndexes();
    await onWorker(opfs, async (worker) => {
      // The starter book is one that the index has lost, so that SQLite cannot rename it yet.
      await worker.execAsync(`
        REINDEX idx_books_library;
        UPDATE books SET is_default = 1 WHERE rowid IN (SELECT rowid FROM books NOT INDEXED
          WHERE id NOT IN (SELECT id FROM books INDEXED BY sqlite_autoindex_books_1 ORDER BY id));
        DELETE FROM sync_meta WHERE key = 'remote_schema_version';
        DELETE FROM app_flags WHERE key = 'default_ids_migrated';
        INSERT INTO lists (id, name, is_default, created_at, updated_at)
          VALUES ('one', 'RTK Lesson 1', 1, '${T}', '${T}'), ('two', 'RTK Lesson 1', 1, '${T}', '${T}');
        INSERT INTO list_entries (id, list_id, entry_id, added_at, position)
          VALUES ('a', 'one', 1, '${T}', 0), ('b', 'two', 2, '${T}', 0);`);
      expect(await isIntact(worker)).toBe(false);
    });
    const page = await openApp(opfs);
    expect(page.text).toBe("App");
    page.crash();
    await onWorker(opfs, async (worker) => {
      expect(await isIntact(worker)).toBe(true);
      expect(await worker.getAllAsync("PRAGMA foreign_key_check")).toEqual([]);
      const flag = "SELECT value FROM app_flags WHERE key = 'default_ids_migrated'";
      expect(await worker.getAllAsync(flag)).toHaveLength(1);
      expect(await worker.getAllAsync("SELECT id FROM books WHERE is_default = 1")).toEqual([
        { id: makeDefaultListId("yume-juuya") },
      ]);
      const lists = "SELECT id FROM lists WHERE is_default = 1 AND deleted_at IS NULL";
      const id = makeDefaultListId("RTK Lesson 1");
      expect(await worker.getAllAsync(lists)).toEqual([{ id }]);
      expect(await worker.getAllAsync("SELECT id, list_id FROM list_entries ORDER BY id")).toEqual([
        { id: "a", list_id: id },
        { id: "b", list_id: id },
      ]);
    });
  }, 60_000);

  it("joins a built-in list that is there twice as if it had never been damaged", async () => {
    const name = "RTK Lesson 1";
    const opened = async (isDamaged: boolean) => {
      const opfs = intact.copy();
      await onWorker(opfs, async (worker) => {
        const words = (list: string, ids: number[]) =>
          ids.map((i) => `('${list}-${i}', '${list}', ${i}, '${T}', ${i}, '${T}')`).join(", ");
        await worker.execAsync(`
          DELETE FROM app_flags WHERE key = 'default_ids_migrated';
          INSERT INTO lists (id, name, is_default, study_position, created_at, updated_at) VALUES
            ('one', '${name}', 1, 0, '${T}', '${T}'), ('two', '${name}', 1, 4, '${T}', '${LATER}');
          INSERT INTO list_entries (id, list_id, entry_id, added_at, position, updated_at)
            VALUES ${words("two", [1, 2, 3, 4, 5, 6])}, ${words("one", [6, 5, 4, 3, 2, 1, 7])};`);
        if (isDamaged)
          await loseWords(worker, ["two-3", "one-7"], {
            ...KEY_INDEX,
            idx_list_entries_list_position: "list_id, position",
          });
        // An edit of a word: if the index has lost it, the table has it twice after this.
        await worker.execAsync(
          `INSERT INTO list_entries (id, list_id, entry_id, added_at, position, updated_at)
           VALUES ('two-3', 'two', 3, '${T}', 1.5, '${LATER}') ON CONFLICT(id) DO UPDATE SET
             position = excluded.position, updated_at = excluded.updated_at`,
        );
        expect(await isIntact(worker)).toBe(!isDamaged);
        expect(await idsIn(worker, "list_entries")).toHaveLength(isDamaged ? 14 : 13);
      });
      const page = await openApp(opfs);
      expect(page.text).toBe("App");
      const db = page.userDb!;
      expect(await db.getAllAsync("PRAGMA integrity_check")).toEqual([{ integrity_check: "ok" }]);
      return {
        lists: await db.getAllAsync(
          "SELECT id, study_position FROM lists WHERE is_default = 1 AND deleted_at IS NULL",
        ),
        words: await db.getAllAsync<{ entry_id: number }>(
          `SELECT id, list_id, entry_id, position, updated_at FROM list_entries
           WHERE deleted_at IS NULL ORDER BY position, added_at, id`,
        ),
        next: await nextSequentialCards(
          getUserDrizzle(db),
          makeDefaultListId(name),
          99,
          async (rows) => rows.map((row) => row.entry_id),
        ),
      };
    };
    const [never, repaired] = [await opened(false), await opened(true)];
    expect(repaired).toEqual(never);
    expect(repaired.lists).toMatchObject([{ id: makeDefaultListId(name) }]);
    expect(repaired.words.map((word) => word.entry_id)).toEqual([1, 3, 2, 4, 5, 6, 7]);
    expect(repaired.next).toEqual([5, 6, 7]);
  }, 60_000);

  it("is as it was, or repaired, if the repair is cut off", async () => {
    const before = await damagedIndexes();
    const opfs = before.copy();
    const changes = (opfs.changes = []) as NonNullable<Opfs["changes"]>;
    await onWorker(opfs, async (worker) => {
      await worker.execAsync("PRAGMA journal_mode = TRUNCATE");
      await worker.execAsync("PRAGMA cache_size = 10");
      await repairOnce(worker);
    });
    const seen = new Set<boolean>();
    const step = Math.ceil(changes.length / 40);
    const cuts = Array.from({ length: 40 }, (_, i) => Math.min(i * step, changes.length));
    for (const cut of new Set([...cuts, changes.length])) {
      const left = before.copy();
      for (const change of changes.slice(0, cut)) left.apply(change);
      await onWorker(left, async (worker) => {
        seen.add(await isIntact(worker));
        expect(await isIntact(worker)).toBe(await isChecked(worker));
        await repairOnce(worker);
        expect(await isIntact(worker)).toBe(true);
        expect(await idsIn(worker, "srs_cards")).toHaveLength(CARDS);
      });
    }
    expect(seen).toEqual(new Set([false, true]));
  }, 60_000);

  it("opens as before if there is no room to repair it, and is repaired later", async () => {
    const opfs = await damagedIndexes();
    opfs.quota = opfs.used();
    const page = await openApp(opfs);
    expect(page.text).toBe("App");
    page.crash();
    await onWorker(opfs, async (worker) => expect(await isChecked(worker)).toBe(false));
    opfs.quota = Infinity;
    (await openApp(opfs)).crash();
    await onWorker(opfs, async (worker) => {
      expect(await isIntact(worker)).toBe(true);
      expect(await isChecked(worker)).toBe(true);
    });
  }, 60_000);

  it("goes to the user if a row is in two pages, as copying the table would lose it", async () => {
    let found = 0;
    for (const opfs of await cutOffReviews(Infinity))
      await onWorker(opfs, async (worker) => {
        const before = await idsIn(worker, "srs_cards").catch(() => []);
        if (new Set(before).size < CARDS || before.length === CARDS) return;
        found++;
        await expect(repairOnce(worker)).rejects.toBeInstanceOf(DamagedDatabaseError);
        expect(await idsIn(worker, "srs_cards")).toEqual(before);
      });
    expect(found).toBeGreaterThan(0);
  }, 60_000);

  it("is as it was, and nobody is stopped, if it is closed during the check", async () => {
    for (const before of [intact, await damagedIndexes()]) {
      let closing: Promise<void> | null;
      let at = 0;
      do {
        const opfs = before.copy();
        const worker = await startWorker(opfs);
        await worker.open();
        let statements = 0;
        closing = null;
        const closeInTime = () => {
          if (statements++ === at) closing = worker.closeVfs();
        };
        await repairOnce({
          execAsync: (sql) => (closeInTime(), worker.execAsync(sql)),
          getAllAsync: (sql) => (closeInTime(), worker.getAllAsync(sql)),
        });
        await (closing ?? worker.closeVfs());
        if (closing)
          await onWorker(opfs, async (left) => {
            expect(await isChecked(left)).toBe(false);
            expect(await isIntact(left)).toBe(before === intact);
            expect(await idsIn(left, "srs_cards")).toHaveLength(CARDS);
          });
        at++;
      } while (closing);
      expect(at).toBeGreaterThan(3);
    }
  }, 60_000);

  it("opens if the check fails for a reason of its own", async () => {
    const execAsync = vi.fn(async () => {});
    const getAllAsync = async () => {
      throw new Error("Database not found");
    };
    await repairOnce({ execAsync, getAllAsync });
    expect(execAsync).not.toHaveBeenCalled();
  });
});

describe("a row that was added again because its index had lost it", () => {
  /** A book that the index does not know, and the same one again as `newer` says. */
  async function doubled(newer: { title: string; updated_at: string }) {
    const opfs = await damagedIndexes();
    const id = await onWorker(opfs, async (worker) => {
      await worker.execAsync("PRAGMA journal_mode = TRUNCATE");
      const [lost] = await worker.getAllAsync<{ id: string }>(
        `SELECT id FROM books NOT INDEXED WHERE id NOT IN
           (SELECT id FROM books INDEXED BY sqlite_autoindex_books_1 ORDER BY id)`,
      );
      // As sync writes a book, which is without its text.
      await worker.runAsync(
        `INSERT INTO books (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET title = excluded.title, updated_at = excluded.updated_at`,
        [lost.id, newer.title, T, newer.updated_at],
      );
      const ids = await idsIn(worker, "books");
      expect(ids.filter((each) => each === lost.id)).toHaveLength(2);
      return lost.id;
    });
    return { opfs, id };
  }

  const booksIn = (opfs: Opfs, id: string) =>
    onWorker(opfs, (worker) =>
      worker.getAllAsync<{ title: string; updated_at: string; raw_content: string | null }>(
        "SELECT title, updated_at, raw_content FROM books NOT INDEXED WHERE id = ?",
        [id],
      ),
    );

  it("keeps the newer one, with the text that only the older had", async () => {
    const { opfs, id } = await doubled({ title: "Renamed", updated_at: LATER });
    const schema = "SELECT name, sql FROM sqlite_master ORDER BY name";
    await onWorker(opfs, async (worker) => {
      const before = await worker.getAllAsync(schema);
      await repairOnce(worker);
      expect(await worker.getAllAsync(schema)).toEqual(before);
    });
    expect(await booksIn(opfs, id)).toEqual([
      { title: "Renamed", updated_at: LATER, raw_content: "text ".repeat(20) },
    ]);
    await onWorker(opfs, async (worker) => expect(await isIntact(worker)).toBe(true));
  }, 60_000);

  it("keeps the older one's place in time if it is the one changed last", async () => {
    const { opfs, id } = await doubled({ title: "From long ago", updated_at: "2025-01-01" });
    await onWorker(opfs, (worker) => repairOnce(worker));
    expect(await booksIn(opfs, id)).toMatchObject([{ title: "Book", updated_at: T }]);
  }, 60_000);

  it("keeps one of two that are the same", async () => {
    const { opfs, id } = await doubled({ title: "Book", updated_at: T });
    await onWorker(opfs, (worker) => repairOnce(worker));
    expect(await booksIn(opfs, id)).toHaveLength(1);
  }, 60_000);

  it("leaves two that differ with one date to the user", async () => {
    const { opfs, id } = await doubled({ title: "Which one?", updated_at: T });
    const before = await booksIn(opfs, id);
    await onWorker(opfs, (worker) =>
      expect(repairOnce(worker)).rejects.toBeInstanceOf(DamagedDatabaseError),
    );
    expect(await booksIn(opfs, id)).toEqual(before);
    // The backup has the text, though the index names the copy without it.
    const { tables, failed } = await onWorker(opfs, (worker) => attemptBackup(worker as never));
    const texts = tables.books.filter((book) => book.id === id).map((book) => book.raw_content);
    expect(texts).toContain("text ".repeat(20));
    expect(failed).toEqual([]);
    expect((await openApp(opfs)).text).toContain(RECOVERY);
  }, 60_000);
});

describe("the recovery screen", () => {
  /** Backs up as the user does, and gives what the file holds. */
  async function backUp(page: BrowserWindow) {
    page.press("Back Up Data");
    await vi.waitFor(() => page.press("Download Backup"), 10_000);
    await vi.waitFor(() => expect(page.files).toHaveLength(1));
    expect(page.reloads).toBe(0);
    return page.files[0];
  }

  it.each([
    ["with a damaged table", damagedTable],
    ["that does not open", unopenable],
  ])(
    "backs up a database %s, for a new one",
    async (_name, make) => {
      const opfs = await make();
      const page = await openApp(opfs, false);
      expect(page.text).toContain("Some of the data in this browser is damaged");
      const file = await backUp(page);
      const { tables } = await openBackup(fileOfText(file));
      const saved = tables.srs_cards.map((card: { id: string }) => card.id);
      const old = new Set(saved.filter((id: string) => id.startsWith("card-")));
      expect(old.size).toBeGreaterThan(CARDS / 2);

      page.answer = false;
      page.press("Reset Database");
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(page.questions).toEqual([expect.stringMatching(/^Reset Database\?\s+Everything/)]);
      expect(page.reloads).toBe(0);

      page.answer = true;
      page.press("Reset Database");
      await vi.waitFor(() => expect(page.reloads).toBe(1));
      page.crash();
      const { userDb } = await openApp(opfs);
      expect(await idsIn(userDb!, "srs_cards")).toEqual([]);
      await userDb!.alone((own) => importBackup(own, file));
      const restored = await idsIn(userDb!, "srs_cards");
      expect(new Set(restored.filter((id) => id.startsWith("card-")))).toEqual(old);
    },
    60_000,
  );

  it.each([
    [undefined, "It is not known whether you are signed in. This device last synced 2d ago"],
    [false, "You are not signed in. This device last synced 2d ago"],
    [true, "You are signed in. This device last synced 2d ago"],
  ])(
    "says what is known of the account and the cloud (%s)",
    async (signedIn, says) => {
      const page = await openApp(await damagedTable(), signedIn);
      await vi.waitFor(() => expect(page.text).toContain(says));
      expect(page.text).toContain("Changes made since the last sync");
      expect(page.text.includes("Reset local database and restore from cloud")).toBe(!!signedIn);
      expect(page.text).not.toContain("no cloud backup");
    },
    60_000,
  );

  it("comes up if the page is hidden and shown while a repair is tried", async () => {
    const page = await browser(await damagedTable()).open("A");
    const sqlite = page.worker;
    const open = sqlite.open.bind(sqlite);
    let shownAgain = false;
    sqlite.open = async (file: string) => {
      const db = await open(file);
      const execAsync = async (sql: string) => {
        await db.execAsync(sql);
        if (shownAgain || !sql.startsWith("BEGIN")) return;
        shownAgain = true;
        page.hide();
        page.show();
        // Time for the second opening to get as far as this one.
        await new Promise((resolve) => setTimeout(resolve, 800));
      };
      return { ...db, execAsync } as never;
    };
    await vi.waitFor(() => expect(isSettled(page)).toBe(true), 10_000);
    expect(shownAgain).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(page.text).toContain(RECOVERY);
    expect(page.userDb).toBeNull();
  }, 60_000);

  it("resets for good while the database is still being opened and repaired", async () => {
    const before = await damagedIndexes();
    for (const at of [1, 8, 20, 45]) {
      const opfs = before.copy();
      const page = await browser(opfs).open("A");
      let changes = 0;
      let wasOpening = false;
      opfs.onChange = () => {
        if (++changes !== at) return;
        wasOpening = page.userDb === null;
        page.reportUserDbError("no such table: lists");
      };
      await vi.waitFor(() => page.press("Reset Database"), 10_000);
      await vi.waitFor(() => expect(page.reloads).toBe(1));
      page.crash();
      expect(wasOpening).toBe(true);
      const { userDb } = await openApp(opfs);
      expect(await idsIn(userDb!, "srs_cards")).toEqual([]);
      expect(await userDb!.getAllAsync("PRAGMA integrity_check")).toEqual([
        { integrity_check: "ok" },
      ]);
    }
  }, 60_000);

  it("warns of a reset if it is not known whether the cloud has anything", async () => {
    const opfs = await damagedTable();
    await onWorker(opfs, (worker) =>
      worker.execAsync(
        "PRAGMA writable_schema = ON; DELETE FROM sqlite_master WHERE name = 'sync_meta'",
      ),
    );
    const page = await openApp(opfs, true);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(page.text).toContain("It is not known when this device last synced");
    expect(page.text).toContain("resetting will permanently delete all local data");
  }, 60_000);

  it("stays dismissed while another window has the databases", async () => {
    const origin = browser(await damagedTable());
    const a = await origin.open("A");
    await vi.waitFor(() => a.press("Dismiss"), 10_000);
    await vi.waitFor(() => expect(a.userDb).not.toBeNull());
    const b = await origin.open("B");
    await vi.waitFor(() => expect(b.text).toContain(RECOVERY), 10_000);
    b.hide();
    b.crash();
    a.hide();
    a.show();
    await vi.waitFor(() => expect(a.text).toBe("App"), 10_000);
    await vi.waitFor(() => expect(a.userDb).not.toBeNull());
  }, 60_000);

  it("opens the database all the same when dismissed, and asks again next time", async () => {
    const opfs = await damagedTable();
    const page = await openApp(opfs);
    page.press("Dismiss");
    await vi.waitFor(() => expect(page.userDb).not.toBeNull());
    expect(page.text).toBe("App");
    const [mode] = await page.userDb!.getAllAsync("PRAGMA writable_schema");
    expect(mode).toEqual({ writable_schema: 0 });
    page.crash();
    expect((await openApp(opfs)).text).toContain(RECOVERY);
  }, 60_000);
});

describe("the cloud, after damage here", () => {
  const cardsOn = (server: Database.Database) =>
    server.prepare("SELECT id, reps, updated_at, deleted_at FROM srs_cards ORDER BY id").all();

  it("gives everything back after Force Sync", async () => {
    const server = new Database(cloud);
    const was = cardsOn(server);
    const opfs = await damagedTable();
    const page = await openApp(opfs, true);
    await vi.waitFor(() => page.press("Force Sync"));
    await vi.waitFor(() => expect(page.reloads).toBe(1));
    page.crash();
    const { userDb } = await openApp(opfs, true);
    await setDataOwner(userDb!, USER);
    await syncWith(userDb!, server);
    expect(await idsIn(userDb!, "srs_cards")).toHaveLength(CARDS);
    expect(cardsOn(server)).toEqual(was);
  }, 60_000);

  it("gets nothing newer than it is, and no deletion, from a repaired database", async () => {
    const server = new Database(cloud);
    const was = cardsOn(server);
    const { userDb } = await openApp(await damagedIndexes());
    await syncWith(userDb!, server);
    expect(cardsOn(server)).toEqual(was);
    expect(await idsIn(userDb!, "srs_cards")).toHaveLength(CARDS);
  }, 60_000);

  it("gets no deletion for the cards that a dismissed one has lost", async () => {
    const server = new Database(cloud);
    const page = await openApp(await damagedTable());
    page.press("Dismiss");
    await vi.waitFor(() => expect(page.userDb).not.toBeNull());
    expect((await idsIn(page.userDb!, "srs_cards")).length).toBeLessThan(CARDS);
    await sync(page.userDb!, connect(server), { userId: USER });
    const cards = cardsOn(server) as { updated_at: string; deleted_at: string | null }[];
    expect(cards).toHaveLength(CARDS);
    expect(cards.every((card) => card.deleted_at === null)).toBe(true);
    // Each is as it was, or as the write that was cut off had already dated it.
    expect(cards.every((card) => [T, LATER].includes(card.updated_at))).toBe(true);
  }, 60_000);
});

describe("the merge of words added twice, in a damaged database that was dismissed", () => {
  const ADD = `INSERT OR IGNORE INTO list_entries
    (id, list_id, entry_id, added_at, position, updated_at, deleted_at)`;
  const wordOf = (id: string) => Math.min(Number(id[1]), 4);

  /**
   * Entries w1 to w5, the last two of one word, here and in the cloud. Two indexes lose some,
   * and those of `again` are then stored a second time. Returns the entries left in the cloud.
   */
  async function syncDamaged(
    lost: { byId: string[]; byDate: string[] },
    again: string[],
    change?: (cloud: Database.Database) => void,
  ) {
    const server = new Database(cloud);
    const opfs = intact.copy();
    const before = await openApp(opfs);
    const entries = ["w1", "w2", "w3", "w4", "w5"].map(
      (id) => `('${id}', 'l', ${wordOf(id)}, '${T}', ${id[1]}, '${T}', NULL)`,
    );
    server.exec(`${ADD} VALUES ${entries.join(", ")}`);
    await before.userDb!.runAsync(`${ADD} VALUES ${entries.join(", ")}`);
    before.crash();
    change?.(server);
    await onWorker(opfs, async (worker) => {
      await worker.execAsync("PRAGMA application_id = 0");
      await loseWords(worker, lost.byId, KEY_INDEX);
      await loseWords(worker, lost.byDate, { idx_list_entries_updated: "updated_at" });
      for (const values of again) await worker.execAsync(`${ADD} VALUES ${values}`);
    });

    const page = await openApp(opfs, true);
    page.press("Dismiss");
    await vi.waitFor(() => expect(page.userDb).not.toBeNull());
    expect(await idsIn(page.userDb!, "list_entries")).toHaveLength(5 + again.length);
    await page.userDb!.runAsync(
      "INSERT INTO user_kanji_notes (literal, mnemonic, updated_at) VALUES ('x', 'new', ?)",
      [new Date().toISOString()],
    );
    server.exec("UPDATE sync_meta SET value = value + 1 WHERE key = 'push_version'");
    for (let i = 0; i < 2; i++) await syncWith(page.userDb!, server);
    expect(server.prepare("SELECT mnemonic FROM user_kanji_notes").pluck().all()).toEqual(["new"]);
    const live = "SELECT id FROM list_entries WHERE deleted_at IS NULL ORDER BY id";
    return server.prepare(live).pluck().all();
  }
  /** As a sync stores an entry again, in another place. No repair can tell which is newer. */
  const secondCopy = (id: string) => `('${id}', 'l', ${wordOf(id)}, '${T}', 9, '${T}', NULL)`;

  it("leaves out an entry held twice under one id, also beside a real double", async () => {
    const lost = ["w1", "w2", "w5"];
    const live = await syncDamaged({ byId: lost, byDate: lost }, lost.map(secondCopy));
    expect(live).toEqual(["w1", "w2", "w3", "w4", "w5"]);
  }, 60_000);

  it("keeps a word whose other entry is held both as it was and removed", async () => {
    const removed = `('w5', 'l', 4, '${T}', 5, '${LATER}', '${LATER}')`;
    const lost = ["w1", "w5"];
    const again = [secondCopy("w1"), removed];
    const live = await syncDamaged({ byId: lost, byDate: lost }, again, (server) =>
      server.exec(
        `UPDATE list_entries SET deleted_at = '${LATER}', updated_at = '${LATER}' WHERE id = 'w5'`,
      ),
    );
    expect(live).toEqual(["w1", "w2", "w3", "w4"]);
  }, 60_000);

  it("does not stop the sync if an index has lost one of the two", async () => {
    const live = await syncDamaged({ byId: ["w1"], byDate: ["w1", "w5"] }, [secondCopy("w1")]);
    expect(live).toEqual(["w1", "w2", "w3", "w4", "w5"]);
  }, 60_000);

  describe("on a file of its own", () => {
    /** A list with a word that is there as entry a and, further on, as entry b. */
    function wordTwice() {
      const file = createMigratedDb().unsafeMode();
      file.exec(`
        INSERT INTO lists (id, name, created_at, updated_at) VALUES ('l', 'l', '${T}', '${T}');
        INSERT INTO list_entries (id, list_id, entry_id, kanji_literal, added_at, position, updated_at)
          VALUES ('a', 'l', 0, 'x', '${T}', 1, '${T}'), ('b', 'l', 0, 'x', '${T}', 2, '${T}')`);
      return file;
    }
    const asWorker = (file: Database.Database) =>
      ({
        execAsync: async (sql) => void file.exec(sql),
        getAllAsync: async (sql) => file.prepare(sql).all(),
      }) as Pick<SqliteWorker, "execAsync" | "getAllAsync">;
    const live = (file: Database.Database) =>
      file
        .prepare("SELECT id FROM list_entries NOT INDEXED WHERE deleted_at IS NULL ORDER BY id")
        .pluck()
        .all();

    it("does not drop the one it keeps if an index names that twice", async () => {
      const file = wordTwice();
      const rootOf = (name: string) =>
        file.prepare("SELECT rootpage FROM sqlite_master WHERE name = ?").pluck().get(name);
      // An index is stored like a table without row ids, whose last column names the row.
      file.exec(`
        CREATE TABLE part (kanji_literal, nth, place, PRIMARY KEY (kanji_literal, nth, place)) WITHOUT ROWID;
        INSERT INTO part SELECT 'x', nth, e.rowid FROM list_entries e, (SELECT 1 AS nth UNION SELECT 2)
          WHERE id = 'b' OR nth = 1`);
      const [index, part] = [rootOf("idx_list_entries_kanji"), rootOf("part")];
      file.exec(`
        PRAGMA writable_schema = ON;
        UPDATE sqlite_master SET rootpage = ${part} WHERE name = 'idx_list_entries_kanji';
        UPDATE sqlite_master SET rootpage = ${index} WHERE name = 'part';
        PRAGMA writable_schema = RESET; DROP TABLE part`);
      expect((await mergeWordsAddedTwice(createTestDb(file))).sort()).toEqual(["a", "b"]);
      expect(live(file)).toEqual(["b"]);
    });

    it("drops none if the one to keep cannot be found by its id", async () => {
      const file = wordTwice();
      await loseWords(asWorker(file), ["b"], {
        ...KEY_INDEX,
        idx_list_entries_updated: "updated_at",
      });
      expect(await mergeWordsAddedTwice(createTestDb(file))).toEqual([]);
      expect(live(file)).toEqual(["a", "b"]);
    });

    /** Adds entries of list `list`, each given as its id and its word. */
    const addTo = (file: Database.Database, list: string, entries: [string, number][]) =>
      file.exec(
        `INSERT OR IGNORE INTO list_entries (id, list_id, entry_id, added_at, position, updated_at)
         VALUES ${entries.map(([id, word]) => `('${id}', '${list}', ${word}, '${T}', 3, '${T}')`).join(", ")}`,
      );

    it("makes one of a word in the user's list, whatever is wrong in a built-in one", async () => {
      const file = wordTwice();
      // The cloud can have a built-in list under such an old id.
      file.exec(`INSERT INTO lists (id, name, is_default, created_at, updated_at)
        VALUES ('old', 'RTK Lesson 1', 1, '${T}', '${T}')`);
      const own: [string, number][] = [
        ["c", 1],
        ["d", 1],
      ];
      const builtIn: [string, number][] = [
        ["e", 0],
        ["f", 0],
        ["g", 1],
        ["h", 1],
      ];
      addTo(file, "l", own);
      addTo(file, "old", builtIn);
      // SQLite refuses a change of f. The entries d and h are there twice under one id.
      await loseWords(asWorker(file), ["d", "h"], KEY_INDEX);
      await loseWords(asWorker(file), ["d", "f", "h"], { idx_list_entries_updated: "updated_at" });
      addTo(file, "l", [["d", 1]]);
      addTo(file, "old", [["h", 1]]);

      expect((await mergeWordsAddedTwice(createTestDb(file))).sort()).toEqual(["a", "b"]);
      expect(live(file)).toEqual(["b", "c", "d", "d", "e", "f", "g", "h", "h"]);
    });

    it("undoes the words it had made one of if SQLite refuses a later one", async () => {
      const file = wordTwice();
      addTo(file, "l", [
        ["c", 1],
        ["d", 1],
      ]);
      await loseWords(asWorker(file), ["d"], { idx_list_entries_updated: "updated_at" });
      const entries = () => file.prepare("SELECT * FROM list_entries NOT INDEXED").all();
      const before = entries();
      expect(await mergeWordsAddedTwice(createTestDb(file))).toEqual([]);
      expect(entries()).toEqual(before);
    });

    it.each([
      "sqlite_autoindex_list_entries_1",
      "idx_list_entries_list_position",
      "idx_list_entries_kanji",
      "idx_list_entries_updated",
    ])("does not fail if %s cannot be read", async (index) => {
      const file = wordTwice();
      const root = file.prepare("SELECT rootpage FROM sqlite_master WHERE name = ?").pluck();
      const page = root.get(index) as number;
      const bytes = file.serialize();
      const pageSize = bytes.readUInt16BE(16);
      bytes.fill(0, (page - 1) * pageSize, page * pageSize);
      const damaged = new Database(bytes);
      await mergeWordsAddedTwice(createTestDb(damaged));
      expect(live(damaged)).toContain("b");
    });

    it("is left out also if the free pages are damaged", async () => {
      const file = wordTwice();
      file.exec(`CREATE TABLE part (x); ${numbers(200)} INSERT INTO part SELECT zeroblob(3000) FROM n;
        DROP TABLE part`);
      await loseWords(asWorker(file), ["b"], { idx_list_entries_updated: "updated_at" });
      const bytes = file.serialize();
      const [pageSize, firstFree] = [bytes.readUInt16BE(16), bytes.readUInt32BE(32)];
      bytes.fill(0xff, (firstFree - 1) * pageSize + 8, firstFree * pageSize);
      const damaged = new Database(bytes);
      expect(await mergeWordsAddedTwice(createTestDb(damaged))).toEqual([]);
      expect(live(damaged)).toEqual(["a", "b"]);
    });
  });
});
