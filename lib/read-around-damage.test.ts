/** Databases with spoilt pages, by a driver that says so and by a phone's, which does not. */
import fs from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { WrappedUserDb } from "@/db/user-db";
import { createNativeTestDb } from "@/test/native-user-db";
import { createMigratedDb, createTestDb } from "@/test/test-db";
import { attemptBackup, describeUnread } from "./data-backup";

vi.mock("@/lib/sentry", () => ({ captureException: () => {} }));
vi.mock("@/components/GlobalErrorHandler", () => ({ notifyDbError: () => {} }));

const PAGE = 4096;
const ROWS = 6000;
const TEXT = "本文".repeat(4000);
let intact: Buffer;
/** Where those of the answers begin. */
const indexes: number[] = [];
const roots = new Map<string, number>();
const rootOf = (name: string) => roots.get(name)!;
let pagesOf: (name: string, type?: string) => number[];

beforeAll(() => {
  const db = createMigratedDb();
  db.exec(`
    WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${ROWS})
    INSERT INTO practice_events (id, entry_id, practice_mode, correct, reviewed_at, session_id)
      SELECT 'e' || (i * 7919 % 10007), i, 'flashcard', 1, '2026-01-01T00:00:00.000Z', 's' FROM n;
    WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 60)
    INSERT INTO lists (id, name, description, created_at, updated_at)
      SELECT 'l' || i, 'List ' || i, hex(zeroblob(200)), '', '' FROM n`);
  for (let i = 0; i < 5; i++)
    db.prepare(
      `INSERT INTO books (id, title, raw_content, char_offset, created_at, updated_at)
       VALUES (?, ?, ?, 7, '', '')`,
    ).run(`b${i}`, `Book ${i}`, TEXT);
  const pages = db.prepare("SELECT name, pageno, pagetype FROM dbstat ORDER BY path").all() as {
    name: string;
    pageno: number;
    pagetype: string;
  }[];
  pagesOf = (name, type = "leaf") =>
    pages.filter((page) => page.name === name && page.pagetype === type).map((page) => page.pageno);
  const all = db.prepare("SELECT name, tbl_name, rootpage, type FROM sqlite_master").all();
  for (const { name, tbl_name, rootpage, type } of all as Record<string, never>[]) {
    roots.set(name, rootpage);
    if (type === "index" && tbl_name === "practice_events") indexes.push(rootpage);
  }
  intact = db.serialize();
  db.close();
});

const open: { close: () => void }[] = [];
afterEach(() => {
  while (open.length) open.pop()!.close();
});
/** What a backup gives of it, by either driver, with what is said of it. */
async function backUp(platform: string, spoilt: number[]) {
  const file = Buffer.from(intact);
  for (const page of spoilt) file.fill(0xa5, (page - 1) * PAGE, page * PAGE);
  const raw = new Database(file);
  const db = platform === "phone" ? createNativeTestDb(raw) : createTestDb(raw);
  open.push(db);
  const { tables, unread, failed } = await (db as WrappedUserDb).alone(attemptBackup);
  return { tables, failed, said: describeUnread(unread) };
}
const middle = <T>(all: T[]) => all[Math.floor(all.length / 2)];

describe.each(["phone", "browser"])("a backup of a damaged database on a %s", (platform) => {
  beforeAll(() => void vi.spyOn(console, "error").mockImplementation(() => {}));

  it("has everything of an intact one, and says nothing", async () => {
    const { tables, failed, said } = await backUp(platform, []);
    expect(tables.practice_events).toHaveLength(ROWS);
    expect(tables.books.map((book) => book.raw_content)).toEqual(Array(5).fill(TEXT));
    expect([failed, said]).toEqual([[], ""]);
  });

  it.each([
    ["the first page", (pages: number[]) => [pages[0]]],
    ["a page in the middle", (pages: number[]) => [middle(pages)]],
    ["the last page", (pages: number[]) => [pages.at(-1)!]],
    ["two pages with a whole one between", (pages: number[]) => [pages[20], pages[22]]],
  ])("has all around %s, and says how many are lost", async (_, choose) => {
    const spoilt = choose(pagesOf("practice_events"));
    const { tables, failed, said } = await backUp(platform, spoilt);
    const read = tables.practice_events.length;
    expect(read).toBeLessThan(ROWS);
    expect(read).toBeGreaterThan(ROWS - 80 * spoilt.length);
    expect(new Set(tables.practice_events.map(({ id }) => id)).size).toBe(read);
    expect(failed).toEqual(["some practice_events"]);
    expect(said).toBe(`${ROWS - read} of 6,000 answers`);
  });

  it("does with any index that is whole, and without one cannot say how many", async () => {
    const leaf = middle(pagesOf("practice_events"));
    const key = "sqlite_autoindex_practice_events_1";
    const { tables, said } = await backUp(platform, [leaf, rootOf(key)]);
    const lost = ROWS - tables.practice_events.length;
    expect(said).toBe(`${lost} of 6,000 answers`);
    const without = await backUp(platform, [leaf, ...indexes]);
    expect(without.tables.practice_events).toHaveLength(ROWS - lost);
    expect(without.said).toBe("some answers");
  });

  it("says that a whole table is lost", async () => {
    const { tables, failed, said } = await backUp(platform, [rootOf("practice_events")]);
    expect(tables.practice_events).toBeUndefined();
    expect(tables.lists).toHaveLength(60);
    expect(failed).toEqual(["practice_events"]);
    expect(said).toBe("all 6,000 answers");
  });

  it("has a book whose text is lost, and says so", async () => {
    const { tables, failed, said } = await backUp(platform, [middle(pagesOf("books", "overflow"))]);
    expect(tables.books).toHaveLength(5);
    const [book, ...others] = tables.books.filter((each) => each.raw_content !== TEXT);
    expect(others).toEqual([]);
    expect(book).toMatchObject({ raw_content: null, char_offset: 7, is_default: 0 });
    expect(book.title).toBe(`Book ${book.id.slice(1)}`);
    expect(failed).toEqual(["some books"]);
    expect(said).toBe("1 of 5 texts of books");
  });
});

it("has what is left of a file that was cut off, by the engine of the phones", async () => {
  // SQLite as the phones have it, which the app's library for the cloud brings along.
  const Libsql = createRequire(require.resolve("@libsql/client"))("libsql") as typeof Database;
  const folder = fs.mkdtempSync(path.join(tmpdir(), "cut-off-"));
  const file = path.join(folder, "user.db");
  fs.writeFileSync(file, intact.subarray(0, intact.length - 4 * PAGE));
  const raw = new Libsql(file);
  const db = createNativeTestDb(raw);
  const { tables, unread } = await (db as WrappedUserDb).alone(attemptBackup);
  expect(tables.practice_events).toHaveLength(ROWS);
  expect(tables.lists).toHaveLength(60);
  expect(tables.books).toHaveLength(5);
  expect(describeUnread(unread)).toBe("1 of 5 texts of books");
  expect(raw.prepare("PRAGMA writable_schema").all()).toEqual([
    expect.objectContaining({ writable_schema: 0 }),
  ]);
  db.close();
  fs.rmSync(folder, { recursive: true });
});
