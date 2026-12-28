/**
 * What a restore does with rows deleted or changed on either side of the
 * backup, and what the next sync then makes of them. Runs the real backup,
 * restore and sync engine; the cloud is a second in-memory database.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Client } from "@libsql/client/web";
import { createTestDb } from "@/test/test-db";
import { sync } from "@/db/sync-engine";
import { softDelete } from "@/db/sync-helpers";
import { attemptBackup, importBackup, BOOK_TEXT } from "./data-backup";
import { seedDefaultBookIfNeeded } from "./seed-default-lists";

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

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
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

function cloudFor(db: TestDb): Client {
  const execute = async (stmt: string | { sql: string; args?: any[] }) => {
    const { sql, args = [] } = typeof stmt === "string" ? { sql: stmt } : stmt;
    if (/^\s*(SELECT|PRAGMA)/i.test(sql)) return { rows: await db.getAllAsync(sql, args) };
    await db.runAsync(sql, args);
    return { rows: [] };
  };
  const batch = async (stmts: any[]) => {
    const results = [];
    for (const stmt of stmts) results.push(await execute(stmt));
    return results;
  };
  return { execute, batch } as unknown as Client;
}

async function syncOk(db: TestDb, cloud: TestDb) {
  expect(await sync(db, cloudFor(cloud))).toMatchObject({ ok: true });
}

describe("a row deleted before the backup", () => {
  it("stays deleted on a new install, and in the cloud", async () => {
    const [old, fresh, cloud] = [device(), device(), device()];
    await add(old, "keep");
    await add(old, "gone");
    await syncOk(old, cloud);
    await remove(old, "gone");
    await syncOk(old, cloud);

    await importBackup(fresh, await backupOf(old));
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
    await importBackup(fresh, asOldFile(await backupOf(old)));
    expect(await visible(fresh)).toEqual(all("gone", "keep"));
    await syncOk(fresh, cloud);
    expect(await visible(fresh)).toEqual(all("keep"));
    expect(await visible(cloud)).toEqual(all("keep"));
  });

  it("stays deleted when an old file is restored where the deletion is known", async () => {
    const db = device();
    await add(db, "gone");
    await remove(db, "gone");
    await importBackup(db, asOldFile(await backupOf(db)));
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

    const result = await importBackup(db, file);
    expect(result.failed).toEqual([]);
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
    await importBackup(db, file);
    expect(await db.getFirstAsync("SELECT deleted_at, updated_at FROM lists")).toEqual({
      deleted_at: null,
      updated_at: "2999-01-01T00:00:00.001Z",
    });
  });

  it("is deleted again by the cloud if this install had not heard", async () => {
    // The restored row keeps its own date, so that it cannot overwrite newer
    // work in the cloud either. Restoring again after the sync brings it back.
    const [old, fresh, cloud] = [device(), device(), device()];
    await add(old, "back");
    const file = await backupOf(old);
    await remove(old, "back");
    await syncOk(old, cloud);

    await importBackup(fresh, file);
    await syncOk(fresh, cloud);
    expect(await visible(fresh)).toEqual(all());
    await importBackup(fresh, file);
    await syncOk(fresh, cloud);
    expect(await visible(cloud)).toEqual(all("back"));
  });
});

describe("a row changed after the backup", () => {
  it("keeps the newer version, and says so", async () => {
    const [db, cloud] = [device(), device()];
    await add(db, "a");
    const file = await backupOf(db);
    await db.runAsync("UPDATE user_kanji_notes SET mnemonic = 'new', updated_at = ?", [T1]);
    await syncOk(db, cloud);

    const result = await importBackup(db, file);
    expect(result).toMatchObject({ keptRows: 1, totalRows: 4 });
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
    await importBackup(fresh, await backupOf(old));
    expect(await fresh.getFirstAsync("SELECT char_offset FROM books")).toEqual({
      char_offset: 500,
    });
  });
});

it("uploads what it restores, on an install that has synced since", async () => {
  const [old, fresh, cloud] = [device(), device(), device()];
  await add(old, "a");
  await add(fresh, "b", new Date().toISOString());
  await syncOk(fresh, cloud);
  await importBackup(fresh, await backupOf(old));
  await syncOk(fresh, cloud);
  expect(await visible(cloud)).toEqual(all("a", "b"));
});

describe("the text of a book", () => {
  it("is restored, with where the book came from", async () => {
    const [old, fresh] = [device(), device()];
    await add(old, "book");
    await importBackup(fresh, await backupOf(old));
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
    // An earlier restore lost the text, and the book has been opened since.
    await empty.runAsync("UPDATE books SET raw_content = NULL, updated_at = ?", [T1]);
    const [withText, without] = [await backupOf(full), await backupOf(empty)];

    await importBackup(empty, withText);
    await importBackup(full, without);
    for (const db of [empty, full]) {
      expect(await db.getFirstAsync("SELECT raw_content, updated_at FROM books")).toEqual({
        raw_content: "bookの本文",
        updated_at: T1,
      });
    }
  });

  it("is left out for a deleted book", async () => {
    const db = device();
    await add(db, "book");
    await remove(db, "book");
    expect((await attemptBackup(db)).tables.books[0]).not.toHaveProperty("raw_content");
  });

  it("costs only itself when a damaged database cannot read it", async () => {
    const db = device();
    await add(db, "good");
    await add(db, "bad");
    const damaged = {
      ...db,
      getAllAsync: async (sql: string, params?: any[]) => {
        if (/raw_content/.test(sql)) throw new Error("database disk image is malformed");
        return db.getAllAsync(sql, params);
      },
      getFirstAsync: async (sql: string, params?: any[]) => {
        if (/raw_content/.test(sql) && params?.[0] === "bad") {
          throw new Error("database disk image is malformed");
        }
        return db.getFirstAsync(sql, params);
      },
    } as TestDb;
    const { tables, succeeded, failed } = await attemptBackup(damaged);
    expect(succeeded).toContain("books");
    expect(failed).toEqual([BOOK_TEXT]);
    expect(tables.books.map((book) => [book.id, book.raw_content])).toEqual([
      ["good", "goodの本文"],
      ["bad", undefined],
    ]);
  });
});
