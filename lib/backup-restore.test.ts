/**
 * What a restore does with rows deleted or changed on either side of the
 * backup, and what the next sync then makes of them. Runs the real backup,
 * restore and sync engine; the cloud is a second in-memory database.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cloudFor } from "@/test/local-cloud";
import { createTestDb, withStatements } from "@/test/test-db";
import { sync } from "@/db/sync-engine";
import { softDelete } from "@/db/sync-helpers";
import { USER_DB_MIGRATIONS } from "@/db/user-migrations";
import { describeUnread, importBackup, SOME_BOOKS } from "./data-backup";
import { deleteList } from "./delete-list";
import { attemptBackup } from "@/test/backup";
import { seedDefaultBookIfNeeded, UNTOUCHED_DATE } from "./seed-default-lists";

vi.mock("@/db/data-owner", () => ({ requireOwner: async () => {} }));

type TestDb = ReturnType<typeof createTestDb>;

const T0 = "2026-01-01T00:00:00.000Z";
const T1 = "2026-01-02T00:00:00.000Z";
const TABLES = ["lists", "list_entries", "srs_cards", "books", "user_kanji_notes"] as const;

const open: TestDb[] = [];
function device(): TestDb {
  const db = createTestDb();
  open.push(db);
  return db;
}

/** Every step happens a second after the one before it. */
const tick = () => vi.setSystemTime(Date.now() + 1000);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-03-01T00:00:00.000Z") });
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  while (open.length) open.pop()!.close();
});

/** One row in each of the five tables, all named `id`. */
async function add(db: TestDb, id: string, at = T0) {
  await db.runAsync("INSERT INTO lists (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)", [
    id,
    id,
    at,
    at,
  ]);
  await db.runAsync(
    "INSERT INTO list_entries (id, list_id, entry_id, added_at, position, updated_at) VALUES (?, ?, 1, ?, 0, ?)",
    [id, id, at, at],
  );
  await db.runAsync(
    `INSERT INTO srs_cards (id, entry_id, list_id, due, stability, difficulty, elapsed_days,
       scheduled_days, reps, lapses, state, created_at, updated_at)
     VALUES (?, 1, ?, ?, 0, 0, 0, 0, 0, 0, 0, ?, ?)`,
    [id, id, at, at, at],
  );
  await db.runAsync(
    `INSERT INTO books (id, title, raw_content, aozora_id, source_id, source_url, image_url,
       created_at, updated_at)
     VALUES (?, ?, ?, 7, '7', 'https://example.com/a', 'https://example.com/a.png', ?, ?)`,
    [id, id, `${id}の本文`, at, at],
  );
  await db.runAsync(
    "INSERT INTO user_kanji_notes (literal, mnemonic, updated_at) VALUES (?, 'old', ?)",
    [id, at],
  );
}

const keyOf = (table: string) => (table === "user_kanji_notes" ? "literal" : "id");

async function remove(db: TestDb, id: string) {
  tick();
  for (const table of TABLES) await softDelete(db, table, `${keyOf(table)} = ?`, [id]);
}

/** The rows a user can see, per table. */
async function visible(db: TestDb) {
  const seen: Record<string, string[]> = {};
  for (const table of TABLES) {
    const rows = await db.getAllAsync<{ k: string }>(
      `SELECT ${keyOf(table)} AS k FROM ${table} WHERE deleted_at IS NULL ORDER BY 1`,
    );
    seen[table] = rows.map((row) => row.k);
  }
  return seen;
}
const all = (...ids: string[]) => Object.fromEntries(TABLES.map((table) => [table, ids]));

async function backupOf(db: TestDb): Promise<string> {
  const { tables, failed } = await attemptBackup(db);
  expect(failed).toEqual([]);
  return JSON.stringify({ version: 1, tables });
}

/** The same file as a build before this one wrote it. */
function asOldFile(json: string): string {
  const data = JSON.parse(json);
  for (const table of TABLES) {
    for (const row of data.tables[table]) {
      delete row.deleted_at;
      for (const col of ["raw_content", "aozora_id", "source_id", "source_url", "image_url"]) {
        delete row[col];
      }
    }
  }
  return JSON.stringify(data);
}

async function restore(db: TestDb, file: string) {
  tick();
  const result = await importBackup(db, file);
  expect(result.failed).toEqual([]);
  return result;
}

async function syncOk(db: TestDb, cloud: TestDb) {
  tick();
  expect(await sync(db, cloudFor(cloud), { userId: "me" })).toMatchObject({ ok: true });
}

describe("a row deleted before the backup", () => {
  it("stays deleted on a new install, and in the cloud", async () => {
    const [old, fresh, cloud] = [device(), device(), device()];
    await add(old, "keep");
    await add(old, "gone");
    await syncOk(old, cloud);
    await remove(old, "gone");
    await syncOk(old, cloud);

    await restore(fresh, await backupOf(old));
    expect(await visible(fresh)).toEqual(all("keep"));
    await syncOk(fresh, cloud);
    expect(await visible(cloud)).toEqual(all("keep"));
  });

  it("comes back from an old file, until the cloud says it was deleted", async () => {
    const [old, fresh, cloud] = [device(), device(), device()];
    await add(old, "keep");
    await add(old, "gone");
    await remove(old, "gone");
    await syncOk(old, cloud);

    // Nothing in an old file tells the two apart.
    await restore(fresh, asOldFile(await backupOf(old)));
    expect(await visible(fresh)).toEqual(all("gone", "keep"));
    await syncOk(fresh, cloud);
    expect(await visible(fresh)).toEqual(all("keep"));
    expect(await visible(cloud)).toEqual(all("keep"));
  });

  it("stays deleted when an old file is restored where the deletion is known", async () => {
    const db = device();
    await add(db, "gone");
    await remove(db, "gone");
    await restore(db, asOldFile(await backupOf(db)));
    expect(await visible(db)).toEqual(all());
  });
});

describe("a row deleted after the backup", () => {
  it.each([
    ["a new file", (json: string) => json],
    ["an old file", asOldFile],
  ])("comes back from %s, here and on every device", async (_, format) => {
    const [db, other, cloud] = [device(), device(), device()];
    await add(db, "back");
    const file = format(await backupOf(db));
    await remove(db, "back");
    await syncOk(db, cloud);
    await syncOk(other, cloud);
    expect(await visible(other)).toEqual(all());

    await restore(db, file);
    expect(await visible(db)).toEqual(all("back"));
    await syncOk(db, cloud);
    await syncOk(other, cloud);
    expect(await visible(db)).toEqual(all("back"));
    expect(await visible(other)).toEqual(all("back"));
  });

  it("outranks a deletion dated by a clock that runs ahead", async () => {
    const db = device();
    await add(db, "back");
    const file = await backupOf(db);
    const ahead = "2999-01-01T00:00:00.000Z";
    await db.runAsync("UPDATE lists SET deleted_at = ?, updated_at = ?", [ahead, ahead]);
    await syncOk(db, device());
    await restore(db, file);
    expect(await db.getFirstAsync("SELECT deleted_at, updated_at FROM lists")).toEqual({
      deleted_at: null,
      updated_at: "2999-01-01T00:00:00.001Z",
    });
  });

  it("is deleted again by the cloud if this install had not heard", async () => {
    // An install that has never synced keeps the row's own date, so that it cannot
    // overwrite newer work in the cloud. Restoring again after the sync brings it back.
    const [old, fresh, cloud] = [device(), device(), device()];
    await add(old, "back");
    const file = await backupOf(old);
    await remove(old, "back");
    await syncOk(old, cloud);

    await restore(fresh, file);
    await syncOk(fresh, cloud);
    expect(await visible(fresh)).toEqual(all());
    await restore(fresh, file);
    await syncOk(fresh, cloud);
    expect(await visible(cloud)).toEqual(all("back"));
  });
});

describe("a deleted row", () => {
  it("comes back as it was when it was deleted", async () => {
    const db = device();
    await add(db, "a");
    const file = await backupOf(db);
    await db.runAsync("UPDATE user_kanji_notes SET mnemonic = 'better', updated_at = ?", [T1]);
    await remove(db, "a");
    await restore(db, file);
    expect(await db.getFirstAsync("SELECT mnemonic, deleted_at FROM user_kanji_notes")).toEqual({
      mnemonic: "better",
      deleted_at: null,
    });
  });
});

describe("a row changed after the backup", () => {
  it("keeps the newer version, and says so", async () => {
    const [db, cloud] = [device(), device()];
    await add(db, "a");
    const file = await backupOf(db);
    await db.runAsync("UPDATE user_kanji_notes SET mnemonic = 'new', updated_at = ?", [T1]);
    await syncOk(db, cloud);

    const result = await restore(db, file);
    // The other four are the same version, so there was nothing to write.
    expect(result).toMatchObject({ keptRows: 5, totalRows: 0 });
    await syncOk(db, cloud);
    for (const side of [db, cloud]) {
      expect(await side.getFirstAsync("SELECT mnemonic FROM user_kanji_notes")).toEqual({
        mnemonic: "new",
      });
    }
  });

  it("does not take a freshly seeded default for a newer version", async () => {
    const [old, fresh] = [device(), device()];
    await seedDefaultBookIfNeeded(old);
    await old.runAsync("UPDATE books SET char_offset = 500, updated_at = ?", [T1]);
    await seedDefaultBookIfNeeded(fresh);
    await restore(fresh, await backupOf(old));
    expect(await fresh.getFirstAsync("SELECT char_offset FROM books")).toEqual({
      char_offset: 500,
    });
  });
});

describe("defaults every install seeds for itself", () => {
  it("do not outrank progress, whichever side they are on", async () => {
    const [read, seeded] = [device(), device()];
    await seedDefaultBookIfNeeded(read);
    await read.runAsync("UPDATE books SET char_offset = 500, updated_at = ?", ["2026-03-02"]);
    vi.setSystemTime(new Date("2026-04-01"));
    await seedDefaultBookIfNeeded(seeded);
    const [readFile, seededFile] = [await backupOf(read), await backupOf(seeded)];

    await restore(read, seededFile);
    await restore(seeded, readFile);
    for (const db of [read, seeded]) {
      expect(await db.getFirstAsync("SELECT char_offset FROM books")).toEqual({ char_offset: 500 });
    }
  });

  it("still count as untouched after a restore", async () => {
    const [old, here, cloud] = [device(), device(), device()];
    await seedDefaultBookIfNeeded(old);
    await syncOk(here, cloud);
    await restore(here, await backupOf(old));
    expect(await here.getFirstAsync("SELECT updated_at FROM books")).toEqual({
      updated_at: UNTOUCHED_DATE,
    });
  });

  it("are kept once they have been used", async () => {
    const [old, used] = [device(), device()];
    await seedDefaultBookIfNeeded(old);
    await old.runAsync("UPDATE books SET char_offset = 500, updated_at = ?", ["2026-03-02"]);
    await seedDefaultBookIfNeeded(used);
    await used.runAsync("UPDATE books SET char_offset = 900, updated_at = ?", ["2026-03-03"]);
    await restore(used, await backupOf(old));
    expect(await used.getFirstAsync("SELECT char_offset FROM books")).toEqual({ char_offset: 900 });
  });
});

describe("a row this device has never had", () => {
  it("reaches the cloud and a device that has synced since", async () => {
    const [old, here, other, cloud] = [device(), device(), device(), device()];
    await add(old, "a");
    await syncOk(here, cloud);
    await syncOk(other, cloud);

    await restore(here, await backupOf(old));
    await syncOk(here, cloud);
    await syncOk(other, cloud);
    expect(await visible(cloud)).toEqual(all("a"));
    expect(await visible(other)).toEqual(all("a"));
  });

  it("does not outrank newer work in a cloud this device has not seen", async () => {
    const [old, fresh, cloud] = [device(), device(), device()];
    await add(old, "a");
    const file = await backupOf(old);
    await old.runAsync("UPDATE user_kanji_notes SET mnemonic = 'new', updated_at = ?", [T1]);
    await syncOk(old, cloud);
    await restore(fresh, file);
    await syncOk(fresh, cloud);
    for (const db of [fresh, cloud]) {
      expect(await db.getFirstAsync("SELECT mnemonic FROM user_kanji_notes")).toEqual({
        mnemonic: "new",
      });
    }
  });

  it("reaches the cloud even if the backup has no date for it", async () => {
    const [old, fresh, cloud] = [device(), device(), device()];
    await add(old, "a");
    const file = JSON.parse(await backupOf(old));
    for (const table of ["list_entries", "user_kanji_notes"]) {
      for (const row of file.tables[table]) delete row.updated_at;
    }
    await restore(fresh, JSON.stringify(file));
    await syncOk(fresh, cloud);
    expect(await visible(cloud)).toEqual(all("a"));
  });
});

describe("a restore long after the last sync, as when offline", () => {
  const HOUR = 3_600_000;

  it("does not outrank newer work another device has uploaded since", async () => {
    const [here, other, cloud] = [device(), device(), device()];
    await add(other, "a");
    await syncOk(other, cloud);
    await syncOk(here, cloud);
    const edit = async (text: string) => {
      tick();
      await other.runAsync("UPDATE user_kanji_notes SET mnemonic = ?, updated_at = ?", [
        text,
        new Date().toISOString(),
      ]);
    };
    await edit("second");
    const file = await backupOf(other);
    await edit("third");
    await syncOk(other, cloud);

    vi.setSystemTime(Date.now() + HOUR);
    await restore(here, file);
    await syncOk(here, cloud);
    await syncOk(other, cloud);
    for (const db of [here, other, cloud]) {
      expect(await db.getFirstAsync("SELECT mnemonic FROM user_kanji_notes")).toEqual({
        mnemonic: "third",
      });
    }
  });

  it("does not outrank newer work that earlier syncs failed to bring here", async () => {
    const [old, here, late, cloud] = [device(), device(), device(), device()];
    await add(old, "a");
    const file = await backupOf(old);
    await syncOk(here, cloud);
    // Uploaded after that sync but dated before it, so this device never pulls it.
    await add(late, "a", T1);
    await late.runAsync("UPDATE user_kanji_notes SET mnemonic = 'newer'");
    await syncOk(late, cloud);
    await syncOk(here, cloud);

    vi.setSystemTime(Date.now() + HOUR);
    await restore(here, file);
    await syncOk(here, cloud);
    for (const db of [here, cloud]) {
      expect(await db.getFirstAsync("SELECT mnemonic FROM user_kanji_notes")).toEqual({
        mnemonic: "newer",
      });
    }
  });

  it("does not outrank newer work that the sync just before it left for later", async () => {
    const [here, other, cloud] = [device(), device(), device()];
    await add(here, "a");
    await syncOk(here, cloud);
    await syncOk(other, cloud);
    await syncOk(here, cloud);
    const edit = async (mnemonic: string) => {
      tick();
      await other.runAsync("UPDATE user_kanji_notes SET mnemonic = ?, updated_at = ?", [
        mnemonic,
        new Date().toISOString(),
      ]);
    };
    await edit("backed up");
    const file = await backupOf(other);
    await edit("newest");
    await syncOk(other, cloud);
    vi.setSystemTime(Date.now() + 5 * 60_000);
    // In the background, so it does not compare again yet.
    expect((await sync(here, cloudFor(cloud), { userId: "me", background: true })).ok).toBe(true);
    await restore(here, file);
    await syncOk(here, cloud);
    expect(await cloud.getFirstAsync("SELECT mnemonic FROM user_kanji_notes")).toEqual({
      mnemonic: "newest",
    });
  });

  it("does not upload a card the app made for a word nobody has studied", async () => {
    const [old, here, cloud] = [device(), device(), device()];
    await add(old, "a");
    await old.runAsync("UPDATE srs_cards SET updated_at = ?", [UNTOUCHED_DATE]);
    await syncOk(here, cloud);
    await restore(here, await backupOf(old));
    await syncOk(here, cloud);
    expect((await visible(here)).srs_cards).toEqual(["a"]);
    expect(await visible(cloud)).toEqual({ ...all("a"), srs_cards: [] });
  });

  it("brings a deleted row back everywhere the deletion had reached", async () => {
    const [here, other, cloud] = [device(), device(), device()];
    await add(here, "a");
    const file = await backupOf(here);
    await remove(here, "a");
    await syncOk(here, cloud);
    await syncOk(other, cloud);

    vi.setSystemTime(Date.now() + HOUR);
    await restore(here, file);
    await syncOk(here, cloud);
    await syncOk(other, cloud);
    expect(await visible(other)).toEqual(all("a"));
  });

  it("does not outrank a change made where the deletion had not", async () => {
    const [here, other, cloud] = [device(), device(), device()];
    await add(here, "a");
    const file = await backupOf(here);
    await syncOk(here, cloud);
    await syncOk(other, cloud);
    await remove(here, "a");
    tick();
    await other.runAsync("UPDATE user_kanji_notes SET mnemonic = 'theirs', updated_at = ?", [
      new Date().toISOString(),
    ]);
    await syncOk(other, cloud);

    vi.setSystemTime(Date.now() + HOUR);
    await restore(here, file);
    await syncOk(here, cloud);
    await syncOk(other, cloud);
    for (const db of [here, other, cloud]) {
      expect(await db.getFirstAsync("SELECT mnemonic FROM user_kanji_notes")).toEqual({
        mnemonic: "theirs",
      });
      expect(await visible(db)).toEqual(all("a"));
    }
  });

  it("still reaches the cloud, and uploads what an older build's restore did not", async () => {
    const [old, here, cloud] = [device(), device(), device()];
    await add(old, "new");
    const file = await backupOf(old);
    await syncOk(here, cloud);
    await add(here, "stranded");
    await syncOk(here, cloud);
    // Dated before the cursors, so that sync left it behind, and a note that such
    // a build dated at the epoch.
    await here.runAsync("UPDATE user_kanji_notes SET updated_at = '1970-01-01T00:00:00.000Z'");
    vi.setSystemTime(Date.now() + HOUR);
    await restore(here, file);
    await syncOk(here, cloud);
    expect(await visible(cloud)).toEqual(all("new", "stranded"));
  });
});

describe("the text of a book", () => {
  it("is restored, with where the book came from", async () => {
    const [old, fresh] = [device(), device()];
    await add(old, "book");
    await restore(fresh, await backupOf(old));
    expect(
      await fresh.getFirstAsync(
        "SELECT raw_content, aozora_id, source_id, source_url, image_url FROM books",
      ),
    ).toEqual({
      raw_content: "bookの本文",
      aozora_id: 7,
      source_id: "7",
      source_url: "https://example.com/a",
      image_url: "https://example.com/a.png",
    });
  });

  it("is filled in where it is missing, and never blanked", async () => {
    const [full, empty] = [device(), device()];
    await add(full, "book");
    await add(empty, "book");
    await add(empty, "other");
    await empty.runAsync("UPDATE books SET raw_content = 'mine' WHERE id = 'other'");
    await add(full, "other");
    // An earlier restore lost the text, and the book has been opened since.
    await empty.runAsync("UPDATE books SET raw_content = NULL, updated_at = ? WHERE id = 'book'", [
      T1,
    ]);
    const [withText, without] = [await backupOf(full), await backupOf(empty)];

    await restore(empty, withText);
    await restore(full, without);
    const texts = "SELECT id, raw_content AS text FROM books ORDER BY id";
    expect(await empty.getAllAsync(texts)).toEqual([
      { id: "book", text: "bookの本文" },
      { id: "other", text: "mine" },
    ]);
    expect(await full.getAllAsync(texts)).toEqual([
      { id: "book", text: "bookの本文" },
      { id: "other", text: "otherの本文" },
    ]);
  });

  it("is not blanked by a newer version that has none", async () => {
    const [full, empty] = [device(), device()];
    await add(full, "book");
    await add(empty, "book", T1);
    await empty.runAsync("UPDATE books SET raw_content = NULL");
    await restore(full, await backupOf(empty));
    expect(await full.getFirstAsync("SELECT raw_content, updated_at FROM books")).toEqual({
      raw_content: "bookの本文",
      updated_at: T1,
    });
  });

  it("is left out for a deleted book", async () => {
    const db = device();
    await add(db, "book");
    await remove(db, "book");
    expect((await attemptBackup(db)).tables.books[0]).toMatchObject({ raw_content: null });
  });

  it("is reported when it cannot be read and the rest of its row can", async () => {
    const db = device();
    await add(db, "book");
    const { tables, failed } = await attemptBackup({
      ...db,
      getAllAsync: async (sql: string, params: never) => {
        if (sql.includes("SELECT raw_content")) throw new Error("disk I/O error");
        return db.getAllAsync(sql, params);
      },
    } as never);
    expect(failed).toEqual([SOME_BOOKS]);
    expect(tables.books).toHaveLength(1);
  });

  it("is found in the table if the index cannot be read", async () => {
    const db = device();
    await add(db, "book");
    const { tables, failed } = await attemptBackup({
      ...db,
      getAllAsync: async (sql: string, params: never) => {
        if (sql.includes("SELECT raw_content") && !sql.includes("NOT INDEXED"))
          throw new Error("database disk image is malformed");
        return db.getAllAsync(sql, params);
      },
    } as never);
    expect(failed).toEqual([]);
    expect(tables.books[0].raw_content).toBe("bookの本文");
  });

  it("says that a table is not whole, also if the index knows of no other row", async () => {
    const db = device();
    await add(db, "list");
    const backup = await attemptBackup({
      ...db,
      getAllAsync: async (sql: string, params: never) => {
        if (/FROM lists\b.*LIMIT 5000/.test(sql))
          throw new Error("database disk image is malformed");
        return db.getAllAsync(sql, params);
      },
    } as never);
    expect(backup.tables.lists).toHaveLength(1);
    expect(backup.failed).toEqual(["some lists"]);
    expect(describeUnread(backup)).toBe("some lists");
  });

  it.each([
    ["first", [T1, T0]],
    ["last", [T0, T1]],
  ])("is restored with the newest of a book that a file has twice (%s)", async (_name, dates) => {
    const db = device();
    const books = dates.map((at) => ({
      id: "a",
      title: `from ${at}`,
      raw_content: at === T0 ? "text" : null,
      created_at: T0,
      updated_at: at,
      deleted_at: null,
    }));
    await importBackup(db, JSON.stringify({ version: 1, tables: { books } }));
    expect(await db.getAllAsync("SELECT title, raw_content, updated_at FROM books")).toEqual([
      { title: `from ${T1}`, raw_content: "text", updated_at: T1 },
    ]);
  });

  it("brings back no deleted row that a file also has from before", async () => {
    const db = device();
    const lists = [T1, T0].map((at) => ({
      id: "a",
      name: "a",
      created_at: T0,
      updated_at: at,
      deleted_at: at === T1 ? T1 : null,
    }));
    await importBackup(db, JSON.stringify({ version: 1, tables: { lists } }));
    expect(await db.getAllAsync("SELECT deleted_at FROM lists")).toEqual([{ deleted_at: T1 }]);
  });

  it("costs no other book when a damaged database cannot read it", async () => {
    const dir = mkdtempSync(join(tmpdir(), "jiten-damaged-"));
    try {
      const file = join(dir, "user.db");
      const intact = new Database(file);
      for (const sql of USER_DB_MIGRATIONS) intact.exec(sql);
      const insert = intact.prepare(
        "INSERT INTO books (id, title, raw_content, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
      );
      for (const id of ["a", "b", "c"]) insert.run(id, id, id.repeat(100_000), T0, T0);
      intact.close();
      // Blank a page in the middle of one text, which breaks the chain of pages
      // that the columns after the text are read through.
      const bytes = readFileSync(file);
      const page = Math.floor(bytes.indexOf("b".repeat(4000)) / 4096) + 3;
      bytes.fill(0, page * 4096, (page + 1) * 4096);
      writeFileSync(file, bytes);

      const damaged = new Database(file);
      try {
        const { tables, succeeded, failed } = await attemptBackup({
          getAllAsync: async (sql: string, args: unknown[] = []) =>
            damaged.prepare(sql).all(...args),
          getFirstAsync: async (sql: string, args: unknown[]) => damaged.prepare(sql).get(...args),
        } as never);
        tables.books.sort((a, b) => (a.id < b.id ? -1 : 1));
        expect(succeeded).toContain("books");
        expect(failed).toEqual([SOME_BOOKS]);
        expect(tables.books.map((book) => [book.id, book.raw_content?.length])).toEqual([
          ["a", 100_000],
          ["b", undefined],
          ["c", 100_000],
        ]);
      } finally {
        damaged.close();
      }
    } finally {
      rmSync(dir, { recursive: true });
    }
  });
});

describe("something in a file that is no row", () => {
  const NO_ROWS = [null, 7, "x", true, [], ["a"], [{ id: "a" }]];
  const contents = (db: TestDb) =>
    Promise.all(TABLES.map((table) => db.getAllAsync(`SELECT * FROM ${table} ORDER BY 1`)));

  it.each(NO_ROWS.map((value) => [JSON.stringify(value), value]))(
    "costs nothing else in its table (%s)",
    async (_name, value) => {
      const from = device();
      await add(from, "a");
      await add(from, "b");
      const file = JSON.parse(await backupOf(from));
      const [clean, here] = [device(), device()];
      const whole = await importBackup(clean, JSON.stringify(file));
      for (const table of TABLES) file.tables[table].splice(1, 0, value);

      const result = await importBackup(here, JSON.stringify(file));
      expect(result).toEqual({ ...whole, refusedRows: TABLES.length });
      expect(await contents(here)).toEqual(await contents(clean));
    },
  );

  it("is counted each time, and fails a table that has nothing else", async () => {
    const from = device();
    await add(from, "a");
    const file = JSON.parse(await backupOf(from));
    file.tables.lists.push(...NO_ROWS);
    file.tables.srs_cards = NO_ROWS;
    file.tables.books = { not: "rows" };
    const here = device();
    const result = await importBackup(here, JSON.stringify(file));
    expect(result.refusedRows).toBe(2 * NO_ROWS.length);
    expect(result.failed.map(({ table }) => table).sort()).toEqual(["books", "srs_cards"]);
    expect(await visible(here)).toEqual({ ...all("a"), srs_cards: [], books: [] });
  });
});

describe("a restore writes many rows with one statement", () => {
  const word = (id: string, more: object = {}) => ({
    ...{ id, list_id: "list", entry_id: 1, kanji_literal: null, added_at: T0, position: 0 },
    ...{ updated_at: T0, deleted_at: null, ...more },
  });
  const list = { id: "list", name: "list", is_default: 0, created_at: T0, updated_at: T0 };
  const fileOf = (words: object[]) =>
    JSON.stringify({ version: 1, tables: { lists: [list], list_entries: words } });
  const ids = async (db: TestDb) =>
    (await db.getAllAsync<{ id: string }>("SELECT id FROM list_entries ORDER BY id")).map(
      (row) => row.id,
    );
  const many = (count: number) =>
    Array.from({ length: count }, (_, i) => word(`w${String(i).padStart(4, "0")}`));

  it("needs far fewer statements than there are rows", async () => {
    const db = device();
    const run = vi.fn(db.runAsync);
    const watched = withStatements(db, (own) => ({
      runAsync: (sql, params) => (run(sql), own.runAsync(sql, params)),
    }));
    const result = await importBackup(watched, fileOf(many(1000)));
    expect(result).toMatchObject({ totalRows: 1001, refusedRows: 0, failed: [] });
    expect(await ids(db)).toHaveLength(1000);
    expect(run.mock.calls.length).toBeLessThan(50);
  });

  it("loses only the bad row of those", async () => {
    const db = device();
    const words = many(300);
    words[7] = word("w0007", { added_at: null });
    words[150] = word("w0150", { list_id: "default-missing" });
    words[299] = word("w0299", { entry_id: { not: "a value" } });
    const result = await importBackup(db, fileOf(words));
    expect(result).toMatchObject({ totalRows: 298, refusedRows: 3, failed: [] });
    expect(await ids(db)).toEqual(
      words.map((row) => row.id).filter((id) => !["w0007", "w0150", "w0299"].includes(id)),
    );
  });

  it("takes a good copy of a built-in word that comes after a bad one", async () => {
    const db = device();
    const builtIn = { ...list, id: "default-a", is_default: 1, updated_at: T1 };
    const inIt = { list_id: "default-a" };
    const words = [word("a", { ...inIt, added_at: null }), word("b", inIt), word("c", inIt)];
    const file = { version: 1, tables: { lists: [builtIn], list_entries: words } };
    const result = await importBackup(db, JSON.stringify(file));
    expect(result).toMatchObject({ refusedRows: 1, keptRows: 1 });
    expect(await ids(db)).toHaveLength(1);
  });

  it("fills in what a row leaves out as if it came alone", async () => {
    const db = device();
    const { position: _, ...unplaced } = word("b");
    await importBackup(db, fileOf([word("a", { position: 5 }), unplaced, word("c")]));
    const rows = "SELECT id, position FROM list_entries ORDER BY id";
    // The one without a place gets the one that its date and id give it in the list.
    expect(await db.getAllAsync(rows)).toEqual([
      { id: "a", position: 5 },
      { id: "b", position: 1 },
      { id: "c", position: 0 },
    ]);
  });
});

describe("the words of a list that is not in the file", () => {
  /** A backup of a damaged database, which lacks the rows of these lists. */
  const without = (file: string, ...ids: string[]) => {
    const data = JSON.parse(file);
    data.tables.lists = data.tables.lists.filter((list: { id: string }) => !ids.includes(list.id));
    return JSON.stringify(data);
  };
  const listsOn = (db: TestDb) =>
    db.getAllAsync("SELECT id, name, updated_at FROM lists WHERE deleted_at IS NULL ORDER BY id");
  const wordsOn = (db: TestDb) =>
    db.getAllAsync("SELECT id, list_id, entry_id FROM list_entries ORDER BY id");

  it("come into a list of their own, and how it was studied stays", async () => {
    const [old, fresh] = [device(), device()];
    for (const id of ["a", "b", "c"]) await add(old, id);
    await old.runAsync("UPDATE srs_cards SET simple_stage = 3 WHERE list_id = 'a'");
    await old.runAsync("UPDATE srs_cards SET reps = 2 WHERE list_id = 'b'");
    const result = await restore(fresh, without(await backupOf(old), "a", "b"));
    expect(result).toMatchObject({ failed: [], refusedRows: 0 });
    expect(result.recoveredLists).toEqual(["Recovered list", "Recovered list 2"]);
    expect(await wordsOn(fresh)).toEqual([
      { id: "c", list_id: "c", entry_id: 1 },
      { id: "recovered-a_", list_id: "recovered-a_", entry_id: 1 },
      { id: "recovered-b_", list_id: "recovered-b_", entry_id: 1 },
    ]);
    expect(
      await fresh.getAllAsync("SELECT id, name, flashcard_mode AS mode FROM lists ORDER BY id"),
    ).toMatchObject([
      { id: "c", name: "c" },
      { id: "recovered-a_", name: "Recovered list", mode: "simple_srs" },
      { id: "recovered-b_", name: "Recovered list 2", mode: "srs" },
    ]);
    // A third one gets a name that is free.
    await add(old, "d");
    const again = await restore(fresh, without(await backupOf(old), "a", "b", "d"));
    expect(again.recoveredLists).toEqual([
      "Recovered list",
      "Recovered list 2",
      "Recovered list 3",
    ]);
    expect(await listsOn(fresh)).toHaveLength(4);
  });

  // As Settings does it: with a sync before the restore, and one after.
  const restoreSignedIn = async (db: TestDb, cloud: TestDb, file: string) => {
    await syncOk(db, cloud);
    const result = await restore(db, file);
    await syncOk(db, cloud);
    return result;
  };
  /** The list as its owner set it up, with a card that was answered twice and its reviews. */
  const addReal = async (db: TestDb) => {
    await add(db, "a");
    await db.runAsync(
      `UPDATE lists SET name = 'My list', flashcard_mode = 'simple_srs', study_position = 1,
         new_per_session = 7`,
    );
    for (const entry of [2, 3])
      await db.runAsync(
        `INSERT INTO list_entries (id, list_id, entry_id, added_at, position, updated_at)
         VALUES (?, 'a', ?, ?, ?, ?)`,
        [`a${entry}`, entry, T0, entry, T0],
      );
    await db.runAsync("UPDATE srs_cards SET reps = 2, simple_stage = 1");
    for (const review of ["r1", "r2"])
      await db.runAsync(
        `INSERT INTO review_logs (id, card_id, rating, state, due, stability, difficulty,
           elapsed_days, scheduled_days, reviewed_at) VALUES (?, 'a', 3, 2, ?, 0, 0, 0, 0, ?)`,
        [review, T0, T0],
      );
  };
  /** What is there of a list. */
  const seen = async (db: TestDb, id: string) => ({
    list: await db.getAllAsync(
      `SELECT name, study_position, new_per_session FROM lists
       WHERE id = ? AND deleted_at IS NULL`,
      [id],
    ),
    words: (
      await db.getAllAsync<{ entry_id: number }>(
        "SELECT entry_id FROM list_entries WHERE list_id = ? AND deleted_at IS NULL ORDER BY 1",
        [id],
      )
    ).map((word) => word.entry_id),
    reps: (
      await db.getAllAsync<{ reps: number }>(
        "SELECT reps FROM srs_cards WHERE list_id = ? AND deleted_at IS NULL",
        [id],
      )
    ).map((card) => card.reps),
  });
  const nothing = { list: [], words: [], reps: [] };
  const real = (reps = 2) => ({
    list: [{ name: "My list", study_position: 1, new_per_session: 7 }],
    words: [1, 2, 3],
    reps: [reps],
  });
  const recovered = { list: [{ name: "Recovered list" }], words: [1, 2, 3], reps: [2] };
  const change = async (db: TestDb, sql: string) => {
    tick();
    await db.runAsync(sql, [new Date().toISOString()]);
  };

  it.each([
    ["left alone", async () => {}],
    ["deleted", (db: TestDb) => deleteList(db, "recovered-a_")],
    [
      "renamed and studied",
      async (db: TestDb) => {
        await change(db, "UPDATE lists SET name = 'Mine', updated_at = ?");
        await change(db, "UPDATE srs_cards SET reps = 1, updated_at = ?");
      },
    ],
  ])("leave the real list as it is when it comes, with theirs %s", async (_, use) => {
    for (const where of ["only on a device that was offline", "in a cloud not reached before"]) {
      const [owner, fresh, third, cloud] = [device(), device(), device(), device()];
      await addReal(owner);
      const file = without(await backupOf(owner), "a");
      // Newer progress than that in the file.
      await change(owner, "UPDATE srs_cards SET reps = 9, updated_at = ?");
      if (where === "in a cloud not reached before") {
        await syncOk(owner, cloud);
        expect((await restore(fresh, file)).recoveredLists).toEqual(["Recovered list"]);
      } else {
        await restoreSignedIn(fresh, cloud, file);
        await syncOk(third, cloud);
        expect(await seen(third, "recovered-a_")).toMatchObject(recovered);
      }
      tick();
      await use(fresh);
      const theirs = await seen(fresh, "recovered-a_");
      for (const db of [fresh, owner, third, fresh, owner]) await syncOk(db, cloud);
      for (const db of [owner, fresh, third, cloud]) {
        expect(await seen(db, "a")).toEqual(real(9));
        expect(await seen(db, "recovered-a_")).toEqual(theirs);
      }
    }
  });

  it("are told from the real ones by the compare, which knows an id by its ending", async () => {
    const [owner, fresh, cloud] = [device(), device(), device()];
    await add(owner, "a-long-id");
    // Both have synced before, and then the cloud has only the one list and the device the other.
    for (const db of [owner, fresh]) await syncOk(db, cloud);
    for (const table of ["srs_cards", "list_entries", "lists"])
      await fresh.runAsync(`DELETE FROM ${table} WHERE id = 'a-long-id'`);
    vi.setSystemTime(Date.now() + 3_600_000); // Just after a sync they would be dated now.
    await restore(fresh, without(await backupOf(owner), "a-long-id"));
    for (const db of [fresh, owner]) await syncOk(db, cloud);
    for (const db of [fresh, owner, cloud]) {
      expect((await seen(db, "a-long-id")).words).toEqual([1]);
      expect((await seen(db, "recovered-a-long-id_")).words).toEqual([1]);
    }
  });

  it("come into a list of their own too if the real one was deleted here", async () => {
    const [owner, other, cloud] = [device(), device(), device()];
    await addReal(owner);
    for (const db of [owner, other]) await syncOk(db, cloud);
    const file = without(await backupOf(owner), "a");
    tick();
    await deleteList(owner, "a");
    await syncOk(owner, cloud);
    const { recoveredLists } = await restoreSignedIn(owner, cloud, file);
    expect(recoveredLists).toEqual(["Recovered list"]);
    await syncOk(other, cloud);
    for (const db of [owner, other, cloud]) {
      expect(await seen(db, "a")).toEqual(nothing);
      expect(await seen(db, "recovered-a_")).toMatchObject(recovered);
    }
  });

  it("come back in the real list, and in no other, if the file has it and it was deleted here", async () => {
    const db = device();
    await addReal(db);
    const file = await backupOf(db);
    tick();
    await deleteList(db, "a");
    expect((await restore(db, file)).recoveredLists).toEqual([]);
    expect(await seen(db, "a")).toEqual(real());
    // Not if it was deleted before the backup, whatever else is in the file.
    tick();
    await deleteList(db, "a");
    const after = await backupOf(db);
    for (const where of [db, device()]) {
      expect((await restore(where, after)).recoveredLists).toEqual([]);
      expect(await seen(where, "a")).toEqual(nothing);
      expect(await listsOn(where)).toEqual([]);
    }
  });

  it("come even if the file has an earlier recovered list of them that was deleted", async () => {
    const db = device();
    await addReal(db);
    const file = await backupOf(db);
    const fresh = device();
    await restore(fresh, without(file, "a"));
    tick();
    await deleteList(fresh, "recovered-a_");
    await restore(fresh, file);
    const damagedAgain = without(await backupOf(fresh), "a");
    for (const where of [device(), fresh]) {
      if (where === fresh) await deleteList(fresh, "a");
      const result = await restore(where, damagedAgain);
      expect(result).toMatchObject({ recoveredLists: ["Recovered list"], refusedRows: 0 });
      expect(await seen(where, "recovered-a_")).toMatchObject(recovered);
    }
  });

  it("make no list of a word that was deleted, if the file has it twice", async () => {
    const old = device();
    await add(old, "a");
    const data = JSON.parse(without(await backupOf(old), "a"));
    const [word] = data.tables.list_entries;
    data.tables.list_entries.push({ ...word, updated_at: T1, deleted_at: T1 });
    expect((await importBackup(device(), JSON.stringify(data))).recoveredLists).toEqual([]);
  });

  it("go everywhere with their list, and the same file brings them back", async () => {
    const [owner, fresh, third, cloud] = [device(), device(), device(), device()];
    await addReal(owner);
    const file = without(await backupOf(owner), "a");
    await restoreSignedIn(fresh, cloud, file);
    await syncOk(third, cloud);
    tick();
    await deleteList(third, "recovered-a_");
    for (const db of [third, fresh]) await syncOk(db, cloud);
    for (const db of [fresh, third, cloud]) expect(await seen(db, "recovered-a_")).toEqual(nothing);
    const { recoveredLists } = await restoreSignedIn(fresh, cloud, file);
    expect(recoveredLists).toEqual(["Recovered list"]);
    await syncOk(third, cloud);
    for (const db of [fresh, third, cloud])
      expect(await seen(db, "recovered-a_")).toMatchObject(recovered);
  });

  it("stay beside the real list if the whole file comes later, each with its reviews", async () => {
    const [owner, fresh] = [device(), device()];
    await addReal(owner);
    const file = await backupOf(owner);
    await restore(fresh, without(file, "a"));
    expect((await restore(fresh, file)).recoveredLists).toEqual([]);
    expect(await seen(fresh, "a")).toEqual(real());
    expect(await seen(fresh, "recovered-a_")).toMatchObject(recovered);
    expect(await fresh.getAllAsync("SELECT id, card_id FROM review_logs ORDER BY id")).toEqual([
      { id: "r1", card_id: "a" },
      { id: "r2", card_id: "a" },
      { id: "recovered-r1_", card_id: "recovered-a_" },
      { id: "recovered-r2_", card_id: "recovered-a_" },
    ]);
    // With the real list here, the damaged file is about that.
    expect((await restore(fresh, without(file, "a"))).recoveredLists).toEqual([]);
    expect(await listsOn(fresh)).toHaveLength(2);
  });

  it("keep what was done with them if the same file is restored again", async () => {
    const [owner, fresh] = [device(), device()];
    await addReal(owner);
    const file = without(await backupOf(owner), "a");
    await restore(fresh, file);
    await change(fresh, "UPDATE lists SET name = 'Mine', updated_at = ?");
    await change(fresh, "UPDATE srs_cards SET reps = 5, updated_at = ?");
    expect((await restore(fresh, file)).recoveredLists).toEqual(["Mine"]);
    expect(await listsOn(fresh)).toMatchObject([{ id: "recovered-a_", name: "Mine" }]);
    expect((await seen(fresh, "recovered-a_")).reps).toEqual([5]);
  });

  it("make no list of a spoilt table of lists, which is told as before", async () => {
    const old = device();
    await add(old, "a");
    const spoilt = JSON.parse(await backupOf(old));
    for (const lists of [5, {}, true]) {
      const result = await importBackup(
        device(),
        JSON.stringify({ ...spoilt, tables: { ...spoilt.tables, lists } }),
      );
      expect(result.recoveredLists).toEqual([]);
      expect(result.succeeded).toContain("user_kanji_notes");
    }
  });

  it("make no list that is there, was deleted, is temporary, built in or of the course", async () => {
    const [old, fresh] = [device(), device()];
    for (const id of ["a", "b"]) await add(old, id);
    await old.runAsync("UPDATE list_entries SET deleted_at = ? WHERE list_id = 'b'", [T1]);
    const data = JSON.parse(without(await backupOf(old), "a", "b"));
    const [word] = data.tables.list_entries;
    for (const id of ["default-x", "_smart_a", "_marked_1", "default-rtk-lesson-1"])
      data.tables.list_entries.push({ ...word, id: `of ${id}`, list_id: id });
    await fresh.runAsync(
      "INSERT INTO lists (id, name, created_at, updated_at) VALUES ('a', 'Here', '', '')",
    );
    const { recoveredLists } = await restore(fresh, JSON.stringify(data));
    expect(recoveredLists).toEqual([]);
    expect(await listsOn(fresh)).toMatchObject([{ id: "a", name: "Here" }]);
  });
});
