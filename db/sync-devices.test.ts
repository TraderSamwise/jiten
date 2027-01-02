/**
 * Two devices and one server, driven through the real engine.
 *
 * `sync-engine.test.ts` checks one sync at a time. This checks what is left once
 * every device has synced until nothing changes: the newest edit to each row, on
 * every device and on the server.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type Database from "better-sqlite3";
import type { Client, InStatement } from "@libsql/client/web";
import { connect, createSyncServer } from "@/test/sync-server";
import { createNativeTestDb } from "@/test/native-user-db";
import { oldSync } from "@/test/old-app";
import { createTestDb, withStatements } from "@/test/test-db";
import { addEntryToList, removeEntryFromList } from "@/lib/quick-bookmark";
import { clearPin, setPin } from "@/lib/furigana-pins";
import { importListToDb } from "@/lib/list-transfer";
import { logSessionSummary, recordConfusion } from "@/lib/practice-logger";
import { getEntryPracticeStats } from "@/lib/practice-stats";
import { seedDefaultListsIfNeeded } from "@/lib/seed-default-lists";
import { importBackup } from "@/lib/data-backup";
import { attemptBackup } from "@/test/backup";
import { importArticle } from "@/lib/article-import";
import { addDownloaded, addImported, deleteBook, setBookSaved } from "@/lib/saved-books";
import { createJitenReaderBookSource } from "@/app/(tabs)/reader/book-source";
import { getUserDrizzle } from "./drizzle";
import { changeDataOwner, setDataOwner } from "./data-owner";
import { isStorageFullError } from "./db-errors";
import { bookTextsOf, type SyncOptions, type SyncResult } from "./sync-engine";
import type { WrappedUserDb } from "./user-db";
import { awardCrown } from "./rtk-progress";
import { repairRatchetedIntervals } from "./simple-repair";
import { isEdit } from "./web-lock";
import {
  CLOUD_APPEND_TABLES,
  deleteSelectedData,
  LOCAL_APPEND_TABLES,
  MUTABLE_TABLES,
  resetLocalUserData,
  softDelete,
} from "./sync-helpers";
import { COMPARED_VERSION_KEY, LISTS_VERSION_KEY } from "./sync-local";
import { USER_DB_MIGRATIONS } from "./user-migrations";

vi.mock("@/components/GlobalErrorHandler", () => ({ notifyDbError: () => {} }));
vi.mock("@/lib/sentry", () => ({ captureException: () => {} }));

type Row = Record<string, unknown>;
type Sync = (
  db: WrappedUserDb,
  turso: Client,
  options?: Omit<SyncOptions, "userId">,
) => Promise<SyncResult>;
type TestDb = ReturnType<typeof createTestDb>;
interface Device {
  db: TestDb;
  sync: Sync;
  old?: boolean;
  /** Its connection, if requests are to be given up. */
  turso?: Client;
}

const TABLES = {
  lists: "id",
  list_entries: "id",
  srs_cards: "id",
  user_kanji_notes: "literal",
  furigana_pins: "id",
  course_progress: "id",
} as const;

let server: Database.Database;
let devices: Device[];

async function addDevice(open: () => TestDb = createTestDb): Promise<Device> {
  // The engine keeps a column cache in a module global, and each device has its own.
  vi.resetModules();
  const { sync } = await import("./sync-engine");
  const device: Device = {
    db: open(),
    sync: (db, turso, options) => sync(db, turso, { userId: "me", ...options }),
  };
  await setDataOwner(device.db, "me");
  devices.push(device);
  return device;
}

const pass = (ms: number) => vi.setSystemTime(Date.now() + ms);
const now = () => new Date().toISOString();

/** One that never updates. What it misses itself is not looked at. */
async function addOldDevice() {
  const device: Device = {
    db: createTestDb(),
    old: true,
    sync: async (db, turso) => {
      const error = await oldSync(db, turso).then(() => undefined, String);
      return { ok: !error, error, pulled: 0, pushed: 0 };
    },
  };
  devices.push(device);
}

async function syncOn(device: Device, onPull?: () => Promise<void>) {
  pass(1000);
  const turso = device.turso ?? connect(server);
  const result = await device.sync(device.db, turso, { onPullApplied: onPull });
  pass(1000);
  return result;
}

/** Everyone syncs in turn, four times over. */
async function settle(): Promise<string[]> {
  const last: string[] = [];
  for (let round = 0; round < 4; round++)
    for (const [i, device] of devices.entries()) last[i] = (await syncOn(device)).error ?? "ok";
  return last;
}

async function saveNote({ db }: Device, literal: string, mnemonic: string) {
  await db.runAsync(
    `INSERT INTO user_kanji_notes (literal, mnemonic, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(literal) DO UPDATE SET mnemonic = excluded.mnemonic,
       updated_at = excluded.updated_at, deleted_at = NULL`,
    [literal, mnemonic, now()],
  );
}
const noteOn = async ({ db }: Device, literal: string) =>
  (
    await db.getFirstAsync<{ mnemonic: string }>(
      "SELECT mnemonic FROM user_kanji_notes WHERE literal = ?",
      [literal],
    )
  )?.mnemonic;

const setPins = ({ db }: Device, many: number, reading: string) =>
  db.runAsync(
    `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?)
     INSERT INTO furigana_pins (id, book_id, surface, reading, created_at, updated_at)
     SELECT 'many ' || i, 'many', i, ?, '2027', ? FROM n WHERE 1
     ON CONFLICT(id) DO UPDATE SET reading = excluded.reading, updated_at = excluded.updated_at`,
    [many, reading, now()],
  );

async function createList({ db }: Device, id: string, isDefault = 0) {
  await db.runAsync(
    "INSERT INTO lists (id, name, is_default, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
    [id, id, isDefault, now(), now()],
  );
}
const count = async ({ db }: Device, from: string) =>
  (await db.getFirstAsync<{ n: number }>(`SELECT COUNT(*) AS n FROM ${from}`))!.n;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2027, 0, 1) });
  for (const level of ["log", "warn", "error"] as const)
    vi.spyOn(console, level).mockImplementation(() => {});
  server = createSyncServer();
  devices = [];
  await addDevice();
  await addDevice();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const { db } of devices) db.close();
  server.close();
});

describe("two devices, one account", () => {
  it("carries an edit and then its deletion", async () => {
    const [a, b] = devices;
    await saveNote(a, "水", "from a");
    await syncOn(a);
    await syncOn(b);
    expect(await noteOn(b, "水")).toBe("from a");

    await softDelete(b.db, "user_kanji_notes", "literal = ?", ["水"]);
    await settle();
    expect(await count(a, "user_kanji_notes WHERE deleted_at IS NULL")).toBe(0);
  });

  it("delivers an edit made before the other device's last pull", async () => {
    const [a, b] = devices;
    await saveNote(b, "水", "from b");
    await syncOn(a);
    await syncOn(b);
    await settle();
    expect(await noteOn(a, "水")).toBe("from b");
  });

  it("keeps an edit made to a row the running sync has just pulled", async () => {
    const [a, b] = devices;
    await saveNote(b, "水", "from b");
    await syncOn(b);
    await syncOn(a, async () => {
      pass(10);
      await saveNote(a, "水", "typed during the sync");
      pass(10);
    });
    await settle();
    expect(await noteOn(b, "水")).toBe("typed during the sync");
  });

  it("sends a practice session that a sync ran in the middle of", async () => {
    const [a, b] = devices;
    const started = Date.now();
    await syncOn(a);
    await logSessionSummary(getUserDrizzle(a.db), {
      sessionId: "s",
      listId: "l",
      practiceMode: "flashcard",
      startedAt: new Date(started).toISOString(),
      durationMs: Date.now() - started,
      totalItems: 1,
      correctCount: 1,
    });
    await settle();
    expect(await count(b, "practice_sessions")).toBe(1);
  });

  it("sends the cards of a list imported with its study history", async () => {
    const [a, b] = devices;
    const old = "2026-01-01T00:00:00.000Z";
    const card = {
      ...{ entryId: 1, due: old, stability: 3, difficulty: 5, elapsedDays: 1, scheduledDays: 3 },
      ...{ reps: 4, lapses: 0, state: 2, lastReview: old, frontMode: "kanji", backMode: "english" },
      ...{ createdAt: old, updatedAt: old, reviewLogs: [] },
    };
    const file = {
      list: { name: "Shared", description: null, flashcardMode: "srs" },
      entries: [{ entryId: 1, addedAt: old }],
      studyHistory: { studyPosition: 0, srsCards: [card] },
    };
    await syncOn(a);
    await importListToDb(a.db, file as unknown as Parameters<typeof importListToDb>[1], true);
    await settle();
    expect(await count(b, "srs_cards")).toBe(1);
  });

  it("brings a text that was imported again to who lacks it too, under the old date", async () => {
    const [a, b] = devices;
    const at = "2026-03-08T10:00:00.000Z";
    for (const { db } of [a, b])
      await db.runAsync(
        `INSERT INTO books (id, title, source, char_offset, total_chars, created_at, updated_at)
         VALUES ('b', 'B', 'import', 2, 4, ?, ?)`,
        [at, at],
      );
    await syncOn(a);
    await syncOn(b);
    expect(await addImported(a.db, "B", "本文。。")).toBe("b");
    await syncOn(a);
    await syncOn(b);
    for (const { db } of [a, b])
      expect(
        await db.getAllAsync("SELECT id, raw_content, char_offset, updated_at FROM books"),
      ).toEqual([{ id: "b", raw_content: "本文。。", char_offset: 2, updated_at: at }]);
  });

  it.each([
    ["another text", "別の版。。。。。", 2],
    ["the same text", "本文。。本文。。", 1],
  ])("gives an import the cloud's text if that is %s", async (_what, text, count) => {
    const [a, b] = devices;
    const at = "2026-03-08T10:00:00.000Z";
    const add = ({ db }: Device, rawContent: string | null) =>
      db.runAsync(
        `INSERT INTO books (id, title, source, raw_content, char_offset, total_chars, created_at, updated_at)
         VALUES ('b', 'B', 'import', ?, 2, 8, ?, ?)`,
        [rawContent, at, at],
      );
    await add(a, "本文。。本文。。");
    await syncOn(a);
    await add(b, null);
    await addImported(b.db, "B", text, bookTextsOf(connect(server)));
    await syncOn(b);
    await syncOn(a);
    for (const { db } of [a, b]) {
      const books = await db.getAllAsync<Row>("SELECT id, raw_content AS text FROM books");
      expect(books).toHaveLength(count);
      expect(books.find(({ id }) => id === "b")!.text).toBe("本文。。本文。。");
      expect(books.map((book) => book.text)).toContain(text);
    }
  });

  it("gives a book the file's text without an answer of the cloud only if it is as long", async () => {
    const [{ db }] = devices;
    for (const [title, length] of [
      ["as long", 8],
      ["about as long", 80],
    ] as const)
      await db.runAsync(
        `INSERT INTO books (id, title, source, char_offset, total_chars, created_at, updated_at)
         VALUES (?, ?, 'import', 2, ?, '', '')`,
        [title, title, length],
      );
    const noAnswer = () => Promise.reject(new Error("Network request failed"));
    expect(await addImported(db, "as long", "本文。。本文。。", noAnswer)).toBe("as long");
    const other = await addImported(
      db,
      "about as long",
      "本文。。本文。。".repeat(10) + "。",
      noAnswer,
    );
    expect(other).not.toBe("about as long");
  });

  it("removes a book from every library", async () => {
    const [a, b] = devices;
    await a.db.runAsync(
      "INSERT INTO books (id, title, raw_content, created_at, updated_at) VALUES ('b', 'B', 'text', ?, ?)",
      [now(), now()],
    );
    await syncOn(a);
    await syncOn(b);
    await setBookSaved(a.db, "b", 0);
    await settle();
    expect(await count(b, "books WHERE saved = 1")).toBe(0);
  });

  it("brings a saved article with its text, and removes it everywhere", async () => {
    const [a, b] = devices;
    const id = await importArticle(a.db, {
      title: "記事",
      content: "本文。",
      url: "https://example.com/news/1",
      byline: "",
      imageUrl: "/ogp.png",
    });
    await settle();
    // Until it is saved it is only on the device it was shared on.
    expect(await count(b, "books")).toBe(0);

    await setBookSaved(a.db, id, 1);
    await settle();
    expect(await b.db.getAllAsync("SELECT id, source, saved, raw_content FROM books")).toEqual([
      { id, source: "article", saved: 1, raw_content: "本文。" },
    ]);

    await softDelete(b.db, "books", "id = ?", [id]);
    await settle();
    expect(await count(a, "books WHERE deleted_at IS NULL")).toBe(0);
  });

  it("keeps the place read last though another device opened the book before it had synced", async () => {
    const [a, b] = devices;
    await a.db.runAsync(
      "INSERT INTO books (id, title, raw_content, created_at, updated_at) VALUES ('b', 'B', 'text', ?, ?)",
      [now(), now()],
    );
    await settle();
    const open = ({ db }: Device) => createJitenReaderBookSource(db, () => {});
    await open(a).saveProgress({ bookId: "b", charOffset: 500 });
    await syncOn(a);
    // As a tab does that the browser opens again as it starts.
    await open(b).loadBook("b");
    await open(b).markOpened!("b");
    await settle();
    for (const device of devices)
      expect(await open(device).loadBook("b")).toMatchObject({ charOffset: 500 });
  });

  /** Lets `device` give up the first request that matches, and returns what makes it arrive. */
  function giveUpFirst(device: Device, sent: RegExp) {
    let late: (() => void) | undefined;
    const turso = connect(
      server,
      () => false,
      (arrive) => {
        if (late || !sent.test(lastSent)) return false;
        late = arrive;
        return true;
      },
    );
    let lastSent = "";
    device.turso = Object.fromEntries(
      Object.entries(turso).map(([call, send]) => [
        call,
        (what: unknown) => {
          lastSent = JSON.stringify(what);
          return send(what);
        },
      ]),
    ) as unknown as Client;
    return () => late!();
  }

  it("tells the others of rows that arrive though the rest of them never did", async () => {
    const [a, b] = devices;
    await settle();
    await setPins(a, 600, "from a");
    const arrive = giveUpFirst(a, /INSERT OR IGNORE INTO furigana_pins/);
    expect((await syncOn(a)).ok).toBe(false);
    arrive();
    // The first device is not opened again.
    await syncOn(b);
    expect(await count(b, "furigana_pins")).toBe(500);
  });

  it("tells the others of rows that got through though the server refuses the rest", async () => {
    const [a, b] = devices;
    await settle();
    const version = () => onServer("SELECT value FROM sync_meta WHERE key = 'push_version'");
    const before = version();
    await setPins(a, 501, "from a");
    giveUpFirst(a, /"many 501"/);
    expect((await syncOn(a)).ok).toBe(false);
    server.exec(`CREATE TRIGGER refuse BEFORE INSERT ON furigana_pins WHEN NEW.id = 'many 501'
      BEGIN SELECT RAISE(ABORT, 'constraint failed'); END`);
    const stored = version();
    expect(stored).not.toEqual(before);
    for (let i = 0; i < 2; i++) expect((await syncOn(a)).ok).toBe(true);
    // Nothing more was stored, and each new version has every other device compare.
    expect(version()).toEqual(stored);
    await syncOn(b);
    expect(await count(b, "furigana_pins")).toBe(500);
  });

  it("does not compare for its own push, however many batches that has", async () => {
    const [a] = devices;
    await settle();
    await setPins(a, 1100, "from a");
    const compared = () =>
      a.db.getFirstAsync("SELECT value FROM sync_meta WHERE key = ?", [COMPARED_VERSION_KEY]);
    const before = await compared();
    await syncOn(a);
    const after = await compared();
    expect(after).not.toEqual(before);
    expect([after]).toEqual(onServer("SELECT value FROM sync_meta WHERE key = 'push_version'"));
  });

  it("keeps a session that ended after the history was deleted, though that arrives late", async () => {
    const [a, b] = devices;
    const study = (id: string) =>
      a.db.runAsync(
        `INSERT INTO practice_sessions (id, session_id, practice_mode, started_at, duration_ms,
           total_items, correct_count) VALUES (?, ?, 'srs', ?, 1000, 1, 1)`,
        [id, id, now()],
      );
    await study("old");
    pass(60_000);
    await settle();
    const arrive = giveUpFirst(a, /DELETE FROM practice_sessions/);
    await deleteSelectedData(a.db, a.turso!, new Set(["practice"]));
    expect((await syncOn(a)).ok).toBe(false);
    pass(60_000);
    await study("new");
    pass(60_000);
    expect((await syncOn(a)).ok).toBe(true);
    arrive();
    await syncOn(b);
    expect(onServer("SELECT id FROM practice_sessions")).toEqual([{ id: "new" }]);
    expect(await count(b, "practice_sessions WHERE id = 'new'")).toBe(1);
  });

  it("keeps the text of a book though another device's arrives after it", async () => {
    const [a, b] = devices;
    const book = `INSERT INTO books (id, title, raw_content, created_at, updated_at)
      VALUES ('b', 'B', ?, '2027', '2027-01-01T00:00:00.000Z')`;
    await a.db.runAsync(book, ["from a"]);
    await b.db.runAsync(book, ["from b"]);
    const arrive = giveUpFirst(a, /UPDATE books SET raw_content/);
    expect((await syncOn(a)).ok).toBe(false);
    await syncOn(b);
    arrive();
    const c = await addDevice();
    await syncOn(c);
    expect(onServer("SELECT raw_content FROM books")).toEqual([{ raw_content: "from b" }]);
    expect(await count(c, "books WHERE raw_content = 'from b'")).toBe(1);
  });

  // Mixed edits and syncs, never overlapping. Replay one failure with its seed.
  it.each([
    ["everywhere, whatever the order", ""],
    ["everywhere else beside an old version of the app", "old app"],
    ["everywhere, though requests that were given up arrive later", "late requests"],
  ])(
    "ends with the newest edit %s",
    async (_, beside) => {
      const wrong: string[] = [];
      for (let seed = 1; seed <= 10; seed++) {
        for (const { db } of devices.splice(0)) db.close();
        server.close();
        server = createSyncServer();
        await addDevice();
        await addDevice();
        if (beside === "old app") await addOldDevice();
        if (!(await newestEditWins(seed, beside === "late requests"))) wrong.push(`seed ${seed}`);
      }
      expect(wrong).toEqual([]);
    },
    20_000,
  );
});

const LATEST = USER_DB_MIGRATIONS.length - 1;
const onServer = (sql: string) => server.prepare(sql).all() as Row[];
const setMeta = ({ db }: Device, key: string, value: string) =>
  db.runAsync("INSERT OR REPLACE INTO sync_meta (key, value) VALUES (?, ?)", [key, value]);

/** What a build before JTN-49 wrote down after setting up the server, whether or not it had. */
async function recordSetUp(device: Device, version: number, known: (table: string) => string[]) {
  const synced = [...MUTABLE_TABLES, ...CLOUD_APPEND_TABLES].map((table) => table.name);
  await setMeta(device, "remote_schema_version", String(version));
  await setMeta(
    device,
    "columns_cache",
    JSON.stringify(Object.fromEntries(synced.map((table) => [table, known(table)]))),
  );
}
const serverColumns = (table: string) =>
  onServer(`PRAGMA table_info(${table})`).map((column) => String(column.name));

describe("setting up the server", () => {
  it.each([1, 2, 3, 4])("starts over when request %i of the first sync fails", async (n) => {
    const [a, b] = devices;
    await saveNote(a, "水", "from a");
    let sent = 0;
    const lost = await a.sync(
      a.db,
      connect(server, () => ++sent >= n),
    );
    expect(lost.ok).toBe(false);
    expect(await settle()).toEqual(["ok", "ok"]);
    expect(await noteOn(b, "水")).toBe("from a");
  });

  it("only ever sends statements that can run twice", () => {
    const repeatable =
      /^\s*(CREATE TABLE IF NOT EXISTS|CREATE (UNIQUE )?INDEX IF NOT EXISTS|CREATE TRIGGER IF NOT EXISTS|DROP INDEX IF EXISTS|ALTER TABLE \w+ ADD COLUMN|UPDATE|DELETE)\s/i;
    expect(USER_DB_MIGRATIONS.filter((sql) => !repeatable.test(sql))).toEqual([]);
  });

  it("asks the server about its tables only once", async () => {
    const [a] = devices;
    await syncOn(a);
    const turso = connect(server);
    const batch = vi.spyOn(turso, "batch");
    expect((await a.sync(a.db, turso)).ok).toBe(true);
    expect(batch).not.toHaveBeenCalled();
  });

  it("finishes when another device sets it up at the same moment", async () => {
    const [a, b] = devices;
    const turso = connect(server);
    const { batch } = turso;
    let first = true;
    turso.batch = async (statements, mode) => {
      const result = await batch(statements, mode);
      if (first) {
        first = false;
        await syncOn(b);
      }
      return result;
    };
    expect((await a.sync(a.db, turso)).error).toBeUndefined();
  });

  it("ignores a column only a newer app knows", async () => {
    const [a, b] = devices;
    await syncOn(a);
    server.exec("ALTER TABLE user_kanji_notes ADD COLUMN from_the_future TEXT");
    await saveNote(a, "水", "from a");
    expect(await settle()).toEqual(["ok", "ok"]);
    expect(await noteOn(b, "水")).toBe("from a");
  });

  it("recovers a device that recorded an empty server as set up", async () => {
    const [a, b] = devices;
    await saveNote(a, "水", "from a");
    await recordSetUp(a, LATEST, () => []);
    expect(await settle()).toEqual(["ok", "ok"]);
    expect(await noteOn(b, "水")).toBe("from a");
  });

  it("recovers a device that took every table for missing and skipped it", async () => {
    const [a, b] = devices;
    await saveNote(a, "水", "from a");
    await saveNote(b, "火", "from b");
    await syncOn(b);
    // Its syncs did nothing and said "ok", so its cursors are past both edits.
    pass(60_000);
    await recordSetUp(a, LATEST, () => []);
    await setMeta(a, "last_pulled_at", now());
    await setMeta(a, "last_pushed_at", now());
    await syncOn(a);
    expect(await noteOn(a, "火")).toBe("from b");
    expect(onServer("SELECT mnemonic FROM user_kanji_notes WHERE literal = '水'")).toEqual([
      { mnemonic: "from a" },
    ]);
  });

  it("does not send old rows if the sync that caught up then failed", async () => {
    const [a, b] = devices;
    await saveNote(a, "水", "old from a");
    pass(1000);
    await saveNote(b, "水", "newer from b");
    await syncOn(b);
    await recordSetUp(a, LATEST, () => []);
    await setMeta(a, "last_seen_push_version", "1");
    await setMeta(a, "last_pulled_at", now());
    // Set-up and catching up take three requests; the version check is the fourth.
    let sent = 0;
    const lost = await a.sync(
      a.db,
      connect(server, () => ++sent >= 4),
    );
    expect(lost.ok).toBe(false);
    await syncOn(a);
    expect(await noteOn(a, "水")).toBe("newer from b");
    expect(onServer("SELECT mnemonic FROM user_kanji_notes")).toEqual([
      { mnemonic: "newer from b" },
    ]);
  });

  it("does not send its old copy of a row edited elsewhere while it catches up", async () => {
    const [a, b] = devices;
    await saveNote(a, "水", "old");
    await syncOn(a);
    await syncOn(b);
    await recordSetUp(a, LATEST, (table) =>
      table === "course_progress" ? [] : serverColumns(table),
    );
    await saveNote(a, "火", "something to send");
    pass(1000);
    const turso = connect(server);
    const { migrate } = turso;
    turso.migrate = async (statements) => {
      await saveNote(b, "水", "newer from b");
      await syncOn(b);
      return migrate(statements);
    };
    expect((await a.sync(a.db, turso)).ok).toBe(true);
    const water = "SELECT mnemonic FROM user_kanji_notes WHERE literal = '水'";
    expect(onServer(water)).toEqual([{ mnemonic: "newer from b" }]);
  });

  it("pushes nothing for a table that is new in this release", async () => {
    const [a] = devices;
    await saveNote(a, "水", "from a");
    await syncOn(a);
    const created = USER_DB_MIGRATIONS.findIndex((sql) => /TABLE.* course_progress/.test(sql));
    await recordSetUp(a, created - 1, (table) =>
      table === "course_progress" ? [] : serverColumns(table),
    );
    pass(1000);
    expect(await a.sync(a.db, connect(server))).toMatchObject({ ok: true, pushed: 0 });
  });

  it("takes the rows of a table that is new here, though nobody has pushed since", async () => {
    const [a, b] = devices;
    await awardCrown(b.db, { course: "rtk", unit: 1, node: 1 }, 1);
    await syncOn(b);
    await syncOn(a);
    // As if the build that synced here until now had not known the table.
    await a.db.runAsync("DELETE FROM course_progress");
    const created = USER_DB_MIGRATIONS.findIndex((sql) => /TABLE.* course_progress/.test(sql));
    await recordSetUp(a, created - 1, (table) =>
      table === "course_progress" ? [] : serverColumns(table),
    );
    await syncOn(a);
    expect(await a.db.getAllAsync("SELECT crown FROM course_progress")).toEqual([{ crown: 1 }]);
  });

  it("ignores a column that a newer app left here before it was rolled back", async () => {
    const [a, b] = devices;
    await a.db.runAsync("ALTER TABLE user_kanji_notes ADD COLUMN from_the_future TEXT");
    await saveNote(a, "水", "from a");
    expect(await settle()).toEqual(["ok", "ok"]);
    expect(await noteOn(b, "水")).toBe("from a");
    const batch = vi.spyOn(server, "prepare");
    await syncOn(a);
    expect(batch.mock.calls.filter(([sql]) => /table_info/.test(sql))).toEqual([]);
  });

  it("still syncs such a column when the server has it as well", async () => {
    const [a, b] = devices;
    await syncOn(a);
    const add = "ALTER TABLE user_kanji_notes ADD COLUMN from_the_future TEXT";
    server.exec(add);
    for (const { db } of devices) await db.runAsync(add);
    await saveNote(b, "水", "from b");
    await b.db.runAsync("UPDATE user_kanji_notes SET from_the_future = 'kept'");
    await syncOn(b);
    // Pulled before the column was synced here, and now due for a repair.
    await syncOn(a);
    await a.db.runAsync("UPDATE user_kanji_notes SET from_the_future = NULL");
    await recordSetUp(a, LATEST, (table) =>
      serverColumns(table).filter((c) => c !== "from_the_future" && c !== "new_per_session"),
    );
    await syncOn(a);
    await saveNote(a, "水", "edited on a");
    await syncOn(a);
    expect(onServer("SELECT mnemonic, from_the_future AS f FROM user_kanji_notes")).toEqual([
      { mnemonic: "edited on a", f: "kept" },
    ]);
  });

  it("knows every column of the synced tables", async () => {
    const [a] = devices;
    await syncOn(a);
    for (const { name } of [...MUTABLE_TABLES, ...CLOUD_APPEND_TABLES]) {
      const local = await a.db.getAllAsync<Row>(`PRAGMA table_info(${name})`);
      const cache = (await a.db.getFirstAsync<{ value: string }>(
        "SELECT value FROM sync_meta WHERE key = 'columns_cache'",
      ))!.value;
      expect(JSON.parse(cache)[name]).toEqual(local.map((column) => column.name));
    }
  });

  describe("when a column never reached it", () => {
    /** Both devices hold list `l` at one version; only `a` knows its pace is 33. */
    async function withoutPace(...others: string[]) {
      const [a, b] = devices;
      await createList(a, "l");
      await a.db.runAsync("UPDATE lists SET new_per_session = 33");
      await syncOn(a);
      for (const column of others) {
        await a.db.runAsync(`UPDATE lists SET ${column} = 1`);
        server.exec(`ALTER TABLE lists DROP COLUMN ${column}`);
      }
      server.exec("ALTER TABLE lists DROP COLUMN new_per_session");
      await createList(b, "l");
      await b.db.runAsync("UPDATE lists SET updated_at = ?", [
        onServer("SELECT updated_at FROM lists")[0].updated_at,
      ]);
      for (const device of [a, b]) {
        await recordSetUp(device, LATEST, serverColumns);
        await setMeta(device, "last_pulled_at", now());
        await setMeta(device, "last_pushed_at", now());
      }
      pass(1000);
      return { a, b };
    }
    const pace = "SELECT new_per_session AS pace FROM lists WHERE id = 'l'";

    it("adds it and sends the values left out to a new device", async () => {
      const { a, b } = await withoutPace();
      await syncOn(b);
      expect(onServer(pace)).toEqual([{ pace: 10 }]);
      const version = "SELECT value FROM sync_meta WHERE key = 'push_version'";
      const before = onServer(version);
      await syncOn(a);
      expect(onServer(pace)).toEqual([{ pace: 33 }]);
      expect(onServer(version)).not.toEqual(before);
      expect(await a.db.getAllAsync("SELECT updated_at FROM lists")).toEqual(
        onServer("SELECT updated_at FROM lists"),
      );

      const c = await addDevice();
      await syncOn(c);
      expect(await c.db.getAllAsync(pace)).toEqual([{ pace: 33 }]);
    });

    it("takes a value another device gave the server for the same version", async () => {
      const { a, b } = await withoutPace();
      await b.db.runAsync("UPDATE lists SET new_per_session = 20");
      await syncOn(b);
      expect(onServer(pace)).toEqual([{ pace: 20 }]);
      await setMeta(a, "last_pulled_at", "1970-01-01T00:00:00.000Z");
      await syncOn(a);
      expect(onServer(pace)).toEqual([{ pace: 20 }]);
      expect(await a.db.getAllAsync(pace)).toEqual([{ pace: 20 }]);
    });

    it("takes values set before this release, so the next edit does not undo them", async () => {
      const [a, b] = devices;
      await createList(a, "l");
      await a.db.runAsync("UPDATE lists SET new_per_session = 33");
      await syncOn(a);
      await createList(b, "l");
      await b.db.runAsync("UPDATE lists SET updated_at = ?", [
        onServer("SELECT updated_at FROM lists")[0].updated_at,
      ]);
      await recordSetUp(b, LATEST - 1, (table) =>
        serverColumns(table).filter((column) => column !== "new_per_session"),
      );
      await setMeta(b, "last_seen_push_version", "1");
      await syncOn(b);
      expect(await b.db.getAllAsync(pace)).toEqual([{ pace: 33 }]);
      await b.db.runAsync("UPDATE lists SET name = 'renamed', updated_at = ?", [now()]);
      await syncOn(b);
      expect(onServer("SELECT name, new_per_session FROM lists")).toEqual([
        { name: "renamed", new_per_session: 33 },
      ]);
    });

    it("brings them to another device that repairs itself afterwards", async () => {
      const { a, b } = await withoutPace();
      await syncOn(a);
      await syncOn(b);
      expect(await b.db.getAllAsync(pace)).toEqual([{ pace: 33 }]);
      await b.db.runAsync("UPDATE lists SET name = 'renamed', updated_at = ?", [now()]);
      expect(await settle()).toEqual(["ok", "ok"]);
      expect(await a.db.getAllAsync(pace)).toEqual([{ pace: 33 }]);
    });

    it("combines what two devices kept when they lacked different columns", async () => {
      const { a, b } = await withoutPace("mnemonic_cloze");
      await a.db.runAsync("UPDATE lists SET mnemonic_cloze = 0");
      await b.db.runAsync("UPDATE lists SET mnemonic_cloze = 1");
      await recordSetUp(b, LATEST, (table) => [...serverColumns(table), "new_per_session"]);
      await syncOn(a);
      await syncOn(b);
      const both = "SELECT new_per_session AS pace, mnemonic_cloze AS cloze FROM lists";
      expect(onServer(both)).toEqual([{ pace: 33, cloze: 1 }]);
      expect(await b.db.getAllAsync(both)).toEqual([{ pace: 33, cloze: 1 }]);
    });

    it("takes more rows than fit in one answer", async () => {
      const [a] = devices;
      await syncOn(a);
      for (const db of [a.db, server]) {
        const sql = `INSERT INTO lists (id, name, new_per_session, created_at, updated_at)
          WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 2100)
          SELECT 'l' || i, 'l', ${db === server ? 20 : 10}, '2026', '2026-01-01T00:00:00.000Z' FROM n`;
        if ("runAsync" in db) await db.runAsync(sql);
        else db.exec(sql);
      }
      await recordSetUp(a, LATEST, (table) =>
        serverColumns(table).filter((column) => column !== "new_per_session"),
      );
      await syncOn(a);
      expect(await count(a, "lists WHERE new_per_session = 20")).toBe(2100);
    });

    it("fills in only what the server lacks, and moves the row on only for that", async () => {
      const { a, b } = await withoutPace("mnemonic_cloze");
      await b.db.runAsync("UPDATE lists SET new_per_session = 20");
      await syncOn(b);
      const row = "SELECT new_per_session AS pace, mnemonic_cloze AS cloze, updated_at FROM lists";
      for (let i = 0; i < 2; i++) {
        const before = onServer(row)[0];
        await recordSetUp(a, LATEST, (table) =>
          serverColumns(table).filter((c) => c !== "new_per_session" && c !== "mnemonic_cloze"),
        );
        await syncOn(a);
        const [after] = onServer(row);
        expect(after).toMatchObject({ pace: 20, cloze: 1 });
        expect(after.updated_at === before.updated_at).toBe(i === 1);
        expect(await a.db.getAllAsync(row)).toEqual([after]);
      }
    });

    it("takes the whole row if an edit followed within milliseconds", async () => {
      const { a, b } = await withoutPace();
      await syncOn(b);
      server.exec(`UPDATE lists SET name = 'renamed', new_per_session = 20,
        updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0.005 seconds')`);
      await syncOn(a);
      expect(await a.db.getAllAsync("SELECT name, new_per_session AS pace FROM lists")).toEqual([
        { name: "renamed", pace: 20 },
      ]);
    });

    it("keeps an edit made here that is not sent yet", async () => {
      const { a, b } = await withoutPace();
      await b.db.runAsync("UPDATE lists SET new_per_session = 20");
      await syncOn(b);
      await a.db.runAsync("UPDATE lists SET new_per_session = 44, updated_at = ?", [now()]);
      await syncOn(a);
      expect(await a.db.getAllAsync(pace)).toEqual([{ pace: 44 }]);
      expect(onServer(pace)).toEqual([{ pace: 44 }]);
    });

    it.each([false, true])(
      "sends two columns although the first reply is lost (table skipped too: %s)",
      async (skipped) => {
        const { a } = await withoutPace("mnemonic_cloze");
        if (skipped)
          await recordSetUp(a, LATEST, (table) =>
            table === "user_kanji_notes" ? [] : serverColumns(table),
          );
        const turso = connect(server);
        const { batch } = turso;
        let lost = 0;
        turso.batch = async (statements, mode) => {
          const result = await batch(statements, mode);
          if (!JSON.stringify(statements).includes("UPDATE lists")) return result;
          lost++;
          throw new Error("Network request failed");
        };
        expect((await a.sync(a.db, turso)).ok).toBe(false);
        expect(lost).toBe(1);
        await syncOn(a);
        const both = "SELECT new_per_session AS pace, mnemonic_cloze AS cloze FROM lists";
        expect(onServer(both)).toEqual([{ pace: 33, cloze: 1 }]);
        expect(await a.db.getAllAsync(both)).toEqual([{ pace: 33, cloze: 1 }]);
      },
    );

    it("does not send them over a newer edit", async () => {
      const { a, b } = await withoutPace();
      await b.db.runAsync("UPDATE lists SET name = 'renamed', updated_at = ?", [now()]);
      await syncOn(b);
      await syncOn(a);
      expect(onServer("SELECT name FROM lists")).toEqual([{ name: "renamed" }]);
    });

    it("moves no row when the column is simply new in this release", async () => {
      const { a } = await withoutPace();
      const before = await a.db.getAllAsync("SELECT updated_at FROM lists");
      const added = USER_DB_MIGRATIONS.findIndex((sql) => /ADD COLUMN new_per_session/.test(sql));
      await recordSetUp(a, added - 1, serverColumns);
      await syncOn(a);
      expect(serverColumns("lists")).toContain("new_per_session");
      expect(await a.db.getAllAsync("SELECT updated_at FROM lists")).toEqual(before);
    });
  });
});

describe("a library too large for one answer", () => {
  const CARDS = 2500;
  /** As libsql-server does, refuse to send too much at once. */
  function limited() {
    const turso = connect(server);
    const { execute } = turso;
    turso.execute = (async (statement: string) => {
      const result = await execute(statement);
      if (result.rows.length * result.columns.length > 30_000)
        throw new Error("RESPONSE_TOO_LARGE: Response is too large");
      return result;
    }) as typeof execute;
    return turso;
  }

  beforeEach(async () => {
    await syncOn(devices[0]);
    server.exec(`INSERT INTO lists (id, name, created_at, updated_at) VALUES ('l', 'l', '2026', '2026');
      INSERT INTO srs_cards (id, entry_id, list_id, due, stability, difficulty, elapsed_days,
        scheduled_days, reps, lapses, state,
        created_at, updated_at)
      WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${CARDS})
      SELECT 'c' || i, i, 'l', '2026', 1, 1, 0, 0, i, 0, 2, '2026', '2026-01-01T00:00:00.000Z' FROM n`);
  });

  it("reaches a new device", async () => {
    const c = await addDevice();
    expect((await c.sync(c.db, limited())).error).toBeUndefined();
    expect(await count(c, "srs_cards WHERE reps = entry_id")).toBe(CARDS);
  });

  it("is taken in smaller pages where rows are wide", async () => {
    server.exec("DELETE FROM srs_cards");
    // Notes are the user's own text, and have no limit.
    server.exec(`INSERT INTO user_kanji_notes (literal, mnemonic, updated_at)
      WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 900)
      SELECT 'n' || i, 'long', '2026-01-01' FROM n`);
    const c = await addDevice();
    const turso = connect(server);
    const { execute } = turso;
    const asked: number[] = [];
    turso.execute = (async (statement: { sql: string; args: string[] }) => {
      if (/mnemonic.* FROM user_kanji_notes/.test(statement.sql)) {
        asked.push(statement.args.length);
        if (statement.args.length > 300) throw new Error("RESPONSE_TOO_LARGE");
      }
      return execute(statement);
    }) as typeof execute;
    expect((await c.sync(c.db, turso)).error).toBeUndefined();
    expect(asked).toEqual([900, 450, 225, 225, 450, 225, 225]);
    expect(await count(c, "user_kanji_notes")).toBe(900);
  });

  it("does not list a whole import again for one card of it", async () => {
    const [a, b] = [await addDevice(), await addDevice()];
    for (const device of [a, b]) await syncOn(device);
    await a.db.runAsync("UPDATE srs_cards SET reps = -1, updated_at = ? WHERE id = 'c7'", [now()]);
    await syncOn(a);
    const turso = connect(server);
    const { batch } = turso;
    let listed = 0;
    turso.batch = (async (...args: Parameters<typeof batch>) => {
      const results = await batch(...args);
      for (const { rows } of results) if (rows[0] && "pk" in rows[0]) listed += rows.length;
      return results;
    }) as typeof batch;
    expect((await b.sync(b.db, turso)).pulled).toBe(1);
    expect(await count(b, "srs_cards WHERE reps = -1")).toBe(1);
    expect(listed).toBeLessThan(CARDS / 20);
  });

  it("reaches it on the next sync when the first was cut off half way", async () => {
    const c = await addDevice();
    const turso = limited();
    const { execute } = turso;
    let pages = 0;
    turso.execute = (async (statement: { sql: string }) => {
      if (/^SELECT id, .* FROM srs_cards/.test(statement.sql) && ++pages === 2)
        throw new Error("Network request failed");
      return execute(statement);
    }) as typeof execute;
    expect((await c.sync(c.db, turso)).ok).toBe(false);
    expect(await count(c, "srs_cards")).toBe(1000);
    expect((await c.sync(c.db, turso)).ok).toBe(true);
    expect(await count(c, "srs_cards")).toBe(CARDS);
    expect((await c.sync(c.db, turso)).pushed).toBe(0);
  });
});

describe("a row that cannot simply be written", () => {
  const confuse = ({ db }: Device) =>
    recordConfusion(
      getUserDrizzle(db),
      { entryId: 0, kanjiLiteral: "氷" },
      { entryId: 0, kanjiLiteral: "水" },
      "visual_kanji",
      3,
    );
  const PAIRS = "SELECT id, confusion_count AS n FROM confusion_pairs";

  const REFUSED = "sync_meta WHERE key = 'refused_rows' AND value <> '[]'";
  /** Servers set up before March 2026 have it. */
  const OLD_INDEX =
    "CREATE UNIQUE INDEX old ON confusion_pairs(entry_id_a, kanji_literal_a, entry_id_b, kanji_literal_b, confusion_type)";

  /** The pair must end as one row with one id, the same everywhere. */
  async function expectOnePair(n: number) {
    const held = onServer(PAIRS);
    expect(held).toEqual([{ id: expect.any(String), n }]);
    for (const device of devices) {
      expect(await device.db.getAllAsync(PAIRS)).toEqual(held);
      expect(await count(device, "sync_meta WHERE key = 'losing_pairs'")).toBe(0);
    }
  }

  it("merges the same kanji pair recorded on both devices", async () => {
    const [a, b] = devices;
    await confuse(a);
    pass(1000);
    await confuse(b);
    await confuse(b);
    await syncOn(a);
    await saveNote(b, "水", "after the pair");
    expect((await syncOn(b)).ok).toBe(true);
    expect(await settle()).toEqual(["ok", "ok"]);
    await expectOnePair(2);
    expect(await noteOn(a, "水")).toBe("after the pair");
  });

  /** Each device holds the pair under its own id, and the server under both. */
  async function pairUnderBothIds(ids: string[]) {
    await syncOn(devices[0]);
    for (const [i, device] of devices.entries()) {
      await confuse(device);
      await device.db.runAsync("UPDATE confusion_pairs SET id = ?", [ids[i]]);
      const [row] = await device.db.getAllAsync<Row>("SELECT * FROM confusion_pairs");
      const cols = Object.keys(row);
      server
        .prepare(`INSERT INTO confusion_pairs (${cols}) VALUES (${cols.map(() => "?")})`)
        .run(...Object.values(row));
      pass(1000);
    }
    for (const device of devices) {
      await setMeta(device, "last_pushed_at", now());
      await setMeta(device, COMPARED_VERSION_KEY, "-1");
    }
    pass(1000);
  }

  it.each([
    { ids: ["id-1", "id-2"], first: 0 },
    { ids: ["id-1", "id-2"], first: 1 },
    { ids: ["id-2", "id-1"], first: 0 },
    { ids: ["id-2", "id-1"], first: 1 },
  ])("settles a pair in overlapping syncs, $ids, device $first pushing first", async (c) => {
    await pairUnderBothIds(c.ids);
    // Both have pulled before either pushes, and then they push one after the other.
    const release: (() => void)[] = [];
    const pulled = devices.map(
      (_, i) => () => new Promise<void>((resolve) => (release[i] = resolve)),
    );
    const syncs = devices.map(({ db, sync }, i) =>
      sync(db, connect(server), { onPullApplied: pulled[i] }),
    );
    await vi.waitFor(() => expect(release.filter(Boolean)).toHaveLength(2));
    for (const i of [c.first, 1 - c.first]) {
      release[i]();
      expect((await syncs[i]).ok).toBe(true);
      pass(1000);
    }
    expect(onServer("SELECT id FROM confusion_pairs")).toEqual([{ id: "id-1" }]);
    expect(await settle()).toEqual(["ok", "ok"]);
    await expectOnePair(1);
  });

  it("settles a pair whose push arrived although its reply was lost", async () => {
    const [a, b] = devices;
    for (const [i, device] of devices.entries()) {
      await confuse(device);
      await device.db.runAsync("UPDATE confusion_pairs SET id = ?", [`id-${i + 1}`]);
    }
    const turso = connect(server);
    const { migrate } = turso;
    turso.migrate = async (statements) => {
      await migrate(statements);
      throw new Error("Network request failed");
    };
    pass(1000);
    expect((await b.sync(b.db, turso)).ok).toBe(false);
    pass(1000);
    // a has not heard of b's row, so it sends the pair too.
    const [{ value }] = onServer("SELECT value FROM sync_meta WHERE key = 'push_version'");
    for (const key of [COMPARED_VERSION_KEY, LISTS_VERSION_KEY])
      await setMeta(a, key, String(value));
    await setMeta(a, "last_seen_push_version", String(value));
    server.exec("INSERT INTO sync_meta VALUES ('pushes_of:a', 0)");
    await setMeta(a, "mark_in_cloud", "pushes_of:a 0");
    await a.db.runAsync("UPDATE confusion_pairs SET updated_at = ?", [now()]);
    await syncOn(a);
    expect(onServer("SELECT id FROM confusion_pairs")).toHaveLength(2);
    expect(await settle()).toEqual(["ok", "ok"]);
    await expectOnePair(1);
  });

  it.each([
    [1, 2, 3],
    [1, 3, 2],
    [2, 1, 3],
    [2, 3, 1],
    [3, 1, 2],
    [3, 2, 1],
  ])("settles three ids on the server, arriving as %i, %i, %i", async (...order) => {
    await pairUnderBothIds(["id-1", "id-2"]);
    const [row] = onServer("SELECT * FROM confusion_pairs");
    server.exec("DELETE FROM confusion_pairs");
    for (const n of order) {
      const copy: Row = { ...row, id: `id-${n}`, confusion_count: n };
      const cols = Object.keys(copy);
      server
        .prepare(`INSERT INTO confusion_pairs (${cols}) VALUES (${cols.map(() => "?")})`)
        .run(...Object.values(copy));
    }
    for (const unsent of [undefined, "id-0"]) {
      const c = await addDevice();
      if (unsent) {
        await confuse(c);
        await c.db.runAsync("UPDATE confusion_pairs SET id = ?", [unsent]);
      }
      expect((await syncOn(c)).ok).toBe(true);
      expect(onServer(PAIRS)).toEqual([{ id: "id-1", n: 3 }]);
      expect(await c.db.getAllAsync(PAIRS)).toEqual([{ id: "id-1", n: 3 }]);
      expect(await count(c, REFUSED)).toBe(0);
    }
  });

  it("settles a pair that an old server's own index refuses", async () => {
    const [a, b] = devices;
    await syncOn(a);
    server.exec(OLD_INDEX);
    await confuse(a);
    await syncOn(a);
    pass(1000);
    await syncOn(b);
    // b's pull has gone past a's row without taking it.
    await b.db.runAsync("DELETE FROM confusion_pairs");
    await confuse(b);
    await confuse(b);
    await saveNote(b, "水", "sent with it");
    // Refused; then, with nothing new on the server, settled and sent.
    for (const n of [1, 2]) {
      expect((await syncOn(b)).ok).toBe(true);
      expect(onServer(PAIRS)).toEqual([{ id: expect.any(String), n }]);
      pass(1000);
    }
    expect(await settle()).toEqual(["ok", "ok"]);
    await expectOnePair(2);
    expect(await settle()).toEqual(["ok", "ok"]);
    expect(await count(b, REFUSED)).toBe(0);
  });

  it("settles any number of pairs that an old server's own index refuses", async () => {
    const [a, b] = devices;
    await syncOn(a);
    await syncOn(b);
    server.exec(OLD_INDEX);
    const confuseMany = async ({ db }: Device) => {
      for (let i = 1; i <= 25; i++)
        await recordConfusion(
          getUserDrizzle(db),
          { entryId: i, kanjiLiteral: "氷" },
          { entryId: i, kanjiLiteral: "水" },
          "visual_kanji",
          3,
        );
    };
    await confuseMany(a);
    await syncOn(a);
    await setMeta(b, "last_pulled_at", now());
    await confuseMany(b);
    // Nothing here is news to the server, so settling leaves nothing to send.
    await b.db.runAsync(
      "UPDATE confusion_pairs SET last_confused_at = '2027', created_at = '2028'",
    );
    await saveNote(b, "水", "sent with them");
    for (let i = 0; i < 2; i++) expect((await syncOn(b)).error).toBeUndefined();
    expect(onServer("SELECT mnemonic FROM user_kanji_notes")).toHaveLength(1);
    expect(await b.db.getAllAsync("SELECT id FROM confusion_pairs ORDER BY id")).toEqual(
      onServer("SELECT id FROM confusion_pairs ORDER BY id"),
    );
    expect(await count(b, REFUSED)).toBe(0);
  });

  it.each([
    { held: "id-1", column: "confusion_count", theirs: 5, merged: 5 },
    { held: "id-1", column: "last_confused_at", theirs: "2025-02-01", merged: "2025-02-01" },
    { held: "id-1", column: "created_at", theirs: "2024-01-01", merged: "2024-01-01" },
    { held: "id-2", column: "confusion_count", theirs: 1, merged: 2 },
  ])("sends what settling changes though $held is newer here, $column $theirs", async (c) => {
    const other = c.held === "id-1" ? "id-2" : "id-1";
    await pairUnderBothIds([c.held, other]);
    const [a] = devices;
    const same = `UPDATE confusion_pairs SET confusion_count = 2,
      last_confused_at = '2025-01-01', created_at = '2025-01-01'`;
    server.exec(same);
    const newer = `${same}, updated_at = '${now()}' WHERE id = '${c.held}'`;
    server.exec(newer);
    await a.db.runAsync(newer);
    server.prepare(`UPDATE confusion_pairs SET ${c.column} = ? WHERE id = ?`).run(c.theirs, other);
    // By its own date the pair was sent long ago.
    pass(10 * 60_000);
    await setMeta(a, "last_pushed_at", now());
    await syncOn(a);
    const fresh = await addDevice();
    await syncOn(fresh);
    const pairs = `SELECT id, ${c.column} AS value FROM confusion_pairs`;
    const expected = [{ id: "id-1", value: c.merged }];
    expect(onServer(pairs)).toEqual(expected);
    for (const { db } of [a, fresh]) expect(await db.getAllAsync(pairs)).toEqual(expected);
  });

  it("dates a pair that has no date when it settles it", async () => {
    await pairUnderBothIds(["id-1", "id-2"]);
    const [a] = devices;
    const same = "UPDATE confusion_pairs SET last_confused_at = '2025-01-01', created_at = ''";
    server.exec(same);
    await a.db.runAsync(`${same}, updated_at = NULL`);
    await syncOn(a);
    const dated = "SELECT id FROM confusion_pairs WHERE updated_at > '2026'";
    expect(await a.db.getAllAsync(dated)).toEqual([{ id: "id-1" }]);
    expect(onServer(dated)).toEqual([{ id: "id-1" }]);
  });

  it("keeps the merged pair when the server's own copy of it arrives after", async () => {
    await pairUnderBothIds(["id-2", "id-1"]);
    const [, b] = devices;
    server.exec("UPDATE confusion_pairs SET confusion_count = 5 WHERE id = 'id-2'");
    server
      .prepare("UPDATE confusion_pairs SET confusion_count = 3, updated_at = ? WHERE id = 'id-1'")
      .run(now());
    await syncOn(b);
    expect(onServer(PAIRS)).toEqual([{ id: "id-1", n: 5 }]);
  });

  it.each([
    ["id-1", "id-2"],
    ["id-2", "id-1"],
  ])("settles two ids that arrive on different pages, %s first", async (...ids) => {
    await pairUnderBothIds(["id-1", "id-2"]);
    const pairs = onServer("SELECT * FROM confusion_pairs ORDER BY id");
    server.exec("DELETE FROM confusion_pairs");
    const cols = Object.keys(pairs[0]);
    const insert = server.prepare(
      `INSERT INTO confusion_pairs (${cols}) VALUES (${cols.map(() => "?")})`,
    );
    insert.run(...Object.values(pairs.find((pair) => pair.id === ids[0])!));
    for (let i = 0; i < 1000; i++)
      insert.run(...Object.values({ ...pairs[0], id: `x${i}`, entry_id_a: i + 1 }));
    insert.run(...Object.values(pairs.find((pair) => pair.id === ids[1])!));
    const c = await addDevice();
    for (let i = 0; i < 2; i++) expect((await syncOn(c)).error).toBeUndefined();
    const held = "SELECT id FROM confusion_pairs WHERE entry_id_a = 0";
    expect(onServer(held)).toEqual([{ id: "id-1" }]);
    expect(await c.db.getAllAsync(held)).toEqual([{ id: "id-1" }]);
  });

  it("still deletes the losing id if the push that would have failed", async () => {
    await pairUnderBothIds(["id-1", "id-2"]);
    const [a] = devices;
    let sent = 0;
    const turso = connect(server);
    turso.migrate = async () => {
      sent++;
      throw new Error("Network request failed");
    };
    // An id that lost in an earlier sync, whose push failed as well.
    server.exec(`INSERT INTO confusion_pairs (id, entry_id_a, entry_id_b, confusion_type,
      confusion_count, last_confused_at, created_at, updated_at)
      VALUES ('id-3', 1, 2, 'meaning', 1, '', '', '')`);
    await setMeta(a, "losing_pairs", '["id-3"]');
    expect((await a.sync(a.db, turso)).ok).toBe(false);
    expect(sent).toBe(1);
    pass(1000);
    await syncOn(a);
    expect(onServer("SELECT id FROM confusion_pairs")).toEqual([{ id: "id-1" }]);
  });

  it("settles a pair the server holds under both ids on a new device", async () => {
    await pairUnderBothIds(["id-2", "id-1"]);
    devices.unshift(await addDevice());
    devices.pop();
    expect(await settle()).toEqual(["ok", "ok", "ok"]);
    await expectOnePair(1);
  });

  it("gives way to the server's id if its own was never sent", async () => {
    const [a, b] = devices;
    for (const [i, id] of [
      [0, "id-2"],
      [1, "id-1"],
    ] as const) {
      await confuse(devices[i]);
      await devices[i].db.runAsync("UPDATE confusion_pairs SET id = ?", [id]);
    }
    await syncOn(a);
    await syncOn(b);
    // An app before JTN-50 on `a` could not take another id for its pair.
    expect(onServer("SELECT id FROM confusion_pairs")).toEqual([{ id: "id-2" }]);
    expect(await settle()).toEqual(["ok", "ok"]);
    await expectOnePair(1);
  });

  it("keeps the newer side's deletion of a merged pair", async () => {
    const [a, b] = devices;
    await confuse(a);
    pass(1000);
    await confuse(b);
    pass(1000);
    await softDelete(b.db, "confusion_pairs", "1 = 1", []);
    await settle();
    expect(await count(a, "confusion_pairs WHERE deleted_at IS NULL")).toBe(0);
  });

  it("carries a card in a built-in list to a device without that list", async () => {
    const [a, b] = devices;
    const list = "default-jlpt-n5-words";
    await createList(a, list, 1);
    await addEntryToList(getUserDrizzle(a.db), 1, list);
    await saveNote(a, "水", "after the card");
    await syncOn(a);
    const checksParents = () => b.db.getAllAsync("PRAGMA foreign_keys");
    expect((await syncOn(b)).ok).toBe(true);
    expect(await checksParents()).toEqual([{ foreign_keys: 1 }]);
    expect(await count(b, `srs_cards WHERE list_id = '${list}'`)).toBe(1);
    expect(await noteOn(b, "水")).toBe("after the card");

    // The card can be studied and synced as any other.
    await b.db.runAsync("UPDATE srs_cards SET reps = 1, updated_at = ?", [now()]);
    await createList(b, list, 1);
    expect(await settle()).toEqual(["ok", "ok"]);
    expect(onServer("SELECT list_id, reps FROM srs_cards")).toEqual([{ list_id: list, reps: 1 }]);
    expect(await count(b, `srs_cards WHERE list_id = '${list}'`)).toBe(1);
  });

  const version = () => onServer("SELECT value FROM sync_meta WHERE key = 'push_version'");

  it("sends the rest when the server refuses one, at no lasting cost", async () => {
    const [a] = devices;
    await syncOn(a);
    server.exec("CREATE UNIQUE INDEX one_name ON lists(name)");
    server.exec("INSERT INTO lists (id, name, created_at, updated_at) VALUES ('x', 'bad', '', '')");
    await createList(a, "bad");
    await createList(a, "good");
    await saveNote(a, "水", "after the list");
    expect((await syncOn(a)).ok).toBe(true);
    expect(onServer("SELECT id FROM lists ORDER BY id")).toEqual([{ id: "good" }, { id: "x" }]);
    expect(onServer("SELECT mnemonic FROM user_kanji_notes")).toEqual([
      { mnemonic: "after the list" },
    ]);

    // Nothing new: nothing is sent, and other devices are not told to pull.
    const before = version();
    const turso = connect(server);
    const migrate = vi.spyOn(turso, "migrate");
    await a.sync(a.db, turso);
    expect(migrate).not.toHaveBeenCalled();
    expect(version()).toEqual(before);

    server.exec("DROP INDEX one_name");
    pass(1000);
    await saveNote(devices[1], "氷", "a reason to compare");
    await syncOn(devices[1]);
    await syncOn(a);
    expect(onServer("SELECT id FROM lists WHERE id = 'bad'")).toHaveLength(1);
    expect(await count(a, REFUSED)).toBe(0);
  });

  it.each([
    ["web", createTestDb],
    ["native", createNativeTestDb],
  ])("takes the rest when this device refuses one on %s", async (_, open) => {
    devices.pop()!.db.close();
    const [a, b] = [devices[0], await addDevice(open)];
    await b.db.runAsync("CREATE UNIQUE INDEX one_name ON lists(name)");
    await createList(b, "same");
    await b.db.runAsync("UPDATE lists SET id = 'mine', updated_at = ''");
    await createList(a, "same");
    await saveNote(a, "水", "after the list");
    await syncOn(a);
    expect((await syncOn(b)).ok).toBe(true);
    expect(await noteOn(b, "水")).toBe("after the list");
    expect(await count(b, "lists WHERE id = 'same'")).toBe(0);

    await b.db.runAsync("DROP INDEX one_name");
    await saveNote(a, "火", "later");
    await syncOn(a);
    expect((await syncOn(b)).pulled).toBe(2);
    expect(await count(b, "lists WHERE id = 'same'")).toBe(1);
  });

  it("fails visibly when it is not a matter of a few rows", async () => {
    const [a] = devices;
    await syncOn(a);
    server.exec("CREATE UNIQUE INDEX one_kind ON lists(is_default)");
    for (let i = 0; i < 25; i++) await createList(a, `l${i}`);
    expect((await syncOn(a)).error).toMatch(/could not write \d+ rows/);
  });

  it("goes on when rows refused one at a time have become many", async () => {
    const [a] = devices;
    await syncOn(a);
    server.exec(
      "CREATE TRIGGER no_lists BEFORE INSERT ON lists BEGIN SELECT RAISE(ABORT, 'constraint'); END",
    );
    for (let i = 0; i < 23; i++) {
      await createList(a, `l${i}`);
      expect((await syncOn(a)).ok).toBe(true);
      pass(1000);
    }
    await saveNote(a, "水", "still sent");
    expect((await syncOn(a)).ok).toBe(true);
    expect(onServer("SELECT mnemonic FROM user_kanji_notes")).toEqual([{ mnemonic: "still sent" }]);
  });

  it("does not send its own older copy of a row it could not take", async () => {
    const [a, b] = devices;
    await createList(a, "l");
    await syncOn(a);
    await syncOn(b);
    await b.db.runAsync("CREATE UNIQUE INDEX one_name ON lists(name)");
    await createList(b, "taken");
    await a.db.runAsync("UPDATE lists SET name = 'taken', updated_at = ?", [now()]);
    await syncOn(a);
    await setMeta(b, "last_pushed_at", "1970-01-01T00:00:00.000Z");
    await syncOn(b);
    expect(onServer("SELECT name FROM lists WHERE id = 'l'")).toEqual([{ name: "taken" }]);
  });

  it("does not undo a transaction the app has open", async () => {
    const [a, b] = devices;
    await saveNote(a, "水", "from a");
    await syncOn(a);
    await b.db.runAsync("BEGIN");
    await saveNote(b, "火", "in the transaction");
    expect((await syncOn(b)).ok).toBe(false);
    await b.db.runAsync("COMMIT");
    expect(await noteOn(b, "火")).toBe("in the transaction");
    expect(await settle()).toEqual(["ok", "ok"]);
  });
});

describe("a row that one side refuses", () => {
  const version = () => onServer("SELECT value FROM sync_meta WHERE key = 'push_version'");
  const refused = async ({ db }: Device) =>
    JSON.parse(
      (
        await db.getFirstAsync<{ value: string }>(
          "SELECT value FROM sync_meta WHERE key = 'refused_rows'",
        )
      )?.value ?? "[]",
    ) as string[];

  /** Let every device sync in the background for an hour, and see that nobody wakes another. */
  async function expectQuiet() {
    const before = version();
    for (let i = 0; i < 6; i++)
      for (const { db, sync } of devices) {
        pass(10 * 60_000);
        expect(await sync(db, connect(server), { background: true })).toMatchObject({
          ok: true,
          pushed: 0,
        });
      }
    expect(version()).toEqual(before);
  }

  /** Two lists `x` and `y` everywhere, then on `a` an edit that gives `x` the name of `y`. */
  async function clashingEdit() {
    const [a, b] = devices;
    for (const id of ["x", "y"]) await createList(a, id);
    await syncOn(a);
    await syncOn(b);
    await a.db.runAsync("UPDATE lists SET name = 'y', updated_at = ? WHERE id = 'x'", [now()]);
    await saveNote(a, "水", "after it");
  }

  it("sends the rest of the rows when an update is refused", async () => {
    const [a, b] = devices;
    await clashingEdit();
    server.exec("CREATE UNIQUE INDEX one_name ON lists(name)");
    expect((await syncOn(a)).ok).toBe(true);
    expect(onServer("SELECT mnemonic FROM user_kanji_notes")).toEqual([{ mnemonic: "after it" }]);
    expect(await refused(a)).toEqual([expect.stringMatching(/^push lists x /)]);
    await syncOn(b);
    await expectQuiet();

    server.exec("DROP INDEX one_name");
    await saveNote(b, "火", "a reason to compare");
    await syncOn(b);
    await syncOn(a);
    expect(onServer("SELECT name FROM lists WHERE id = 'x'")).toEqual([{ name: "y" }]);
    expect(await refused(a)).toEqual([]);
  });

  it.each([
    ["web", createTestDb],
    ["native", createNativeTestDb],
  ])("takes the rest when an update is refused here on %s", async (_, open) => {
    devices.pop()!.db.close();
    const [a, b] = [devices[0], await addDevice(open)];
    await clashingEdit();
    await syncOn(a);
    await b.db.runAsync("CREATE UNIQUE INDEX one_name ON lists(name)");
    expect((await syncOn(b)).ok).toBe(true);
    expect(await noteOn(b, "水")).toBe("after it");
    expect(await b.db.getAllAsync("SELECT name FROM lists WHERE id = 'x'")).toEqual([
      { name: "x" },
    ]);
    expect(await refused(b)).toEqual([expect.stringMatching(/^pull lists x /)]);
    // Its own older copy does not go back over the server's.
    expect(onServer("SELECT name FROM lists WHERE id = 'x'")).toEqual([{ name: "y" }]);
    await expectQuiet();

    await b.db.runAsync("DROP INDEX one_name");
    await saveNote(a, "火", "a reason to compare");
    await syncOn(a);
    await syncOn(b);
    expect(await b.db.getAllAsync("SELECT name FROM lists WHERE id = 'x'")).toEqual([
      { name: "y" },
    ]);
    expect(await refused(b)).toEqual([]);
  });

  it("does not have two devices wake each other over rows the server refuses", async () => {
    const [a, b] = devices;
    await syncOn(a);
    server.exec("CREATE UNIQUE INDEX one_name ON lists(name)");
    server.exec("INSERT INTO lists (id, name, created_at, updated_at) VALUES ('x', 'n', '', '')");
    for (const device of [a, b]) {
      await createList(device, `of-${devices.indexOf(device)}`);
      await device.db.runAsync("UPDATE lists SET name = 'n'");
      expect((await syncOn(device)).ok).toBe(true);
      expect(await refused(device)).toHaveLength(1);
    }
    await expectQuiet();
  });

  it("sends a review of a card in a list not made yet, though the word has two cards", async () => {
    const [a, b] = devices;
    for (const id of ["c1", "c2"]) {
      await a.db.runAsync("PRAGMA foreign_keys = OFF");
      await a.db.runAsync(
        `INSERT INTO srs_cards (id, entry_id, list_id, due, stability, difficulty, elapsed_days,
           scheduled_days, reps, lapses, state, created_at, updated_at)
         VALUES (?, 1, 'default-rtk', '', 0, 0, 0, 0, 0, 0, 0, ?, ?)`,
        [id, now(), now()],
      );
    }
    await syncOn(a);
    await syncOn(b);
    await b.db.runAsync("UPDATE srs_cards SET reps = 6, updated_at = ? WHERE id = 'c1'", [now()]);
    await syncOn(b);
    expect(onServer("SELECT reps FROM srs_cards WHERE id = 'c1'")).toEqual([{ reps: 6 }]);
  });

  it("checks parent rows while it writes, unless a list is missing", async () => {
    const [a, b] = devices;
    await saveNote(a, "水", "from a");
    await syncOn(a);
    const statements: string[] = [];
    const { close } = b.db;
    const watched = withStatements(b.db, (db) => ({
      runAsync: (sql, params) => (statements.push(sql), db.runAsync(sql, params)),
    }));
    b.db = { ...watched, close };
    await syncOn(b);
    expect(statements).toContain("COMMIT");
    expect(statements).not.toContain("PRAGMA foreign_keys = OFF");
  });

  it("sends and takes a card whose list is missing on the other side", async () => {
    const [a, b] = devices;
    await a.db.runAsync("PRAGMA foreign_keys = OFF");
    await a.db.runAsync(
      `INSERT INTO srs_cards (id, entry_id, list_id, due, stability, difficulty, elapsed_days,
         scheduled_days, reps, lapses, state, created_at, updated_at)
       VALUES ('c', 1, 'nowhere', '', 0, 0, 0, 0, 0, 0, 0, ?, ?)`,
      [now(), now()],
    );
    await syncOn(a);
    await syncOn(b);
    expect(await count(b, "srs_cards WHERE list_id = 'nowhere'")).toBe(1);
    expect(await refused(a)).toEqual([]);
    expect(await refused(b)).toEqual([]);
    await expectQuiet();
  });
});

describe("a server without room", () => {
  const FULL = /^Your space in the cloud is full/;
  const cap = (pages: number) => server.pragma(`max_page_count = ${pages}`);
  const size = () => Number(server.pragma("page_count", { simple: true }));

  it("is not taken for a full device, and gets everything once it has room", async () => {
    const [a] = devices;
    await syncOn(a);
    cap(size());
    for (let i = 0; i < 100; i++) await saveNote(a, `k${i}`, "x".repeat(500));
    const { ok, error } = await syncOn(a);
    expect(ok).toBe(false);
    expect(isStorageFullError(error)).toBe(false);
    expect(error).toMatch(FULL);

    cap(100_000);
    expect((await syncOn(a)).ok).toBe(true);
    expect(onServer("SELECT COUNT(*) AS n FROM user_kanji_notes")).toEqual([{ n: 100 }]);
  });

  it("is not taken for a full device over the text of a book either", async () => {
    const [a] = devices;
    await syncOn(a);
    await a.db.runAsync(
      "INSERT INTO books (id, title, raw_content, created_at, updated_at) VALUES ('b', 'B', ?, ?, ?)",
      ["文".repeat(100_000), now(), now()],
    );
    cap(size() + 5);
    expect((await syncOn(a)).error).toMatch(FULL);
  });

  it("still gives a device with something to send the texts of new books", async () => {
    const [a, b] = devices;
    await syncOn(b);
    await a.db.runAsync(
      "INSERT INTO books (id, title, raw_content, created_at, updated_at) VALUES ('b', 'B', 'text', ?, ?)",
      [now(), now()],
    );
    await syncOn(a);
    cap(size());
    for (let i = 0; i < 100; i++) await saveNote(b, `k${i}`, "x".repeat(500));
    expect((await syncOn(b)).error).toMatch(FULL);
    expect(await b.db.getAllAsync("SELECT raw_content FROM books")).toEqual([
      { raw_content: "text" },
    ]);
  });

  it("is told apart from a full device", async () => {
    const [a, b] = devices;
    for (let i = 0; i < 100; i++) await saveNote(a, `k${i}`, "x".repeat(500));
    await syncOn(a);
    await syncOn(b);
    const [{ page_count: pages }] = await b.db.getAllAsync<{ page_count: number }>(
      "PRAGMA page_count",
    );
    for (let i = 100; i < 300; i++) await saveNote(a, `k${i}`, "x".repeat(500));
    await syncOn(a);
    await b.db.getAllAsync(`PRAGMA max_page_count = ${pages}`);
    const { error } = await syncOn(b);
    expect(isStorageFullError(error)).toBe(true);
  });
});

describe("whose data it is", () => {
  it("sends and takes nothing unless the data is recorded as this account's", async () => {
    const [a] = devices;
    await saveNote(a, "水", "of another account");
    await setDataOwner(a.db, "someone else");
    const turso = connect(server);
    const requests = [vi.spyOn(turso, "execute"), vi.spyOn(turso, "batch")];
    expect((await a.sync(a.db, turso)).error).toMatch(/belongs to another account/);
    for (const request of requests) expect(request).not.toHaveBeenCalled();
    expect(server.prepare("SELECT name FROM sqlite_master").all()).toEqual([]);
    await changeDataOwner(a.db, null, async () => {});
    expect((await a.sync(a.db, turso)).ok).toBe(false);
  });

  it("sends nothing if that changes while it takes what the server has", async () => {
    const [a, b] = devices;
    await saveNote(b, "火", "on the server");
    await syncOn(b);
    await saveNote(a, "水", "not to be sent");
    const result = await syncOn(a, async () => {
      await setDataOwner(a.db, "someone else");
    });
    expect(result.error).toMatch(/belongs to another account/);
    expect(onServer("SELECT literal FROM user_kanji_notes")).toEqual([{ literal: "火" }]);
  });
});

describe("when it compares", () => {
  const compares = async (device: Device, background: boolean) => {
    const turso = connect(server);
    const batch = vi.spyOn(turso, "batch");
    expect((await device.sync(device.db, turso, { background })).ok).toBe(true);
    return batch.mock.calls.length > 0;
  };

  it("never does on the only device, after the first time", async () => {
    const [a] = devices;
    await syncOn(a);
    for (let i = 0; i < 5; i++) {
      await saveNote(a, "水", `${i}`);
      pass(20 * 60_000);
      expect(await compares(a, i % 2 === 0)).toBe(false);
    }
    expect(onServer("SELECT mnemonic FROM user_kanji_notes")).toEqual([{ mnemonic: "4" }]);
  });

  it("waits ten minutes for another device's changes unless asked, and sends its own", async () => {
    const [a, b] = devices;
    await syncOn(a);
    await syncOn(b);
    await saveNote(a, "水", "from a");
    await syncOn(a);
    await saveNote(b, "火", "from b");
    expect(await compares(b, true)).toBe(false);
    expect(onServer("SELECT literal FROM user_kanji_notes ORDER BY literal")).toHaveLength(2);
    expect(await noteOn(b, "水")).toBeUndefined();
    pass(10 * 60_000);
    expect(await compares(b, true)).toBe(true);
    expect(await noteOn(b, "水")).toBe("from a");

    await saveNote(a, "氷", "again");
    await syncOn(a);
    expect(await compares(b, false)).toBe(true);
    expect(await noteOn(b, "氷")).toBe("again");
  });

  it("sends again what the server had a moment ago and has lost", async () => {
    const [a, b] = devices;
    await saveNote(a, "水", "from a");
    await syncOn(a);
    server.exec("DELETE FROM user_kanji_notes");
    await saveNote(b, "火", "from b");
    await syncOn(b);
    // Nobody uploaded that, so only the compare of everything finds it, which is once a week.
    await a.db.runAsync("DELETE FROM sync_meta WHERE key = 'compared_whole_at'");
    await syncOn(a);
    expect(onServer("SELECT literal FROM user_kanji_notes")).toHaveLength(2);
  });

  it("does the first time after an update, and so finds what was missed before", async () => {
    const [a, b] = devices;
    await syncOn(a);
    await syncOn(b);
    await saveNote(a, "水", "missed");
    await syncOn(a);
    // As left by the build before: up to date by its own reckoning.
    const [{ value }] = onServer("SELECT value FROM sync_meta WHERE key = 'push_version'");
    await b.db.runAsync("DELETE FROM sync_meta WHERE key LIKE 'compared%'");
    await setMeta(b, "last_seen_push_version", String(value));
    await setMeta(b, "last_pulled_at", now());
    expect(await compares(b, true)).toBe(true);
    expect(await noteOn(b, "水")).toBe("missed");
  });

  it("does if the clock was set back since the last push", async () => {
    const [a] = devices;
    pass(24 * 3_600_000);
    await syncOn(a);
    pass(-24 * 3_600_000);
    await saveNote(a, "水", "after the clock was put right");
    expect(await compares(a, true)).toBe(true);
    expect(onServer("SELECT literal FROM user_kanji_notes")).toHaveLength(1);
  });

  it("sends a row that was written late, under an earlier date", async () => {
    const [a] = devices;
    await syncOn(a);
    const began = now();
    pass(60_000);
    await syncOn(a);
    await a.db.runAsync(
      "INSERT INTO user_kanji_notes (literal, mnemonic, updated_at) VALUES ('水', 'late', ?)",
      [began],
    );
    await syncOn(a);
    expect(onServer("SELECT mnemonic FROM user_kanji_notes")).toEqual([{ mnemonic: "late" }]);
  });

  it("keeps apart two edits of the same millisecond until the next edit", async () => {
    const [a, b] = devices;
    await saveNote(a, "水", "from a");
    await saveNote(b, "水", "from b");
    expect(await settle()).toEqual(["ok", "ok"]);
    await saveNote(b, "水", "later");
    expect(await settle()).toEqual(["ok", "ok"]);
    expect(await noteOn(a, "水")).toBe("later");
  });

  it.each([0, 10])(
    "keeps what an update filled in here, %i minutes after a push",
    async (minutes) => {
      const [a, b] = devices;
      await createList(a, "l");
      await a.db.runAsync(
        "INSERT INTO list_entries (id, list_id, entry_id, added_at, updated_at) VALUES ('e', 'l', 1, ?, ?)",
        [now(), now()],
      );
      await syncOn(a);
      await syncOn(b);
      // As a migration does it, and with nothing to say that this device ever compared.
      await a.db.runAsync("UPDATE list_entries SET position = 7");
      await a.db.runAsync("DELETE FROM sync_meta WHERE key LIKE 'compared%'");
      const { sync } = await (vi.resetModules(), import("./sync-engine"));
      pass(minutes * 60_000);
      for (let i = 0; i < 2; i++) {
        pass(1000);
        expect((await sync(a.db, connect(server), { userId: "me" })).ok).toBe(true);
        await saveNote(a, "水", `${i}`);
      }
      expect(await a.db.getAllAsync("SELECT position FROM list_entries")).toEqual([
        { position: 7 },
      ]);
    },
  );
});

/** mulberry32 */
function random(seed: number) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** With `isLossy`, some requests are given up and arrive at any later time, or never. */
async function newestEditWins(seed: number, isLossy: boolean): Promise<boolean> {
  const next = random(seed);
  const late: (() => void)[] = [];
  const arrive = () => late.splice(Math.floor(next() * late.length), 1)[0]?.();
  let isLosing = isLossy;
  if (isLossy)
    for (const device of devices)
      device.turso = connect(
        server,
        () => false,
        (request) => {
          if (next() < 0.3) arrive();
          if (!isLosing || next() > 0.15) return false;
          late.push(request);
          return true;
        },
      );
  const pick = <T>(from: readonly T[]): T => from[Math.floor(next() * from.length)];
  const newest = new Map<string, string | null>();
  const literals = ["水", "火", "氷"];

  for (let step = 0; step < 30; step++) {
    pass(1000 + Math.floor(next() * 60_000));
    const device = pick(devices);
    if (next() < 0.35) {
      await syncOn(device);
      continue;
    }
    const { db } = device;
    const lists = await db.getAllAsync<{ id: string }>("SELECT id FROM lists ORDER BY id");
    const entry = 1 + Math.floor(next() * 3);
    // Two devices without news of each other add a word twice, and the app then drops one.
    const word = (from: Device) => (isLossy ? entry + 10 * devices.indexOf(from) : entry);
    const at = now();
    const kinds = ["note", "unnote", "pin", "unpin", "crown", "list", "word", "unword"];
    const kind = pick(isLossy ? [...kinds, "pins"] : kinds);
    if (kind === "note") await saveNote(device, pick(literals), `${seed}-${step}`);
    if (kind === "unnote")
      await softDelete(db, "user_kanji_notes", "literal = ?", [pick(literals)]);
    if (kind === "pin") await setPin(db, "book", pick(literals), `${step}`);
    if (kind === "unpin") await clearPin(db, "book", pick(literals));
    if (kind === "crown")
      await awardCrown(db, { course: "rtk", unit: 1, node: entry }, pick([1, 2, 3]));
    if (kind === "list") await createList(device, `list-${step}`);
    if (kind === "word" && lists.length)
      await addEntryToList(getUserDrizzle(db), word(device), pick(lists).id);
    if (kind === "unword" && lists.length)
      await removeEntryFromList(getUserDrizzle(db), word(pick(devices)), pick(lists).id);
    // More than one request takes.
    if (kind === "pins") await setPins(device, 300 + Math.floor(next() * 600), `${step}`);

    // The clock is frozen during an edit, so its date finds every row it wrote.
    for (const [table, pk] of Object.entries(TABLES))
      for (const row of await db.getAllAsync<Row>(`SELECT * FROM ${table} WHERE updated_at = ?`, [
        at,
      ]))
        newest.set(`${table}/${row[pk]}`, device.old ? null : JSON.stringify(row));
  }
  isLosing = false;
  await settle();
  if (late.length > 0) {
    while (late.length > 0) arrive();
    await settle();
  }
  // The old app can get stuck, and then its edits stay on it. Whatever it did
  // send, the others have to agree on.
  for (const [table, pk] of Object.entries(TABLES)) {
    const sent = new Map(onServer(`SELECT * FROM ${table}`).map((row) => [row[pk], row]));
    for (const [key, row] of newest)
      if (row === null && key.startsWith(`${table}/`)) {
        const held = sent.get(key.slice(table.length + 1));
        if (held) newest.set(key, JSON.stringify(held));
        else newest.delete(key);
      }
  }

  for (const read of [
    ...devices
      .filter((device) => !device.old)
      .map(
        ({ db }) =>
          (sql: string) =>
            db.getAllAsync<Row>(sql),
      ),
    async (sql: string) => server.prepare(sql).all() as Row[],
  ]) {
    const held = new Map<string, string>();
    for (const [table, pk] of Object.entries(TABLES))
      for (const row of await read(`SELECT * FROM ${table}`))
        held.set(`${table}/${row[pk]}`, JSON.stringify(row));
    if (held.size !== newest.size) return false;
    for (const [key, row] of newest) if (held.get(key) !== row) return false;
  }
  return true;
}

describe("taking everything from the cloud again", () => {
  /** One row in each table, all with the same id, so that each finds its parent. */
  async function fill({ db }: Device) {
    // Rows of the built-in lists count only with a note of whose they are.
    await db.runAsync(
      "INSERT INTO sync_meta SELECT 'built_in_lists_of', value FROM sync_meta WHERE key = 'data_owner'",
    );
    for (const { name } of [...MUTABLE_TABLES, ...LOCAL_APPEND_TABLES]) {
      const columns = (
        await db.getAllAsync<{ name: string; type: string }>(`PRAGMA table_info(${name})`)
      ).filter((column) => column.name !== "deleted_at" && !column.name.startsWith("is_"));
      const values = columns.map((column) =>
        column.type !== "TEXT" ? 1 : /_at$|^due$/.test(column.name) ? now() : "x",
      );
      await db.runAsync(
        `INSERT INTO ${name} (${columns.map((column) => column.name)})
         VALUES (${values.map(() => "?")})`,
        values,
      );
    }
  }
  const SYNCED: string[] = [...MUTABLE_TABLES, ...CLOUD_APPEND_TABLES].map((table) => table.name);
  const ONLY_HERE = LOCAL_APPEND_TABLES.map((table) => table.name).filter(
    (name) => !SYNCED.includes(name),
  );
  const empty = async (device: Device, tables: string[]) => {
    const counts = await Promise.all(tables.map((table) => count(device, table)));
    return tables.filter((_, i) => counts[i] === 0);
  };

  /** A hard sync, with the app starting `save` once its transaction is open. */
  async function resetWhile({ db }: Device, save: () => Promise<unknown>) {
    let saving: Promise<unknown> | undefined;
    const watched = (inner: WrappedUserDb): WrappedUserDb => ({
      ...inner,
      runAsync: async (sql, params) => {
        const result = await inner.runAsync(sql, params);
        if (sql === "BEGIN") saving = save();
        return result;
      },
      alone: (work) => inner.alone((own) => work(watched(own))),
    });
    try {
      await resetLocalUserData(watched(db));
    } finally {
      await saving;
    }
  }

  it("gets it all back wherever the app is closed on the way", async () => {
    const [a] = devices;
    await fill(a);
    await syncOn(a);
    const run = a.db.runAsync;
    const lost: string[] = [];
    let n = 0;
    for (let closed = true; closed; n++) {
      let writes = 0;
      const closing: WrappedUserDb = {
        ...a.db,
        runAsync: async (sql, params) => {
          if (writes++ >= n) throw new Error("closed");
          return run(sql, params);
        },
        alone: (work) => work(closing),
      };
      closed = await resetLocalUserData(closing).then(
        () => false,
        () => true,
      );
      await run("ROLLBACK").catch(() => {});
      await run("PRAGMA foreign_keys = ON");
      expect((await syncOn(a)).ok).toBe(true);
      const missing = await empty(a, SYNCED);
      if (missing.length) lost.push(`${n} writes: ${missing}`);
      // Whatever that did, the next one starts with everything here.
      await run("DELETE FROM sync_meta WHERE key LIKE 'last_%' OR key LIKE 'compared_%'");
      await syncOn(a);
    }
    expect(lost).toEqual([]);
    expect(n).toBeGreaterThan(SYNCED.length);
  });

  it("neither loses nor undoes what the app saves meanwhile", async () => {
    const [a] = devices;
    const save = (key: string) =>
      a.db.runAsync("INSERT INTO sync_meta (key, value) VALUES (?, 'x')", [key]);
    const saved = () =>
      a.db.getAllAsync<Row>("SELECT key FROM sync_meta WHERE key LIKE 'saved%' ORDER BY key");

    await resetWhile(a, () => save("saved_1"));
    expect(await saved()).toEqual([{ key: "saved_1" }]);
    await a.db.runAsync(
      "CREATE TRIGGER refuse BEFORE DELETE ON sync_meta BEGIN SELECT RAISE(ABORT, 'refused'); END",
    );
    await expect(resetWhile(a, () => save("saved_2"))).rejects.toThrow("refused");
    await a.db.runAsync("DROP TRIGGER refuse");
    expect(await saved()).toEqual([{ key: "saved_1" }, { key: "saved_2" }]);
  });

  it("keeps the history that only this device has", async () => {
    const [a] = devices;
    await fill(a);
    // Not the answer that is stored as an event, which would count both as one.
    await a.db.runAsync("UPDATE review_logs SET reviewed_at = '2026-01-01T00:00:00.000Z'");
    await syncOn(a);
    const stats = () => getEntryPracticeStats(a.db, 1, "x");
    const before = await stats();
    expect(before.total).toBe(2);
    await resetLocalUserData(a.db);
    expect(await empty(a, SYNCED)).toEqual(SYNCED);
    await syncOn(a);
    expect(await empty(a, [...SYNCED, ...ONLY_HERE])).toEqual([]);
    expect(await stats()).toEqual(before);
    expect(await a.db.getAllAsync("PRAGMA foreign_key_check")).toEqual([]);
  });

  const dict = {
    getFirstAsync: async () => ({}),
    getAllAsync: async (sql: string) =>
      sql.includes("FROM entries")
        ? [{ id: 1 }, { id: 2 }]
        : [{ literal: "日" }, { literal: "月" }],
  } as unknown as Parameters<typeof seedDefaultListsIfNeeded>[1];

  it("makes the default lists anew once the user has deleted all lists", async () => {
    const [a] = devices;
    await seedDefaultListsIfNeeded(a.db, dict);
    const all = await count(a, "lists");
    const id = "default-jlpt-n5-kanji";
    await a.db.runAsync("UPDATE lists SET study_position = 1 WHERE id = ?", [id]);
    await a.db.runAsync(
      `INSERT INTO srs_cards (id, list_id, entry_id, due, stability, difficulty, elapsed_days,
         scheduled_days, reps, lapses, state, created_at, updated_at)
       VALUES ('c', ?, 1, '', 0, 0, 0, 0, 0, 0, 0, ?, ?)`,
      [id, now(), now()],
    );
    await deleteSelectedData(a.db, null, new Set(["lists"]));
    expect(await seedDefaultListsIfNeeded(a.db, dict)).toBe(true);
    expect(await count(a, "lists WHERE deleted_at IS NULL AND study_position = 0")).toBe(all);
    expect(await count(a, "list_entries WHERE deleted_at IS NULL")).toBe(all * 2);
    expect(await count(a, `srs_cards WHERE list_id = '${id}'`)).toBe(1);
  });

  it("keeps the place and settings in default lists, and restores their words", async () => {
    const [a] = devices;
    const frames = new Map(
      ["日", "月"].map((literal, i) => [literal, { index: i + 1, keyword: null, lesson: 1 }]),
    );
    const launch = () => seedDefaultListsIfNeeded(a.db, dict, frames);
    const ids = ["default-jlpt-n5-kanji", "default-jlpt-n5-words", "default-rtk-lesson-1"];
    const lists = () =>
      a.db.getAllAsync<Row>(
        `SELECT id, study_position, flashcard_mode,
           (SELECT COUNT(*) FROM list_entries WHERE list_id = lists.id) AS words,
           (SELECT COUNT(*) FROM srs_cards WHERE list_id = lists.id) AS cards
         FROM lists WHERE id IN (?, ?, ?) ORDER BY id`,
        ids,
      );
    await launch();
    const all = await count(a, "lists");
    for (const id of ids) {
      await a.db.runAsync(
        "UPDATE lists SET study_position = 1, flashcard_mode = 'srs', updated_at = ? WHERE id = ?",
        [now(), id],
      );
      await a.db.runAsync(
        `INSERT INTO srs_cards (id, list_id, entry_id, due, stability, difficulty, elapsed_days,
           scheduled_days, reps, lapses, state, created_at, updated_at)
         VALUES (?, ?, 1, '', 0, 0, 0, 0, 0, 0, 0, ?, ?)`,
        [id, id, now(), now()],
      );
    }
    await syncOn(a);
    const before = await lists();
    expect(before).toEqual(
      ids.map((id) => ({ id, study_position: 1, flashcard_mode: "srs", words: 2, cards: 1 })),
    );
    // What a user may run it for: a word missing here, a whole list there.
    await a.db.runAsync("DELETE FROM list_entries WHERE list_id = ? AND position = 0", [ids[0]]);
    await softDelete(a.db, "lists", "id = ?", ["default-jlpt-n1-words"]);

    await resetLocalUserData(a.db);
    expect(await count(a, "srs_cards")).toBe(0);
    await syncOn(a);
    expect((await lists()).map((list) => list.words)).toEqual([1, 2, 2]);
    await launch();
    expect(await lists()).toEqual(before);
    expect(await count(a, "lists WHERE deleted_at IS NULL")).toBe(all);
    expect(await count(a, "list_entries")).toBe(all * 2);
  });

  /** An answer to a simple-SRS card that has been through a lot. */
  const review = ({ db }: Device, id: string, interval: number) =>
    db.runAsync(
      `INSERT INTO srs_cards (id, list_id, entry_id, due, stability, difficulty, elapsed_days,
           scheduled_days, reps, lapses, state, simple_stage, simple_n, simple_interval,
           created_at, updated_at)
         VALUES (?, 'l', 1, '', 0, 0, 0, 0, 15, 3, 0, 1, julianday(?) - 2451910.5 + ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET simple_n = excluded.simple_n,
           simple_interval = excluded.simple_interval, updated_at = excluded.updated_at`,
      [id, now(), interval, interval, now(), now()],
    );

  it("leaves repaired intervals as they are, and repairs no card again", async () => {
    const [a, b] = devices;
    const cards = () =>
      a.db.getAllAsync<Row>("SELECT id, simple_n, simple_interval FROM srs_cards ORDER BY id");
    // SQLite's own clock is the real one, and the repair reads it.
    vi.setSystemTime(vi.getRealSystemTime() - 90 * 86_400_000);
    await createList(a, "l");
    for (const id of ["climbing", "ratcheted", "reviewed", "reviewed elsewhere"])
      await review(a, id, id === "climbing" ? 5 : 1 / 3);
    await syncOn(a);
    await syncOn(b);
    vi.setSystemTime(vi.getRealSystemTime());
    // Closed before it is noted as done, which the next launch then does.
    const { runAsync } = a.db;
    a.db.runAsync = async (sql, params) => {
      if (sql.includes("INTO app_flags")) throw new Error("closed");
      return runAsync(sql, params);
    };
    await repairRatchetedIntervals(a.db);
    a.db.runAsync = runAsync;
    pass(86_400_000);
    expect(await repairRatchetedIntervals(a.db)).toBe(0);
    expect(await count(a, "srs_cards WHERE simple_interval >= 2")).toBe(4);
    // Back at the floor honestly, which looks like what the repair is for.
    await review(a, "reviewed", 1 / 3);
    await syncOn(a);
    const before = await cards();
    await b.db.runAsync(
      "UPDATE srs_cards SET simple_interval = 9, updated_at = ? WHERE id = 'reviewed elsewhere'",
      [now()],
    );
    await syncOn(b);

    // Twice, as when the sync after the first one found no network.
    await resetLocalUserData(a.db);
    await resetLocalUserData(a.db);
    expect((await cards()).map((card) => card.id)).toEqual(["ratcheted", "reviewed elsewhere"]);
    await syncOn(a);
    expect(await repairRatchetedIntervals(a.db)).toBe(-1);
    const after = await cards();
    expect(after.slice(0, 3)).toEqual(before.slice(0, 3));
    expect(after[3].simple_interval).toBe(9);
  });

  it.each([
    ["since the last push", (a: Device) => syncOn(a)],
    ["as there never was a push", async () => {}],
    [
      "as a restore says",
      (a: Device) =>
        a.db.runAsync("INSERT INTO sync_meta (key, value) VALUES ('last_pushed_at', '')"),
    ],
  ])("keeps no repaired card that was never sent, %s", async (_, before) => {
    const [a] = devices;
    vi.setSystemTime(vi.getRealSystemTime() - 90 * 86_400_000);
    await before(a);
    await createList(a, "l");
    await review(a, "unsent", 1 / 3);
    vi.setSystemTime(vi.getRealSystemTime());
    expect(await repairRatchetedIntervals(a.db)).toBe(1);
    await resetLocalUserData(a.db);
    expect(await count(a, "srs_cards")).toBe(0);
  });

  it("keeps no repaired card from a backup that the cloud has not seen", async () => {
    const [a, b] = devices;
    vi.setSystemTime(vi.getRealSystemTime() - 90 * 86_400_000);
    await createList(b, "l");
    await review(b, "unsent", 1 / 3);
    const { tables } = await attemptBackup(b.db);
    pass(60_000);
    await syncOn(a);
    await resetLocalUserData(a.db);
    await syncOn(a);
    pass(120_000);
    await importBackup(a.db, JSON.stringify({ version: 1, tables }));
    vi.setSystemTime(vi.getRealSystemTime());
    expect(await repairRatchetedIntervals(a.db)).toBe(1);
    await resetLocalUserData(a.db);
    expect(await count(a, "srs_cards")).toBe(0);
  });
});

describe("the texts of many books", () => {
  const TEXT = "本文".repeat(500);
  const addBook = ({ db }: Device, id: string) =>
    db.runAsync(
      "INSERT INTO books (id, title, raw_content, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
      [id, id, TEXT, now(), now()],
    );
  /** How many characters of text a sync of the device reads from its database. */
  async function readBySync(device: Device) {
    let read = 0;
    const noted = <T>(rows: T[]) => {
      read += JSON.stringify(rows).split(TEXT).length - 1;
      return rows;
    };
    const watched = withStatements(device.db, (db) => ({
      getAllAsync: async (sql, params) => noted(await db.getAllAsync(sql, params)),
      getFirstAsync: async (sql, params) => noted([await db.getFirstAsync(sql, params)])[0] as any,
    }));
    pass(1000);
    expect(await device.sync(watched, connect(server))).toMatchObject({ ok: true });
    pass(1000);
    return read;
  }

  it("are only read when they have to be sent", async () => {
    const [a, b] = devices;
    for (const id of ["1", "2", "3"]) await addBook(a, id);
    expect(await readBySync(a)).toBe(3);
    expect(await readBySync(a)).toBe(0);
    await syncOn(b);
    expect(await readBySync(b)).toBe(0);
    await addBook(a, "4");
    expect(await readBySync(a)).toBe(1);
    await syncOn(b);
    expect(await count(b, `books WHERE raw_content = '${TEXT}'`)).toBe(4);
  });

  it("are part of the progress, which ends with the last request", async () => {
    const [a, b] = devices;
    for (let i = 0; i < 20; i++) await addBook(a, `${i}`);
    for (const device of [a, b]) {
      const shown: number[] = [];
      const atRequest: number[] = [];
      const labels: string[] = [];
      const turso = connect(server, () => {
        atRequest.push(shown.at(-1) ?? 0);
        return false;
      });
      pass(1000);
      const onProgress = (progress: number) => void shown.push(progress);
      const onLabel = (label: string) => void labels.push(label);
      expect(await device.sync(device.db, turso, { onProgress, onLabel })).toMatchObject({
        ok: true,
      });
      expect(atRequest.length).toBeGreaterThan(20);
      expect(Math.max(...atRequest)).toBeLessThan(1);
      expect(new Set(atRequest.slice(-15)).size).toBeGreaterThan(10);
      expect(shown).toEqual([...shown].sort((x, y) => x - y));
      expect(shown.at(-1)).toBe(1);
      expect(labels.at(-2)).toBe(device === a ? "Uploading texts..." : "Downloading texts...");
      expect(labels.at(-1)).toBe("");
    }
  });
});

describe("the text of a deleted book", () => {
  const DAY = 86_400_000;
  const TEXT = "SELECT raw_content AS text, deleted_at IS NOT NULL AS deleted FROM books";
  const held = async () => [
    ...(await Promise.all(devices.map(({ db }) => db.getAllAsync<Row>(TEXT)))).flat(),
    ...onServer(TEXT),
  ];
  const addBook = async ({ db }: Device, saved = 1) => {
    await db.runAsync(
      `INSERT INTO books (id, title, raw_content, saved, created_at, updated_at)
       VALUES ('b', 'B', 'text', ?, ?, ?)`,
      [saved, now(), now()],
    );
    pass(1000);
  };

  it("goes from the cloud and every device 30 days after", async () => {
    const [a] = devices;
    await addBook(a);
    await settle();
    await deleteBook(a.db, "b");
    await settle();
    pass(29 * DAY);
    await settle();
    expect(await held()).toEqual(Array(3).fill({ text: "text", deleted: 1 }));
    const updated = onServer("SELECT updated_at FROM books");
    pass(2 * DAY);
    await settle();
    expect(await held()).toEqual(Array(3).fill({ text: null, deleted: 1 }));
    expect(onServer("SELECT updated_at FROM books")).toEqual(updated);
  });

  it("goes as late with Delete Data, as other devices have the book too", async () => {
    const [a] = devices;
    await addBook(a);
    await settle();
    await deleteSelectedData(a.db, a.turso!, new Set(["books"]));
    await settle();
    pass(29 * DAY);
    await settle();
    expect(await held()).toEqual(Array(3).fill({ text: "text", deleted: 1 }));
    pass(2 * DAY);
    await settle();
    expect(await held()).toEqual(Array(3).fill({ text: null, deleted: 1 }));
  });

  it("comes back with the book, if a device that had not heard of it read on", async () => {
    const [a, b] = devices;
    await addBook(a);
    await settle();
    await deleteBook(a.db, "b");
    await syncOn(a);
    pass(40 * DAY);
    await syncOn(a);
    expect(await a.db.getAllAsync(TEXT)).toEqual([{ text: null, deleted: 1 }]);
    expect(onServer(TEXT)).toEqual([{ text: null, deleted: 1 }]);
    await b.db.runAsync("UPDATE books SET char_offset = 1, updated_at = ?", [now()]);
    await settle();
    expect(await held()).toEqual(Array(3).fill({ text: "text", deleted: 0 }));
  });

  it("stays for 30 days by the cloud's clock, whatever that of a device says", async () => {
    const [a] = devices;
    await addBook(a);
    await syncOn(a);
    await deleteBook(a.db, "b");
    await syncOn(a);
    const real = Date.now();
    const cloud = createSyncServer(() => real, server.serialize());
    pass(90 * DAY);
    expect(await a.sync(a.db, connect(cloud))).toMatchObject({ ok: true });
    expect(cloud.prepare(TEXT).all()).toEqual([{ text: "text", deleted: 1 }]);
    expect(await a.db.getAllAsync(TEXT)).toEqual([{ text: "text", deleted: 1 }]);
    cloud.close();
  });

  it("stays if the book came back in the cloud as this device was to drop it", async () => {
    const [a] = devices;
    await addBook(a);
    await syncOn(a);
    await deleteBook(a.db, "b");
    await syncOn(a);
    pass(40 * DAY);
    const turso = connect(server);
    const batch = turso.batch.bind(turso);
    turso.batch = ((statements: any, mode: any) => {
      if (JSON.stringify(statements).includes("raw_content = NULL"))
        server.exec("UPDATE books SET deleted_at = NULL");
      return batch(statements, mode);
    }) as Client["batch"];
    expect(await a.sync(a.db, turso)).toMatchObject({ ok: true });
    expect(onServer(TEXT)).toEqual([{ text: "text", deleted: 0 }]);
    expect(await a.db.getAllAsync(TEXT)).toEqual([{ text: "text", deleted: 1 }]);
  });

  it("does not hold up the sync if the cloud cannot drop it", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const [a] = devices;
    await addBook(a);
    await syncOn(a);
    await deleteBook(a.db, "b");
    await syncOn(a);
    pass(40 * DAY);
    const turso = connect(server);
    const batch = turso.batch.bind(turso);
    turso.batch = (async (statements: any, mode: any) => {
      if (JSON.stringify(statements).includes("raw_content = NULL")) throw new Error("full");
      return batch(statements, mode);
    }) as Client["batch"];
    expect(await a.sync(a.db, turso)).toMatchObject({ ok: true });
    expect(await a.db.getAllAsync(TEXT)).toEqual([{ text: "text", deleted: 1 }]);
  });

  it("goes at once if no other device can know the book", async () => {
    const [a, b] = devices;
    await addBook(a, 0);
    await deleteBook(a.db, "b");
    expect(await a.db.getAllAsync(TEXT)).toEqual([{ text: null, deleted: 1 }]);
    // One that has no account.
    await b.db.runAsync("DELETE FROM sync_meta");
    await addBook(b);
    await deleteBook(b.db, "b");
    expect(await b.db.getAllAsync(TEXT)).toEqual([{ text: null, deleted: 1 }]);
  });

  it("goes alone: no other table or column is touched, here or in the cloud", async () => {
    const [a] = devices;
    const other = { ...a, db: a.db };
    await addBook(a);
    await a.db.runAsync(
      `INSERT INTO books (id, title, raw_content, created_at, updated_at)
       VALUES ('kept', 'Kept', 'its text', ?, ?)`,
      [now(), now()],
    );
    await createList(other, "l");
    await saveNote(a, "猫", "a cat");
    await settle();
    for (const [table, key] of Object.entries(TABLES))
      await softDelete(a.db, table, `${key} IS NOT NULL`, []);
    await deleteBook(a.db, "b");
    await settle();
    const hold = async () => {
      const tables = [...MUTABLE_TABLES, ...LOCAL_APPEND_TABLES].map(({ name }) => name);
      const read = tables.map((table) => `SELECT * FROM ${table} ORDER BY 1, 2`);
      return [
        await Promise.all(read.map((sql) => a.db.getAllAsync<Row>(sql))),
        read.map((sql) => onServer(sql)),
      ];
    };
    const before = await hold();
    pass(40 * DAY);
    await settle();
    const without = (row: Row) => (row.id === "b" ? { ...row, raw_content: null } : row);
    expect(await hold()).toEqual(before.map((side) => side.map((rows) => rows.map(without))));
  });

  it("is no edit of the user's when it goes", () => {
    expect(isEdit("UPDATE books SET raw_content = NULL WHERE deleted_at < ? AND id IN (?)")).toBe(
      false,
    );
  });
});

describe.each([
  ["web", createTestDb],
  ["native", createNativeTestDb],
])("the text of a chapter on %s", (_, open) => {
  const chapter = {
    source: "syosetu" as const,
    sourceId: "n1/1",
    title: "第一話",
    author: "x",
    rawContent: "today",
  };
  const textOn = async ({ db }: Device) =>
    (await db.getAllAsync<Row>("SELECT raw_content AS text FROM books")).map((row) => row.text);
  let b: Device;

  /** Another device saved the chapter long ago, and `b` is about to hear of it. */
  beforeEach(async () => {
    devices.pop()!.db.close();
    b = await addDevice(open);
    await addDownloaded(devices[0].db, { ...chapter, rawContent: "of old" }, 1);
    await syncOn(devices[0]);
  });

  /** Sync `b`, and do `meanwhile` while the server's text is on its way. */
  function syncWhile(meanwhile: () => Promise<unknown>) {
    const turso = connect(server);
    const execute = turso.execute.bind(turso) as (statement: any) => Promise<any>;
    turso.execute = (async (statement: any) => {
      const answer = await execute(statement);
      if (/^SELECT .*raw_content.* FROM books/.test(statement.sql)) await meanwhile();
      return answer;
    }) as Client["execute"];
    return b.sync(b.db, turso);
  }

  it("comes from the server if there is none here, and is no edit of the user's", async () => {
    const written: string[] = [];
    const { close } = b.db;
    const watched = withStatements(b.db, (db) => ({
      runAsync: (sql, params) => {
        if (params?.includes("of old")) written.push(sql);
        return db.runAsync(sql, params);
      },
    }));
    b.db = { ...watched, close };
    expect(await syncWhile(async () => {})).toMatchObject({ ok: true, pulled: 2 });
    expect(await textOn(b)).toEqual(["of old"]);
    expect(written.map(isEdit)).toEqual([false]);
    // The text in a backup is the user's.
    expect(isEdit("UPDATE books SET raw_content = ? WHERE id = ? AND raw_content IS NULL")).toBe(
      true,
    );
  });

  it("stays as downloaded here while the server's was on its way", async () => {
    const result = await syncWhile(() => addDownloaded(b.db, chapter, 0));
    expect(await textOn(b)).toEqual(["today"]);
    expect(result).toMatchObject({ ok: true, pulled: 1 });
    await syncOn(b);
    expect(await textOn(b)).toEqual(["today"]);
  });
});

describe("session summaries that came from the cloud", () => {
  /** The sessions that a device sends from now on, and a way to have a request of it fail. */
  function watch(device: Device, fails: (sql: string) => boolean = () => false) {
    const sent: string[] = [];
    const client = connect(server);
    device.turso = new Proxy(client, {
      get: (target, key) => {
        const own = Reflect.get(target, key);
        if (typeof own !== "function") return own;
        return async (asked: InStatement | InStatement[]) => {
          const statements = [asked].flat() as { sql: string; args?: unknown[] }[];
          if (statements.some((one) => fails(one.sql ?? String(one))))
            throw new TypeError("Network request failed");
          for (const { sql, args } of statements)
            if (/INTO practice_sessions/.test(sql)) sent.push(String(args![0]));
          return own.call(target, asked);
        };
      },
    }) as Client;
    return sent;
  }
  async function study({ db }: Device, ...ids: string[]) {
    for (const id of ids) {
      await db.runAsync(
        `INSERT INTO practice_sessions (id, session_id, practice_mode, started_at, duration_ms,
           total_items, correct_count) VALUES (?, ?, 'srs', ?, 1000, 1, 1)`,
        [id, id, now()],
      );
      pass(86_400_000);
    }
  }
  const sessionsOn = async ({ db }: Device) =>
    (await db.getAllAsync<{ id: string }>("SELECT id FROM practice_sessions ORDER BY id")).map(
      ({ id }) => id,
    );

  it("are not sent back by a new device", async () => {
    const [a] = devices;
    await study(a, "1", "2", "3");
    await syncOn(a);
    const fresh = await addDevice();
    const sent = watch(fresh);
    expect(await syncOn(fresh)).toMatchObject({ ok: true });
    expect(await sessionsOn(fresh)).toEqual(["1", "2", "3"]);
    expect(sent).toEqual([]);
  });

  it("nor after its first sync broke off, which goes on", async () => {
    const [a] = devices;
    await study(a, "1", "2", "3");
    await saveNote(a, "水", "x");
    await syncOn(a);
    const fresh = await addDevice();
    await saveNote(fresh, "火", "y");
    await study(fresh, "own");
    watch(fresh, (sql) => /INSERT/.test(sql) && /INTO user_kanji_notes/.test(sql));
    expect(await syncOn(fresh)).toMatchObject({ ok: false });
    expect(await sessionsOn(fresh)).toEqual(["1", "2", "3", "own"]);
    // As the app does that is opened again: nothing is left in memory.
    vi.resetModules();
    const { sync } = await import("./sync-engine");
    fresh.sync = (db, turso, options) => sync(db, turso, { userId: "me", ...options });
    const sent = watch(fresh);
    expect(await syncOn(fresh)).toMatchObject({ ok: true });
    expect(sent).toEqual(["own"]);
    expect(onServer("SELECT id FROM practice_sessions ORDER BY id")).toHaveLength(4);
  });

  it("nor by one that was away, which still sends its own", async () => {
    const [a, b] = devices;
    await settle();
    await study(a, "1", "2");
    await syncOn(a);
    await study(b, "own");
    const sent = watch(b);
    expect(await syncOn(b)).toMatchObject({ ok: true });
    expect(await sessionsOn(b)).toEqual(["1", "2", "own"]);
    expect(sent).toEqual(["own"]);
  });

  it("are all sent of a device that the cloud knows nothing of", async () => {
    const [a] = devices;
    await study(a, "1", "2", "3");
    const sent = watch(a);
    await syncOn(a);
    expect(sent).toEqual(["1", "2", "3"]);
  });

  it("are sent before a hard sync as far as the cloud lacks them", async () => {
    const [a, b] = devices;
    await study(a, "1", "2");
    await settle();
    server.exec("DELETE FROM practice_sessions WHERE id = '1'");
    const sent = watch(b);
    pass(1000);
    expect(
      await b.sync(b.db, b.turso!, { beforeClearing: true } as Parameters<Device["sync"]>[2]),
    ).toMatchObject({ ok: true });
    expect(sent).toEqual(["1"]);
  });

  it("are sent before a hard sync also if the clock is set back meanwhile", async () => {
    const [a, b] = devices;
    await saveNote(a, "水", "x");
    await settle();
    await saveNote(a, "水", "y");
    await syncOn(a);
    const ended = Date.now() - 3_600_000;
    await b.sync(b.db, connect(server), {
      beforeClearing: true,
      onPullApplied: async () => {
        vi.setSystemTime(ended);
        await study(b, "own");
        vi.setSystemTime(ended + 5000);
      },
    } as Parameters<Device["sync"]>[2]);
    expect(onServer("SELECT id FROM practice_sessions")).toEqual([{ id: "own" }]);
  });
});
