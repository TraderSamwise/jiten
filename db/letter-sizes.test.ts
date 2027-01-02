/** A letter size that was chosen on one device, and the place read on another. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type Database from "better-sqlite3";
import type { Client } from "@libsql/client/web";
import { createJitenReaderBookSource } from "@/app/(tabs)/reader/book-source";
import { importBackup } from "@/lib/data-backup";
import { attemptBackup } from "@/test/backup";
import { setBookSaved } from "@/lib/saved-books";
import { oldSync } from "@/test/old-app";
import { connect, createSyncServer } from "@/test/sync-server";
import { createNativeTestDb } from "@/test/native-user-db";
import { createMigratedDb, createTestDb } from "@/test/test-db";
import { changeDataOwner, setDataOwner } from "./data-owner";
import { dateNewSizes, noteSentSizes } from "./letter-sizes";
import { sync } from "./sync-engine";
import { resetLocalUserData, wipeAccountData } from "./sync-helpers";
import { hasChangedSince, hasUnsentChanges, thisMoment } from "./unsent-changes";

vi.mock("@/components/GlobalErrorHandler", () => ({ notifyDbError: () => {} }));
vi.mock("@/lib/sentry", () => ({ captureException: () => {} }));

type Db = ReturnType<typeof createTestDb>;
let server: Database.Database;
let phone: Db;
let tablet: Db;

const pass = (ms = 1000) => vi.setSystemTime(Date.now() + ms);
async function syncOn(db: Db, turso: Client = connect(server), background = false) {
  pass();
  const result = await sync(db, turso, { userId: "me", background });
  pass();
  return result;
}
async function syncAll(...dbs: Db[]) {
  for (const db of dbs) expect(await syncOn(db)).toMatchObject({ ok: true });
}
const source = (db: Db) => createJitenReaderBookSource(db, () => {});
async function readTo(db: Db, charOffset: number) {
  pass();
  await source(db).saveProgress({ bookId: "b", charOffset });
}
async function choose(db: Db, fontSize: number) {
  pass();
  await source(db).savePreferences!({ bookId: "b", fontSize });
}
const bookOn = (db: Db) =>
  db.getFirstAsync("SELECT char_offset AS place, font_size AS size FROM books WHERE id = 'b'");
async function expectAll(book: { place: number; size: number }, ...dbs: Db[]) {
  for (const db of dbs) expect(await bookOn(db)).toEqual(book);
  const query = "SELECT char_offset AS place, font_size AS size FROM books WHERE id = 'b'";
  expect(server.prepare(query).get()).toEqual(book);
}
const addNote = (db: Db) =>
  db.runAsync(
    "INSERT INTO user_kanji_notes (literal, mnemonic, updated_at) VALUES ('猫', 'cat', ?)",
    [new Date().toISOString()],
  );
/** One whose next push never gets there. */
function cutOff(): Client {
  const turso = connect(server);
  return Object.assign(Object.create(turso), {
    migrate: async () => {
      throw new TypeError("Network request failed");
    },
  });
}

/** Syncs each of them twice more, and returns how often one sent a book, and the cloud's versions. */
async function syncOnceSettled(...dbs: Db[]) {
  const version = server.prepare("SELECT value FROM sync_meta WHERE key = 'push_version'").pluck();
  const before = version.get();
  const turso = connect(server);
  let books = 0;
  const counting = Object.assign(Object.create(turso), {
    migrate: (statements: Parameters<Client["migrate"]>[0]) => {
      books += statements.filter((one) => /INTO books /.test(JSON.stringify(one))).length;
      return turso.migrate(statements);
    },
  });
  for (const db of [...dbs, ...dbs]) expect(await syncOn(db, counting)).toMatchObject({ ok: true });
  return { books, versions: Number(version.get()) - Number(before) };
}
/** One that takes the next push, and whose answer to it never comes. */
function unheard(): Client {
  const turso = connect(server);
  return Object.assign(Object.create(turso), {
    migrate: async (statements: Parameters<Client["migrate"]>[0]) => {
      await turso.migrate(statements);
      throw new TypeError("Network request failed");
    },
  });
}

async function addDevice() {
  const db = createTestDb();
  await setDataOwner(db, "me");
  // As the app has it once it has run.
  await db.runAsync("INSERT INTO sync_meta VALUES ('unsent_changes_queued', '1')");
  return db;
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: Date.parse("2027-01-01T10:00:00Z") });
  vi.spyOn(console, "log").mockImplementation(() => {});
  server = createSyncServer();
  phone = await addDevice();
  tablet = await addDevice();
  await phone.runAsync(
    `INSERT INTO books (id, title, raw_content, created_at, updated_at)
     VALUES ('b', 'I am a cat', '吾輩は猫である。', ?, ?)`,
    [new Date().toISOString(), new Date().toISOString()],
  );
  await syncAll(phone, tablet, phone, tablet);
  return () => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  };
});

describe("a letter size", () => {
  it("gets to the other devices when nothing else has changed", async () => {
    await choose(tablet, 26);
    await syncAll(tablet, phone);
    await expectAll({ place: 0, size: 26 }, phone, tablet);
  });

  it("leaves the place that another device had sent before", async () => {
    await readTo(phone, 5);
    await syncAll(phone);
    await choose(tablet, 26);
    await syncAll(tablet, phone);
    await expectAll({ place: 5, size: 26 }, phone, tablet);
  });

  it("does so too in a sync in the background, which does not compare", async () => {
    await readTo(phone, 5);
    await syncAll(phone);
    await choose(tablet, 26);
    expect(await syncOn(tablet, connect(server), true)).toMatchObject({ ok: true });
    await expectAll({ place: 5, size: 26 }, tablet);
  });

  it.each([
    ["before", true],
    ["after", false],
  ])("stays when another device read on %s it was chosen, and syncs later", async (_, isBefore) => {
    if (isBefore) await readTo(phone, 5);
    await choose(tablet, 26);
    if (!isBefore) await readTo(phone, 5);
    await syncAll(tablet, phone, tablet);
    await expectAll({ place: 5, size: 26 }, phone, tablet);
  });

  it("goes with a place that was read on the same device", async () => {
    await readTo(phone, 3);
    await syncAll(phone);
    await readTo(tablet, 5);
    await choose(tablet, 26);
    await syncAll(tablet, phone);
    await expectAll({ place: 5, size: 26 }, phone, tablet);
  });

  it("is the one sent last if two devices chose one", async () => {
    await choose(tablet, 26);
    await choose(phone, 18);
    await syncAll(tablet, phone, tablet);
    await expectAll({ place: 0, size: 18 }, phone, tablet);
    await syncAll(tablet, phone);
    await expectAll({ place: 0, size: 18 }, phone, tablet);
  });

  it("is sent again after an upload that broke off, onto what came meanwhile", async () => {
    await choose(tablet, 26);
    expect(await syncOn(tablet, cutOff())).toMatchObject({ ok: false });
    await readTo(phone, 5);
    await syncAll(phone);
    expect(await bookOn(tablet)).toEqual({ place: 0, size: 26 });
    await syncAll(tablet, phone);
    await expectAll({ place: 5, size: 26 }, phone, tablet);
  });

  it("does not come back over a later one if the answer to its upload was lost", async () => {
    await choose(tablet, 26);
    expect(await syncOn(tablet, unheard())).toMatchObject({ ok: false });
    await syncAll(phone);
    expect(await bookOn(phone)).toEqual({ place: 0, size: 26 });
    await choose(phone, 18);
    await syncAll(phone, tablet, phone);
    await expectAll({ place: 0, size: 18 }, phone, tablet);
  });

  it("nor if two tabs sent it at once and neither heard of it", async () => {
    await choose(tablet, 26);
    const both = [syncOn(tablet, unheard()), syncOn(tablet, unheard())];
    for (const result of await Promise.all(both)) expect(result).toMatchObject({ ok: false });
    await syncAll(phone);
    await choose(phone, 18);
    await syncAll(phone, tablet, phone);
    await expectAll({ place: 0, size: 18 }, phone, tablet);
  });

  it("nor if the app was ended during a later part of that upload", async () => {
    await choose(tablet, 26);
    for (let i = 0; i < 600; i++) {
      await tablet.runAsync(
        `INSERT INTO books (id, title, raw_content, saved, font_size, created_at, updated_at)
         VALUES (?, 'Another', 'x', 1, 26, '2026-01-01', '2026-01-01T00:00:00.000Z')`,
        [`other ${i}`],
      );
      await tablet.runAsync("INSERT INTO sync_meta VALUES (?, ?)", [
        `letter_size:other ${i}`,
        new Date().toISOString(),
      ]);
    }
    const turso = connect(server);
    let batches = 0;
    await new Promise<void>((ended) => {
      const ending = Object.assign(Object.create(turso), {
        migrate: async (statements: Parameters<Client["migrate"]>[0]) => {
          const results = await turso.migrate(statements);
          if (++batches === 1) return results;
          ended();
          return new Promise(() => {});
        },
      });
      void syncOn(tablet, ending);
    });
    await syncAll(phone);
    await choose(phone, 18);
    await syncAll(phone, tablet, phone);
    await expectAll({ place: 0, size: 18 }, phone, tablet);
  });

  it("nor if an earlier upload arrives after that one", async () => {
    let arrive = () => {};
    const turso = connect(server);
    const slow = Object.assign(Object.create(turso), {
      migrate: async (statements: Parameters<Client["migrate"]>[0]) => {
        arrive = () => void turso.migrate(statements);
        throw new TypeError("Network request timed out");
      },
    });
    await choose(tablet, 24);
    expect(await syncOn(tablet, slow)).toMatchObject({ ok: false });
    await choose(tablet, 26);
    expect(await syncOn(tablet, unheard())).toMatchObject({ ok: false });
    arrive();
    await syncAll(phone);
    await choose(phone, 18);
    await syncAll(phone, tablet, phone);
    await expectAll({ place: 0, size: 18 }, phone, tablet);
  });

  /** The first upload arrives after all while the next one is cut off, which has another date. */
  async function arrivesLate(between = async () => {}) {
    const turso = connect(server);
    const failing = (first: (...sent: Parameters<Client["migrate"]>) => void): Client =>
      Object.assign(Object.create(turso), {
        migrate: async (...sent: Parameters<Client["migrate"]>) => {
          first(...sent);
          throw new TypeError("Network request failed");
        },
      });
    let arrive = () => {};
    const slow = failing((...sent) => (arrive = () => void turso.migrate(...sent)));
    expect(await syncOn(tablet, slow)).toMatchObject({ ok: false });
    await between();
    expect(
      await syncOn(
        tablet,
        failing(() => arrive()),
      ),
    ).toMatchObject({ ok: false });
  }

  it("gives way to a later one on its own device too if an earlier upload arrived late", async () => {
    await choose(tablet, 24);
    await arrivesLate();
    await syncAll(phone);
    await choose(phone, 25);
    await syncAll(phone, tablet, phone);
    await expectAll({ place: 0, size: 25 }, phone, tablet);
  });

  it("and keeps a page that was read there before that upload arrived", async () => {
    await choose(tablet, 24);
    await arrivesLate(() => readTo(tablet, 5));
    await syncAll(phone);
    await choose(phone, 25);
    await syncAll(phone, tablet, phone);
    await expectAll({ place: 5, size: 25 }, phone, tablet);
  });

  it("gives way if one tab heard of its upload and the other one's was cut off", async () => {
    await choose(tablet, 24);
    const turso = connect(server);
    const first = Object.assign(Object.create(turso), {
      migrate: async (statements: Parameters<Client["migrate"]>[0]) => {
        expect(await syncOn(tablet, cutOff())).toMatchObject({ ok: false });
        return turso.migrate(statements);
      },
    });
    expect(await syncOn(tablet, first)).toMatchObject({ ok: true });
    await syncAll(phone);
    await choose(phone, 25);
    await syncAll(phone, tablet, phone);
    await expectAll({ place: 0, size: 25 }, phone, tablet);
  });

  it.each([1, 2, 3])(
    "gives way though the later one came in a sync that was then cut off; choice %i",
    async (choices) => {
      let arrive = () => {};
      const turso = connect(server);
      const slow = Object.assign(Object.create(turso), {
        migrate: async (...sent: Parameters<Client["migrate"]>) => {
          arrive = () => void turso.migrate(...sent);
          throw new TypeError("Network request timed out");
        },
      });
      await choose(tablet, 24);
      expect(await syncOn(tablet, slow)).toMatchObject({ ok: false });
      // So that the next one compares.
      await addNote(phone);
      await syncAll(phone);
      let [hasArrived, hasPulled] = [false, false];
      const cut = Object.assign(Object.create(turso), {
        execute: async (statement: Parameters<Client["execute"]>[0]) => {
          if (hasPulled) throw new TypeError("Network request failed");
          const result = await turso.execute(statement);
          const sql = JSON.stringify(statement);
          if (/:taken/.test(sql) && !hasArrived) {
            // Too late for this sync, which has just asked what had arrived.
            hasArrived = true;
            arrive();
            await syncAll(phone);
            await choose(phone, 25);
            await syncAll(phone);
          }
          hasPulled = /title.* FROM books WHERE id IN/.test(sql);
          return result;
        },
        migrate: async (...sent: Parameters<Client["migrate"]>) => {
          if (hasPulled) throw new TypeError("Network request failed");
          return turso.migrate(...sent);
        },
      });
      expect(await syncOn(tablet, cut)).toMatchObject({ ok: false });
      expect(hasPulled).toBe(true);
      for (let i = 1; i < choices; i++) {
        await choose(phone, 25 + i);
        await syncAll(phone);
      }
      await syncAll(tablet, phone);
      await expectAll({ place: 0, size: 24 + choices }, phone, tablet);
      expect(await syncOnceSettled(tablet, phone)).toEqual({ books: 0, versions: 0 });
    },
  );

  it.each([1, 2, 3])(
    "gives way though a page was read just when the book was being dated for it; choice %i",
    async (choices) => {
      await choose(tablet, 24);
      const { runAsync } = tablet;
      let hasRead = false;
      const reading = vi.spyOn(tablet, "runAsync").mockImplementation(async (sql, params) => {
        if (/^UPDATE books SET updated_at/.test(sql) && !hasRead) {
          hasRead = true;
          await readTo(tablet, 5);
        }
        return runAsync.call(tablet, sql, params);
      });
      await arrivesLate();
      reading.mockRestore();
      expect(hasRead).toBe(true);
      await syncAll(phone);
      for (let i = 0; i < choices; i++) {
        await choose(phone, 25 + i);
        await syncAll(phone);
      }
      await syncAll(tablet, phone);
      await expectAll({ place: 5, size: 24 + choices }, phone, tablet);
      expect(await syncOnceSettled(tablet, phone)).toEqual({ books: 0, versions: 0 });
    },
  );

  describe.each([
    ["at once", async () => {}],
    [
      "after a sync in the background, which does not compare",
      async () => {
        expect(await syncOn(tablet, connect(server), true)).toMatchObject({ ok: true });
      },
    ],
    [
      "after one that is cut off as well",
      async () => {
        expect(await syncOn(tablet, cutOff())).toMatchObject({ ok: false });
      },
    ],
  ])("gives way if an earlier upload arrived late, and the tablet hears of it %s", (_, hear) => {
    it.each([
      [1, 1],
      [1, 2],
      [1, 3],
      [2, 1],
      [2, 2],
      [2, 3],
      [2, 4],
    ])("with %i tries that got lost, to choice %i on the other device", async (tries, choices) => {
      // The background compares only every ten minutes.
      pass(3_600_000);
      await addNote(phone);
      await syncAll(phone, tablet);
      await choose(tablet, 24);
      await arrivesLate(async () => {
        for (let i = 1; i < tries; i++) await syncOn(tablet, cutOff());
      });
      await hear();
      await syncAll(phone);
      for (let i = 0; i < choices; i++) {
        await choose(phone, 30 + i);
        await syncAll(phone);
      }
      pass(3_600_000);
      await syncAll(tablet, phone, tablet, phone);
      await expectAll({ place: 0, size: 29 + choices }, phone, tablet);
      expect(await syncOnceSettled(tablet, phone)).toEqual({ books: 0, versions: 0 });
    });
  });

  it("is not dated again if two uploads of it arrived unheard", async () => {
    await choose(tablet, 24);
    for (let i = 0; i < 2; i++)
      expect(await syncOn(tablet, unheard())).toMatchObject({ ok: false });
    expect(await syncOnceSettled(tablet, phone)).toMatchObject({ versions: 0 });
    await expectAll({ place: 0, size: 24 }, phone, tablet);
  });

  it("comes to rest if nobody chose another one meanwhile", async () => {
    await choose(tablet, 24);
    await arrivesLate();
    await syncAll(tablet, phone);
    await expectAll({ place: 0, size: 24 }, phone, tablet);
    expect(await syncOnceSettled(tablet, phone)).toEqual({ books: 0, versions: 0 });
  });

  it("is sent if it was chosen after such an upload", async () => {
    await choose(tablet, 26);
    expect(await syncOn(tablet, unheard())).toMatchObject({ ok: false });
    await syncAll(phone);
    await choose(phone, 18);
    await syncAll(phone);
    await choose(tablet, 30);
    await syncAll(tablet, phone);
    await expectAll({ place: 0, size: 30 }, phone, tablet);
  });

  it("chosen during a sync is not taken for the one that was sent", async () => {
    await choose(tablet, 26);
    const turso = connect(server);
    const during = Object.assign(Object.create(turso), {
      migrate: async (statements: Parameters<Client["migrate"]>[0]) => {
        const results = await turso.migrate(statements);
        await choose(tablet, 28);
        return results;
      },
    });
    expect(await syncOn(tablet, during)).toMatchObject({ ok: true });
    expect(await hasUnsentChanges(tablet)).toBe(true);
    await syncAll(tablet, phone);
    await expectAll({ place: 0, size: 28 }, phone, tablet);
  });

  it("counts as unsent until the cloud has it", async () => {
    expect(await hasUnsentChanges(tablet)).toBe(false);
    const before = await thisMoment(tablet);
    await choose(tablet, 26);
    expect(await hasUnsentChanges(tablet)).toBe(true);
    expect(await hasChangedSince(tablet, before)).toBe(true);
    await syncAll(tablet);
    expect(await hasUnsentChanges(tablet)).toBe(false);
  });

  it("of a book that is only previewed stays here until the book is saved", async () => {
    await tablet.runAsync(
      `INSERT INTO books (id, title, raw_content, saved, created_at, updated_at)
       VALUES ('p', 'Preview', 'x', 0, '2026-01-01', '2026-01-01')`,
    );
    await source(tablet).savePreferences!({ bookId: "p", fontSize: 30 });
    expect(await hasUnsentChanges(tablet)).toBe(false);
    await syncAll(tablet);
    const sizeThere = server.prepare("SELECT font_size FROM books WHERE id = 'p'").pluck();
    expect(sizeThere.get()).toBeUndefined();
    pass();
    await setBookSaved(tablet, "p", 1);
    await syncAll(tablet);
    expect(sizeThere.get()).toBe(30);
  });

  it.each([
    ["", false],
    [", also if the first upload after it breaks off", true],
  ])("survives a cloud that is put back to an older copy%s", async (_, breaksOff) => {
    const older = server.serialize();
    await choose(tablet, 26);
    await syncAll(tablet);
    await readTo(tablet, 5);
    await syncAll(tablet);
    server = createSyncServer(Date.now, older);
    if (breaksOff) expect(await syncOn(tablet, cutOff())).toMatchObject({ ok: false });
    await syncAll(tablet, phone, tablet);
    await expectAll({ place: 5, size: 26 }, phone, tablet);
  });

  it.each([true, false])(
    "from an older build, not sent yet, is kept; news: %s",
    async (hasNews) => {
      await tablet.runAsync("DELETE FROM sync_meta WHERE key = 'letter_sizes_noted'");
      pass();
      await tablet.runAsync("UPDATE books SET font_size = 26, updated_at = ?", [
        new Date().toISOString(),
      ]);
      if (hasNews) {
        await addNote(phone);
        await syncAll(phone);
      }
      await syncAll(tablet, phone, tablet);
      await expectAll({ place: 0, size: 26 }, phone, tablet);
    },
  );

  it.each([
    ["no place after the cloud's", false],
    ["a newer place", true],
  ])("in a backup from before it was sent is kept, with %s", async (_, hasRead) => {
    if (hasRead) await readTo(tablet, 5);
    await choose(tablet, 26);
    const { tables } = await attemptBackup(tablet);
    tablet = await addDevice();
    await importBackup(tablet, JSON.stringify({ version: 1, tables }));
    await syncAll(tablet, phone, tablet, phone);
    await expectAll({ place: hasRead ? 5 : 0, size: 26 }, phone, tablet);
  });

  it("in such a backup is kept on a device that has the book already", async () => {
    await choose(tablet, 26);
    const { tables } = await attemptBackup(tablet);
    await importBackup(phone, JSON.stringify({ version: 1, tables }));
    expect(await bookOn(phone)).toEqual({ place: 0, size: 26 });
    tablet = await addDevice();
    await syncAll(phone, tablet, phone);
    await expectAll({ place: 0, size: 26 }, phone, tablet);
  });

  describe("chosen elsewhere after a restore here that no sync has followed yet", () => {
    /** A backup that changes nothing about the book, or has no books at all. */
    const restoreOn = async (db: Db, books?: object[]) => {
      const { tables } = await attemptBackup(db);
      pass();
      await importBackup(db, JSON.stringify({ version: 1, tables: { ...tables, books } }));
    };

    it.each([
      ["without books", () => []],
      ["with the book as it is here", () => undefined],
    ])("stays if somebody reads on here, with a file %s", async (_, books) => {
      const { tables } = await attemptBackup(phone);
      await restoreOn(phone, books() ?? tables.books);
      await choose(tablet, 26);
      await syncAll(tablet);
      await readTo(phone, 5);
      await syncAll(phone, tablet, phone);
      await expectAll({ place: 5, size: 26 }, phone, tablet);
    });

    it("stays too if the sync after the restore broke off, and the file was restored twice", async () => {
      await restoreOn(phone, []);
      expect(await syncOn(phone, cutOff())).toMatchObject({ ok: false });
      await restoreOn(phone, []);
      await choose(tablet, 26);
      await syncAll(tablet);
      await readTo(phone, 5);
      expect(await syncOn(phone, cutOff())).toMatchObject({ ok: false });
      await syncAll(phone, tablet, phone);
      await expectAll({ place: 5, size: 26 }, phone, tablet);
    });

    it("gives way to one that was chosen here since", async () => {
      await restoreOn(phone, []);
      await choose(tablet, 26);
      await syncAll(tablet);
      await choose(phone, 30);
      await syncAll(phone, tablet, phone);
      await expectAll({ place: 0, size: 30 }, phone, tablet);
    });
  });

  it("does not make a restore fail if the sizes here cannot be read", async () => {
    const { tables } = await attemptBackup(tablet);
    const read = phone.getAllAsync;
    vi.spyOn(phone, "getAllAsync").mockImplementation(async (sql, params) => {
      if (/^SELECT id, font_size AS size FROM books$/.test(sql)) throw new Error("malformed");
      return read.call(phone, sql, params) as never;
    });
    const result = await importBackup(phone, JSON.stringify({ version: 1, tables }));
    expect(result.failed).toEqual([]);
    await syncAll(phone, tablet);
  });

  it("that a backup brings is kept, also if another backup follows before the next sync", async () => {
    await choose(tablet, 26);
    const { tables } = await attemptBackup(tablet);
    await importBackup(phone, JSON.stringify({ version: 1, tables }));
    await importBackup(phone, JSON.stringify({ version: 1, tables: { ...tables, books: [] } }));
    tablet = await addDevice();
    await addNote(tablet);
    await syncAll(tablet, phone, tablet, phone);
    await expectAll({ place: 0, size: 26 }, phone, tablet);
  });

  it("does not date an old place as the newest in a backup that is made during a sync", async () => {
    await choose(tablet, 26);
    let wasDuring = false;
    const read = tablet.getAllAsync;
    const during = vi.spyOn(tablet, "getAllAsync").mockImplementation(async (sql, params) => {
      const rows = await read.call(tablet, sql, params);
      if (!/SELECT rowid AS _place, id, title, author/.test(sql)) return rows as never;
      wasDuring = true;
      during.mockRestore();
      // The place from there comes, and the upload of the size breaks off.
      await readTo(phone, 5);
      await syncAll(phone);
      await syncOn(tablet, cutOff());
      return rows as never;
    });
    const { tables } = await attemptBackup(tablet);
    expect(wasDuring).toBe(true);
    tablet = await addDevice();
    await importBackup(tablet, JSON.stringify({ version: 1, tables }));
    await syncAll(tablet, phone, tablet);
    expect(await bookOn(tablet)).toMatchObject({ place: 5 });
    expect(await bookOn(phone)).toMatchObject({ place: 5 });
  });

  it("moves each of two rows of a book in a backup on from its own date", async () => {
    await choose(tablet, 26);
    const [newer, older] = ["2027-01-01T10:00:00.000Z", "2026-06-01T10:00:00.000Z"];
    const books = [newer, older, null, "?"].map((updated_at) => ({ id: "b", updated_at }));
    await dateNewSizes(tablet, books);
    expect(books.map((book) => book.updated_at)).toEqual([
      "2027-01-01T10:00:00.001Z",
      "2026-06-01T10:00:00.001Z",
      null,
      "?",
    ]);
  });

  it("is noted with the next sync if there was no room for it in the first", async () => {
    await tablet.runAsync("DELETE FROM sync_meta WHERE key = 'letter_sizes_noted'");
    await tablet.runAsync("UPDATE books SET font_size = 26");
    const run = tablet.runAsync;
    const full = vi.spyOn(tablet, "runAsync").mockImplementation(async (sql, params) => {
      if (String(params?.[0]).startsWith("letter_size:"))
        throw new Error("database or disk is full");
      return run.call(tablet, sql, params);
    });
    await syncAll(tablet);
    full.mockRestore();
    await syncAll(tablet, phone);
    await expectAll({ place: 0, size: 26 }, phone, tablet);
  });

  it("is the same everywhere if a place with an older one arrives late", async () => {
    await readTo(tablet, 5);
    const real = connect(server);
    let arrive = async () => {};
    const late = Object.assign(Object.create(real), {
      migrate: async (statements: Parameters<Client["migrate"]>[0]) => {
        arrive = async () => void (await real.migrate(statements));
        throw new TypeError("Network request timed out");
      },
    });
    expect(await syncOn(tablet, late)).toMatchObject({ ok: false });
    await choose(phone, 26);
    await syncAll(phone);
    const next = Object.assign(Object.create(real), {
      migrate: async (statements: Parameters<Client["migrate"]>[0]) => {
        await arrive();
        return real.migrate(statements);
      },
    });
    expect(await syncOn(tablet, next)).toMatchObject({ ok: true });
    await syncAll(phone, tablet);
    await expectAll({ place: 5, size: 26 }, phone, tablet);
  });

  it("is not taken back by an answer from a copy of the cloud that lags behind", async () => {
    const older = connect(createSyncServer(Date.now, server.serialize()));
    await choose(tablet, 26);
    await syncAll(tablet);
    await addNote(phone);
    await syncAll(phone);
    await readTo(tablet, 5);
    const turso = connect(server);
    const lagging = Object.assign(Object.create(turso), {
      execute: async (statement: { sql?: string }) =>
        (/font_size, updated_at/.test(statement.sql ?? "") ? older : turso).execute(
          statement as Parameters<Client["execute"]>[0],
        ),
    });
    expect(await syncOn(tablet, lagging, true)).toMatchObject({ ok: true });
    await syncAll(tablet, phone);
    await expectAll({ place: 5, size: 26 }, phone, tablet);
  });

  describe("is not taken back by an older answer about a book that was dated since", () => {
    /** One whose cloud has `answer` to the question for the sizes, and for that alone. */
    const asked = (answer: (ask: () => Promise<unknown>) => Promise<unknown>) => {
      const turso = connect(server);
      return Object.assign(Object.create(turso), {
        execute: (statement: { sql?: string }) => {
          const ask = () => turso.execute(statement as Parameters<Client["execute"]>[0]);
          return /font_size, updated_at/.test(statement.sql ?? "") ? answer(ask) : ask();
        },
      });
    };

    it.each([
      ["as an earlier upload arrived late", 0, () => arrivesLate()],
      [
        "as a page was turned during the upload",
        5,
        async () => {
          const turso = connect(server);
          const during = Object.assign(Object.create(turso), {
            migrate: async (statements: Parameters<Client["migrate"]>[0]) => {
              await readTo(tablet, 5);
              return turso.migrate(statements);
            },
          });
          expect(await syncOn(tablet, during)).toMatchObject({ ok: true });
        },
      ],
    ])("%s", async (_, place, upload) => {
      pass(3_600_000);
      await syncAll(phone, tablet);
      const older = connect(createSyncServer(Date.now, server.serialize()));
      await choose(tablet, 24);
      await upload();
      const sql = "SELECT id, font_size, updated_at FROM books";
      const lagging = asked(() => older.execute(sql));
      expect(await syncOn(tablet, lagging)).toMatchObject({ ok: true });
      await syncAll(tablet, phone);
      await expectAll({ place, size: 24 }, phone, tablet);
    });

    it("as another window has taken a later one meanwhile", async () => {
      await choose(tablet, 24);
      await arrivesLate();
      await syncAll(phone);
      await choose(phone, 30);
      await syncAll(phone);
      const during = asked(async (ask) => {
        const answer = await ask();
        await choose(phone, 31);
        await syncAll(phone, tablet);
        return answer;
      });
      expect(await syncOn(tablet, during)).toMatchObject({ ok: true });
      await syncAll(tablet, phone);
      await expectAll({ place: 0, size: 31 }, phone, tablet);
    });

    /** Another size and back, sent with a page that is turned during the upload. */
    const goesAndReads = async (size: number) => {
      await choose(tablet, 54);
      await choose(tablet, size);
      const turso = connect(server);
      const during = Object.assign(Object.create(turso), {
        migrate: async (statements: Parameters<Client["migrate"]>[0]) => {
          await readTo(tablet, 7);
          return turso.migrate(statements);
        },
      });
      expect(await syncOn(tablet, during)).toMatchObject({ ok: true });
    };

    it.each([
      [
        "as another window has gone to another one and back meanwhile",
        0,
        async () => {
          await choose(tablet, 54);
          await choose(tablet, 53);
          await syncAll(tablet);
        },
      ],
      ["nor if that made it unsure", 7, () => goesAndReads(53)],
    ])("%s", async (_, place, change) => {
      await choose(phone, 30);
      await syncAll(phone);
      server = createSyncServer();
      await choose(tablet, 53);
      await syncAll(tablet);
      server = createSyncServer();
      expect(await syncOn(tablet, cutOff())).toMatchObject({ ok: false });
      await syncAll(phone);
      const during = asked(async (ask) => {
        const answer = await ask();
        await change();
        return answer;
      });
      expect(await syncOn(tablet, during)).toMatchObject({ ok: true });
      await syncAll(tablet, phone, tablet);
      await expectAll({ place, size: 53 }, phone, tablet);
    });

    it.each([
      [
        "this device has gone to another one and back",
        0,
        async () => {
          await choose(tablet, 54);
          await choose(tablet, 24);
          await syncAll(tablet);
        },
      ],
      [
        "the other device has gone back to it",
        0,
        async () => {
          await choose(phone, 24);
          await syncAll(phone, tablet);
        },
      ],
      ["this device has, and is unsure anew", 7, () => goesAndReads(24)],
      [
        "this device has read on before it did",
        5,
        async () => {
          await readTo(tablet, 5);
          await choose(tablet, 54);
          await choose(tablet, 24);
          await syncAll(tablet);
        },
      ],
    ])("nor if it was unsure, and %s meanwhile", async (_, place, change) => {
      await choose(tablet, 24);
      await arrivesLate();
      await syncAll(phone);
      await choose(phone, 30);
      await syncAll(phone);
      const during = asked(async (ask) => {
        const answer = await ask();
        await change();
        return answer;
      });
      expect(await syncOn(tablet, during)).toMatchObject({ ok: true });
      await syncAll(tablet, phone, tablet);
      await expectAll({ place, size: 24 }, phone, tablet);
    });

    it("and leaves a note that another window has written meanwhile", async () => {
      await choose(tablet, 24);
      await arrivesLate();
      await syncAll(phone);
      await choose(phone, 30);
      await syncAll(phone);
      const later = new Date(Date.now() + 1000).toISOString();
      const during = asked(async (ask) => {
        const answer = await ask();
        const sql = "UPDATE sync_meta SET value = ? WHERE key = 'letter_size_unsure:b'";
        expect(await tablet.runAsync(sql, [later])).toMatchObject({ changes: 1 });
        return answer;
      });
      expect(await syncOn(tablet, during)).toMatchObject({ ok: true });
      const sql = "SELECT value FROM sync_meta WHERE key = 'letter_size_unsure:b'";
      expect(await tablet.getFirstAsync(sql)).toEqual({ value: later });
    });

    it("nor if a page was read there, and this one was unsure", async () => {
      await choose(tablet, 24);
      await arrivesLate();
      await syncAll(phone);
      await choose(phone, 30);
      await syncAll(phone);
      const during = asked(async (ask) => {
        const answer = await ask();
        await readTo(tablet, 5);
        return answer;
      });
      expect(await syncOn(tablet, during)).toMatchObject({ ok: true });
      await syncAll(tablet, phone);
      await expectAll({ place: 5, size: 30 }, phone, tablet);
    });

    it("nor if a page was read there, and this one waited for the size to go with it", async () => {
      await choose(phone, 30);
      await syncAll(phone);
      await readTo(tablet, 5);
      const during = asked(async (ask) => {
        const answer = await ask();
        // The other window sends the page with that size, and then takes the next one.
        await syncAll(tablet, phone);
        await choose(phone, 31);
        await syncAll(phone, tablet);
        return answer;
      });
      expect(await syncOn(tablet, during)).toMatchObject({ ok: true });
      await syncAll(tablet, phone);
      await expectAll({ place: 5, size: 31 }, phone, tablet);
    });
  });

  it("chosen later elsewhere stays if the cloud was lost while the one here was unsure", async () => {
    await choose(tablet, 24);
    await arrivesLate();
    await syncAll(phone);
    await choose(phone, 30);
    await syncAll(phone);
    let isCut = false;
    const turso = connect(server);
    const cut = Object.assign(Object.create(turso), {
      execute: async (statement: { sql?: string }) => {
        isCut ||= /font_size, updated_at/.test(statement.sql ?? "");
        if (isCut) throw new TypeError("Network request failed");
        return turso.execute(statement as Parameters<Client["execute"]>[0]);
      },
    });
    expect(await syncOn(tablet, cut)).toMatchObject({ ok: false });
    server = createSyncServer();
    await syncAll(phone, tablet, phone);
    await expectAll({ place: 0, size: 30 }, phone, tablet);
  });

  it("is the same everywhere if two devices fill a lost cloud, and the upload of one broke off", async () => {
    await choose(phone, 30);
    await syncAll(phone);
    server = createSyncServer();
    await choose(tablet, 53);
    await syncAll(tablet);
    // Both sizes have the same date now, and neither device has heard of the other's.
    server = createSyncServer();
    expect(await syncOn(tablet, cutOff())).toMatchObject({ ok: false });
    await syncAll(phone, tablet, phone);
    await expectAll({ place: 0, size: 30 }, phone, tablet);
    expect(await syncOnceSettled(phone, tablet)).toEqual({ books: 0, versions: 0 });
  });

  it("chosen elsewhere stays if this device had read on, and its upload to a new cloud broke off", async () => {
    await readTo(phone, 5);
    await syncAll(phone);
    await choose(tablet, 40);
    server = createSyncServer();
    expect(await syncOn(phone, cutOff())).toMatchObject({ ok: false });
    await syncAll(tablet, phone, tablet);
    await expectAll({ place: 5, size: 40 }, phone, tablet);
  });

  it("of a backup stays after an upload to a cloud that was empty", async () => {
    server = createSyncServer();
    await syncAll(phone);
    await choose(tablet, 40);
    pass();
    const { tables } = await attemptBackup(tablet);
    await importBackup(phone, JSON.stringify({ version: 1, tables }));
    await syncAll(phone, tablet);
    await expectAll({ place: 0, size: 40 }, phone, tablet);
  });

  it("survives a cloud that lost its notes too", async () => {
    const older = server.prepare("SELECT * FROM books").get() as Record<string, unknown>;
    const notes = server.prepare("SELECT * FROM sync_meta").all() as { key: string }[];
    await choose(tablet, 26);
    await syncAll(tablet);
    await readTo(tablet, 5);
    server.prepare("UPDATE books SET font_size = ?, updated_at = ?").run(22, older.updated_at);
    server.prepare("DELETE FROM sync_meta").run();
    for (const note of notes)
      server.prepare("INSERT INTO sync_meta (key, value) VALUES (@key, @value)").run(note);
    await syncAll(tablet, phone);
    await expectAll({ place: 5, size: 26 }, phone, tablet);
  });

  it("is unsure if another window dates the book just as its upload is noted", async () => {
    await choose(tablet, 24);
    await arrivesLate();
    await choose(tablet, 26);
    const query = `SELECT updated_at AS at, value AS chosenAt FROM books
      JOIN sync_meta ON key = 'letter_size:b'`;
    const { at, chosenAt } = (await tablet.getFirstAsync<{ at: string; chosenAt: string }>(query))!;
    const later = new Date(Date.parse(at) + 1000).toISOString();
    const other = Object.assign(Object.create(tablet), {
      getAllAsync: async (...args: Parameters<Db["getAllAsync"]>) => {
        const rows = await tablet.getAllAsync(...args);
        await tablet.runAsync("UPDATE books SET updated_at = ? WHERE id = 'b'", [later]);
        return rows;
      },
    });
    await noteSentSizes(other, [{ key: "b", at, chosenAt }]);
    const notes = await tablet.getAllAsync(
      "SELECT key, value FROM sync_meta WHERE key LIKE 'letter_size%:b'",
    );
    expect(notes).toEqual([{ key: "letter_size_unsure:b", value: at }]);
  });

  it("is missed by a build from before the compare, whose place stays all the same", async () => {
    const old = createTestDb();
    await oldSync(old, connect(server));
    await readTo(phone, 5);
    await syncAll(phone);
    await choose(tablet, 26);
    await syncAll(tablet);
    await oldSync(old, connect(server));
    expect(await bookOn(old)).toMatchObject({ place: 5 });
    await readTo(old, 7);
    await oldSync(old, connect(server));
    await syncAll(tablet, phone);
    for (const db of [tablet, phone]) expect(await bookOn(db)).toMatchObject({ place: 7 });
  });

  it("waits for room on a device that has none, which still sends the rest", async () => {
    await readTo(phone, 5);
    await syncAll(phone);
    await choose(tablet, 26);
    await addNote(tablet);
    type Own = Parameters<Parameters<Db["alone"]>[0]>[0];
    const withoutRoom = (db: Own): Own => ({
      ...db,
      runAsync: async () => {
        throw new Error("database or disk is full");
      },
      alone: (work) => db.alone((own) => work(withoutRoom(own))),
    });
    await syncOn(withoutRoom(tablet) as Db, connect(server), true);
    expect(server.prepare("SELECT mnemonic FROM user_kanji_notes").pluck().all()).toEqual(["cat"]);
    await syncAll(tablet, phone);
    await expectAll({ place: 5, size: 26 }, phone, tablet);
  });

  it("does not hold up a phone whose file cannot grow, which says no reason", async () => {
    const raw = createMigratedDb();
    const db = createNativeTestDb(raw);
    await setDataOwner(db, "me");
    await db.runAsync("INSERT INTO sync_meta VALUES ('unsent_changes_queued', '1')");
    await syncAll(db as Db);
    await db.runAsync("DELETE FROM sync_meta WHERE key = 'letter_sizes_noted'");
    await addNote(db as Db);
    raw.pragma(`max_page_count = ${raw.pragma("page_count", { simple: true })}`);
    raw.exec("PRAGMA count_changes = OFF");
    const fill = raw.prepare("INSERT INTO sync_meta VALUES (?, ?)");
    for (const length of [900, 200, 40, 1])
      for (let i = 0, misses = 0; misses < 5; i++)
        try {
          // Beside the key that is to be written, as each page has room of its own.
          fill.run(`letter_sizes_n${length}_${String(i).padStart(5, "0")}`, "x".repeat(length));
        } catch {
          misses++;
        }
    raw.exec("PRAGMA count_changes = ON");
    vi.spyOn(console, "error").mockImplementation(() => {});
    await syncOn(db as Db);
    expect(server.prepare("SELECT mnemonic FROM user_kanji_notes").pluck().all()).toEqual(["cat"]);
  });

  describe("and the other notes of a cloud", () => {
    const NOTES = [
      "letter_size:b",
      "letter_sizes_noted",
      "built_in_versions:l",
      "built_in_known:l",
      "built_in_settings_had",
    ];
    const left = async (db: Db) => {
      const rows = await db.getAllAsync<{ key: string }>("SELECT key FROM sync_meta");
      return NOTES.filter((note) => rows.some(({ key }) => key === note));
    };
    beforeEach(async () => {
      for (const note of NOTES)
        await tablet.runAsync("INSERT OR REPLACE INTO sync_meta VALUES (?, '{}')", [note]);
    });

    it("stays alone when data without an owner begins with the cloud of an account", async () => {
      await tablet.runAsync("DELETE FROM sync_meta WHERE key = 'data_owner'");
      await setDataOwner(tablet, "me");
      expect(await left(tablet)).toEqual(["letter_size:b"]);
    });

    it("goes with the book in a hard sync, which keeps those of the lists it keeps", async () => {
      await resetLocalUserData(tablet);
      expect(await left(tablet)).toEqual([
        "built_in_versions:l",
        "built_in_known:l",
        "built_in_settings_had",
      ]);
    });

    it("goes with all others when the data is given to another account", async () => {
      await changeDataOwner(tablet, "another", wipeAccountData);
      expect(await left(tablet)).toEqual([]);
    });
  });

  it("costs no question to the cloud while only this device has sent something", async () => {
    await readTo(tablet, 5);
    await syncAll(tablet);
    await choose(tablet, 26);
    const turso = connect(server);
    const execute = vi.spyOn(turso, "execute");
    expect(await syncOn(tablet, turso)).toMatchObject({ ok: true });
    const asked = execute.mock.calls.map(([statement]) => JSON.stringify(statement));
    expect(asked.filter((sql) => /font_size/.test(sql))).toEqual([]);
  });
});
