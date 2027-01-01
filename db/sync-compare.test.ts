/**
 * A compare looks at every row, so whatever a device or the server lacks on
 * purpose has to be known to it. These run the app's own code that removes rows.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type Database from "better-sqlite3";
import { type Client, type InStatement, LibsqlError } from "@libsql/client/web";
import type * as SQLite from "expo-sqlite";
import { connect, createSyncServer } from "@/test/sync-server";
import { createTestDb, withStatements } from "@/test/test-db";
import { importArticle } from "@/lib/article-import";
import { importBackup } from "@/lib/data-backup";
import { logSessionSummary } from "@/lib/practice-logger";
import { capUnsaved, setBookSaved } from "@/lib/saved-books";
import {
  seedDefaultBookIfNeeded,
  seedDefaultListsIfNeeded,
  UNTOUCHED_DATE,
} from "@/lib/seed-default-lists";
import {
  cleanupOrphanedSmartLists,
  getOrCreateSmartList,
  insertEphemeralList,
} from "@/lib/smart-review";
import { getUserDrizzle } from "./drizzle";
import { compare } from "./sync-compare";
import { noteClockSetBack, REFUSED_KEY, sync } from "./sync-engine";
import {
  COMPARED_AT_KEY,
  COMPARED_VERSION_KEY,
  DATA_OWNER_KEY,
  LAST_SEEN_PUSH_VERSION_KEY,
  ROWS_OF,
  STORED_KEY,
} from "./sync-local";
import {
  DATA_CATEGORIES,
  deleteSelectedData,
  MUTABLE_TABLES,
  resetLocalUserData,
} from "./sync-helpers";
import { noteRemovedBooks } from "./unsent-changes";
import type { WrappedUserDb } from "./user-db";
import { USER_DB_MIGRATIONS } from "./user-migrations";

vi.mock("@/db/data-owner", () => ({ requireOwner: async () => {} }));

type TestDb = ReturnType<typeof createTestDb>;
type Row = Record<string, unknown>;

let server: Database.Database;
let a: TestDb;
let b: TestDb;
const pass = (ms: number) => vi.setSystemTime(Date.now() + ms);
const now = () => new Date().toISOString();

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2027, 0, 1) });
  for (const level of ["log", "warn", "error"] as const)
    vi.spyOn(console, level).mockImplementation(() => {});
  server = createSyncServer();
  [a, b] = [createTestDb(), createTestDb()];
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const db of [a, b, server]) db.close();
});

/** As SyncProvider does it, when the user asks for a sync. */
async function syncOn(db: TestDb) {
  pass(1000);
  const turso = connect(server);
  await noteRemovedBooks(db, turso);
  const onPullApplied = () => noteRemovedBooks(db, turso);
  expect(await sync(db, turso, { userId: "me", onPullApplied })).toMatchObject({ ok: true });
  pass(1000);
}

const ids = async (db: TestDb, from: string) =>
  (await db.getAllAsync<{ id: string }>(`SELECT id FROM ${from} ORDER BY id`)).map((r) => r.id);
const serverIds = (from: string) =>
  (server.prepare(`SELECT id FROM ${from} ORDER BY id`).all() as { id: string }[]).map((r) => r.id);

/** Another device changes something, and both sync until neither has any news. */
async function compareAfterNews() {
  // All rows, as once a week.
  for (const db of [a, b])
    await db.runAsync("DELETE FROM sync_meta WHERE key = 'compared_whole_at'");
  await b.runAsync(
    `INSERT INTO user_kanji_notes (literal, mnemonic, updated_at) VALUES ('水', 'm', ?)
     ON CONFLICT(literal) DO UPDATE SET updated_at = excluded.updated_at`,
    [now()],
  );
  for (const db of [b, a, b, a]) await syncOn(db);
}

/** Both sides hold the same, as far as a compare is concerned. */
async function expectNoDifference(db: TestDb) {
  const { pull, push } = await compare(db, connect(server));
  expect([...pull, ...push]).toEqual([]);
}

async function createList(db: TestDb, id: string, isDefault = 0) {
  await db.runAsync(
    "INSERT INTO lists (id, name, is_default, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
    [id, id, isDefault, now(), now()],
  );
}
async function createEntry(db: TestDb, id: string, listId: string) {
  await db.runAsync(
    "INSERT INTO list_entries (id, list_id, entry_id, added_at, updated_at) VALUES (?, ?, 1, ?, ?)",
    [id, listId, now(), now()],
  );
}
async function createCard(db: TestDb, id: string, listId: string) {
  await db.runAsync(
    `INSERT INTO srs_cards (id, entry_id, list_id, due, stability, difficulty, elapsed_days,
       scheduled_days, reps, lapses, state, created_at, updated_at)
     VALUES (?, 1, ?, ?, 0, 0, 0, 0, 0, 0, 0, ?, ?)`,
    [id, listId, now(), now(), now()],
  );
}
async function createBook(db: TestDb, id: string, saved: 0 | 1, source = "aozora") {
  await db.runAsync(
    `INSERT INTO books (id, title, author, source, raw_content, saved, created_at, updated_at)
     VALUES (?, ?, '', ?, 'text', ?, ?, ?)`,
    [id, id, source, saved, now(), now()],
  );
  pass(1000);
}
const logSession = (db: TestDb, sessionId: string) =>
  logSessionSummary(getUserDrizzle(db), {
    sessionId,
    listId: "l",
    practiceMode: "flashcard",
    startedAt: now(),
    durationMs: 0,
    totalItems: 1,
    correctCount: 1,
  });

describe("rows of one day that are not the same rows", () => {
  /** Notes by key and time of day, on this device and on the server. */
  async function differing(here: [string, string][], there: [string, string][]) {
    await syncOn(a);
    const insert =
      "INSERT INTO user_kanji_notes (literal, mnemonic, updated_at) VALUES (?, 'm', ?)";
    for (const [key, time] of here) await a.runAsync(insert, [key, `2027-01-01T${time}Z`]);
    for (const [key, time] of there) server.prepare(insert).run(key, `2027-01-01T${time}Z`);
    const { pull, push } = await compare(a, connect(server));
    return [push.get("user_kanji_notes")?.sort(), pull.get("user_kanji_notes")?.sort()];
  }

  it("are found though their times add up to the same", async () => {
    const here: [string, string][] = [
      ["1-zzzz", "00:00:10.000"],
      ["3-zzzz", "00:00:14.400"],
    ];
    const there: [string, string][] = [
      ["2-zzzz", "00:00:12.200"],
      ["4-zzzz", "00:00:12.200"],
    ];
    expect(await differing(here, there)).toEqual([
      ["1-zzzz", "3-zzzz"],
      ["2-zzzz", "4-zzzz"],
    ]);
  });

  it("are found though their times are the same", async () => {
    expect(await differing([["1azz", "00:00:10.000"]], [["1bzz", "00:00:10.000"]])).toEqual([
      ["1azz"],
      ["1bzz"],
    ]);
  });

  it("are found though the times of two have changed places", async () => {
    const at = ["00:00:10.000", "00:00:12.000"];
    const [here, there] = [at, [...at].reverse()].map((times) =>
      ["x", "y"].map((key, i): [string, string] => [key, times[i]]),
    );
    expect(await differing(here, there)).toEqual([["y"], ["x"]]);
  });

  it.each(["00:00:00.000", "12:34:56.789"])(
    "are found at %s though their keys add up to the same",
    async (at) => {
      const [here, there] = ["丈下", "三上"].map((keys) =>
        [...keys].map((key): [string, string] => [key, at]),
      );
      expect(await differing(here, there)).toEqual([
        ["丈", "下"],
        ["三", "上"],
      ]);
    },
  );

  it("are found though they are the same node of two course units", async () => {
    const at = "00:00:10.000";
    expect(await differing([["rtk:12:10", at]], [["rtk:22:10", at]])).toEqual([
      ["rtk:12:10"],
      ["rtk:22:10"],
    ]);
  });

  it("reach the server after a backup is restored", async () => {
    const restore = (early: string, late: string, last: string) => {
      const notes = [...early, ...late].map((literal, i) => {
        const updated_at = `2026-0${i < 2 ? 2 : last}-02T00:00:00.000Z`;
        return { literal, mnemonic: updated_at, updated_at, deleted_at: null };
      });
      return importBackup(a, JSON.stringify({ version: 1, tables: { user_kanji_notes: notes } }));
    };
    await restore("三上", "丈下", "1");
    await syncOn(a);
    pass(120_000);
    await restore("丈下", "三上", "3");
    await syncOn(a);
    const all = "SELECT literal, mnemonic, updated_at FROM user_kanji_notes ORDER BY literal";
    expect(server.prepare(all).all()).toEqual(await a.getAllAsync(all));
  });
});

describe("rows that earlier builds left behind", () => {
  it("reach the server with one compare after the update, also from the only device", async () => {
    await a.runAsync(
      "INSERT INTO user_kanji_notes (literal, mnemonic, updated_at) VALUES (?, ?, ?)",
      ["丈", "new", now()],
    );
    pass(600_000);
    await syncOn(a);
    server.exec(
      "UPDATE user_kanji_notes SET mnemonic = 'old', updated_at = '2026-01-01T00:00:00.000Z'",
    );
    // The mark of those builds, which says that nothing differs.
    await a.runAsync("DELETE FROM sync_meta WHERE key = ?", [COMPARED_VERSION_KEY]);
    await a.runAsync(
      "INSERT INTO sync_meta (key, value) SELECT 'compared_version', value FROM sync_meta WHERE key = ?",
      [LAST_SEEN_PUSH_VERSION_KEY],
    );
    vi.mocked(console.log).mockClear();
    for (let time = 0; time < 3; time++) await syncOn(a);
    expect(server.prepare("SELECT mnemonic FROM user_kanji_notes").all()).toEqual([
      { mnemonic: "new" },
    ]);
    const said = vi.mocked(console.log).mock.calls.join("\n");
    expect(said.match(/ms compared at/g)).toHaveLength(1);
    expect(said.match(/ms no compare at/g)).toHaveLength(2);
  });
});

describe("a server that refuses writes", () => {
  const MINUTE = 60_000;
  let refuses: boolean;
  let compares: number;
  let app: Client;
  /** The app's connection, which it keeps until it is closed. */
  function open(): Client {
    const turso = connect(server);
    const { batch, migrate } = turso;
    turso.batch = (statements, mode) => {
      // Of everything, or only of the rows that were uploaded since.
      const text = JSON.stringify(statements);
      if (/SUM\(/.test(text) || / AS pk, .*json_each/.test(text)) compares++;
      return batch(statements, mode);
    };
    turso.migrate = async (statements) => {
      if (refuses) throw new LibsqlError("database or disk is full", "SQLITE_FULL");
      return migrate(statements);
    };
    return turso;
  }
  /** As SyncProvider does it. */
  const trySync = async (background = true, db: WrappedUserDb = a) => {
    await noteClockSetBack(db, app);
    const { ok } = await sync(db, app, { userId: "me", background });
    pass(MINUTE / 2);
    return ok;
  };
  /** This device while it has no room for anything more. */
  const full = () =>
    withStatements(a, () => ({
      runAsync: async () => {
        throw new Error("database or disk is full");
      },
    }));
  const note = (db: TestDb, literal: string, mnemonic: string) =>
    db.runAsync(
      `INSERT INTO user_kanji_notes (literal, mnemonic, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(literal) DO UPDATE SET mnemonic = excluded.mnemonic, updated_at = excluded.updated_at`,
      [literal, mnemonic, now()],
    );
  const file = (notes: Record<string, string>) => {
    const user_kanji_notes = Object.entries(notes).map(([literal, mnemonic], i) => {
      const updated_at = `2026-05-0${i + 1}T10:00:00.000Z`;
      return { literal, mnemonic, updated_at, deleted_at: null };
    });
    return JSON.stringify({ version: 1, tables: { user_kanji_notes } });
  };
  const NOTES = "SELECT literal, mnemonic, updated_at FROM user_kanji_notes ORDER BY literal";
  const expectSame = async () =>
    expect(server.prepare(NOTES).all()).toEqual(await a.getAllAsync(NOTES));

  /** Rows that only a compare finds, which is due then. */
  const dateBack = async (db: TestDb, table: string) => {
    await db.runAsync(`UPDATE ${table} SET updated_at = '2026-06-01T00:00:00.000Z'`);
    await db.runAsync("DELETE FROM sync_meta WHERE key = ?", [COMPARED_VERSION_KEY]);
  };
  /** Direction, table and key of each row that is noted as refused. */
  const refusedRows = async () => {
    const query = "SELECT value FROM sync_meta WHERE key = ?";
    const noted = await a.getFirstAsync<{ value: string }>(query, [REFUSED_KEY]);
    return (JSON.parse(noted?.value ?? "[]") as string[]).map((row) => row.split(" ", 3));
  };

  /** Why a compare is due, each with a row that only a compare finds. */
  const reasons = {
    "an update": async () => {
      server.exec(
        "UPDATE user_kanji_notes SET mnemonic = 'old', updated_at = '2026-01-01' WHERE literal = '一'",
      );
      await a.runAsync("DELETE FROM sync_meta WHERE key = ?", [COMPARED_VERSION_KEY]);
    },
    "a restored backup": async () => {
      await importBackup(a, file({ 三: "restored", 四: "restored" }));
    },
    "news from another device": async () => {
      server.exec(
        "UPDATE user_kanji_notes SET mnemonic = 'old', updated_at = '2026-01-01' WHERE literal = '一'",
      );
      await note(b, "五", "theirs");
      await syncOn(b);
      // As one of its rows.
      server.exec(
        `UPDATE sync_meta SET value = json_insert(value, '$.rows.user_kanji_notes[#]', '一')
         WHERE key = (SELECT MAX(key) FROM sync_meta WHERE key LIKE 'changed_rows:%')`,
      );
    },
  };

  beforeEach(async () => {
    [refuses, compares, app] = [false, 0, open()];
    for (const literal of "一二") await note(a, literal, "first");
    expect(await trySync()).toBe(true);
    await syncOn(b);
    pass(20 * MINUTE);
    compares = 0;
  });

  describe.each(Object.keys(reasons) as (keyof typeof reasons)[])("after %s", (reason) => {
    beforeEach(async () => {
      await reasons[reason]();
      refuses = true;
      for (let i = 0; i < 19; i++) {
        // The second is edited just after the compare, and never again.
        await note(a, i === 1 ? "二" : "六七八九十"[i % 5], `edit ${i}`);
        expect(await trySync()).toBe(false);
      }
    });

    it("is asked to compare once in ten minutes, and gets all once it accepts", async () => {
      expect(compares).toBe(1);
      refuses = false;
      expect(await trySync()).toBe(true);
      expect(compares).toBe(1);
      await expectSame();
    });

    it("is asked again after ten minutes, and no sooner", async () => {
      for (let i = 0; i < 40; i++) expect(await trySync()).toBe(false);
      expect(compares).toBe(3);
    });

    it("gets all from an app that was closed in between", async () => {
      app = open();
      refuses = false;
      expect(await trySync(false)).toBe(true);
      expect(compares).toBe(2);
      await expectSame();
    });

    it("is compared with each time the user asks", async () => {
      for (let i = 0; i < 3; i++) await trySync(false);
      expect(compares).toBe(4);
    });

    it("gets what a backup brings that is restored meanwhile", async () => {
      await importBackup(a, file({ 百: "late", 千: "late" }));
      refuses = false;
      expect(await trySync()).toBe(true);
      expect(compares).toBe(2);
      await expectSame();
    });

    it("gives back everything it has after a hard sync", async () => {
      await resetLocalUserData(a);
      refuses = false;
      expect(await trySync()).toBe(true);
      await expectSame();
    });
  });

  it("goes on with what it has to give after a download that was cut off", async () => {
    await reasons["news from another device"]();
    const { execute } = app;
    app.execute = async (statement: InStatement) => {
      if (/FROM user_kanji_notes WHERE literal IN/.test(JSON.stringify(statement)))
        throw new Error("Network request failed");
      return execute(statement);
    };
    expect(await trySync()).toBe(false);
    app.execute = execute;
    expect(await trySync()).toBe(true);
    expect(compares).toBe(1);
    await expectSame();
  });

  it.each([1, 25])("records, over failed tries, the %i rows refused by this device", async (n) => {
    for (let i = 0; i < n; i++) await createList(b, `theirs-${i}`);
    await syncOn(b);
    await a.runAsync(
      "CREATE TRIGGER no_lists BEFORE INSERT ON lists BEGIN SELECT RAISE(ABORT, 'constraint'); END",
    );
    refuses = true;
    for (let i = 0; i < 3; i++) {
      await note(a, "六", `edit ${i}`);
      expect(await trySync()).toBe(false);
    }
    refuses = false;
    // Past a number of them the user is told, once what this device has is sent.
    expect(await trySync()).toBe(n === 1);
    expect(compares).toBe(1);
    expect(
      server.prepare("SELECT mnemonic FROM user_kanji_notes WHERE literal = '六'").all(),
    ).toEqual([{ mnemonic: "edit 2" }]);
    expect((await refusedRows()).sort()).toEqual(
      Array.from({ length: n }, (_, i) => ["pull", "lists", `theirs-${i}`]).sort(),
    );
  });

  it("gets an edit made just after the compare though a clock that was fast was set right", async () => {
    pass(8 * MINUTE);
    await note(a, "一", "by the fast clock");
    expect(await trySync()).toBe(true);
    pass(-8 * MINUTE);
    await note(b, "五", "theirs");
    await syncOn(b);
    refuses = true;
    await note(a, "七", "before the compare");
    expect(await trySync()).toBe(false);
    await note(a, "六", "after it");
    for (let i = 0; i < 17; i++) expect(await trySync()).toBe(false);
    refuses = false;
    for (let i = 0; i < 2; i++) expect(await trySync()).toBe(true);
    await expectSame();
  });

  describe("gets what was edited after a clock that was fast was set right", () => {
    beforeEach(async () => {
      pass(8 * MINUTE);
      expect(await trySync()).toBe(true);
      pass(-8 * MINUTE);
      compares = 0;
    });

    it("if a sync could only be tried before it caught up", async () => {
      await note(a, "六", "edited");
      refuses = true;
      expect(await trySync()).toBe(false);
      pass(20 * MINUTE);
      refuses = false;
      expect(await trySync()).toBe(true);
      await expectSame();
    });

    it("and compares once in ten minutes while the server refuses writes", async () => {
      refuses = true;
      for (let i = 0; i < 15; i++) {
        await note(a, "六七八"[i % 3], `edit ${i}`);
        expect(await trySync()).toBe(false);
      }
      expect(compares).toBe(1);
      refuses = false;
      expect(await trySync()).toBe(true);
      await expectSame();
    });

    it("on a device that is full itself, which compares once", async () => {
      await note(a, "六", "edited");
      for (let i = 0; i < 10; i++) expect(await trySync(true, full())).toBe(false);
      expect(compares).toBe(1);
      await expectSame();
    });

    it("and does not compare again once it got through", async () => {
      for (let i = 0; i < 5; i++) {
        await note(a, "六", `edit ${i}`);
        expect(await trySync()).toBe(true);
        await expectSame();
      }
      expect(compares).toBe(1);
    });
  });

  it.each(Object.keys(reasons) as (keyof typeof reasons)[])(
    "gets an edit made offline once the clock was set back after the compare for %s",
    async (reason) => {
      await reasons[reason]();
      refuses = true;
      expect(await trySync()).toBe(false);
      pass(-30 * MINUTE);
      await note(a, "六", "edited");
      const { execute } = app;
      app.execute = async () => {
        throw new Error("Network request failed");
      };
      expect(await trySync()).toBe(false);
      app.execute = execute;
      pass(34 * MINUTE);
      refuses = false;
      expect(await trySync()).toBe(true);
      await expectSame();
    },
  );

  describe("goes on where it was cut off", () => {
    const many = (n: number) =>
      Array.from({ length: n }, (_, i) => String.fromCharCode(0x5000 + i));

    it("with a download", async () => {
      for (const literal of many(3500)) await note(b, literal, "theirs");
      await dateBack(b, "user_kanji_notes");
      await syncOn(b);
      const { execute } = app;
      let [pages, fetched] = [0, 0];
      app.execute = async (statement: InStatement) => {
        const { sql, args } = statement as { sql: string; args: unknown[] };
        if (/FROM user_kanji_notes WHERE literal IN/.test(sql)) {
          if (++pages % 2 === 0) throw new Error("Network request failed");
          fetched += args.length;
        }
        return execute(statement);
      };
      for (let i = 0; i < 3; i++) expect(await trySync()).toBe(false);
      expect(await trySync()).toBe(true);
      expect([compares, fetched]).toEqual([1, 3500]);
      await expectSame();
    });

    it("with an upload", async () => {
      await importBackup(a, file(Object.fromEntries(many(9).map((key) => [key, "restored"]))));
      for (const literal of many(1700)) await note(a, literal, "mine");
      await dateBack(a, "user_kanji_notes");
      const { migrate } = app;
      let [batches, sent] = [0, 0];
      app.migrate = async (statements) => {
        if (++batches % 2 === 0) throw new Error("Network request failed");
        sent += statements.filter((s) => /user_kanji_notes/.test(JSON.stringify(s))).length;
        return migrate(statements);
      };
      for (let i = 0; i < 3; i++) expect(await trySync()).toBe(false);
      expect(await trySync()).toBe(true);
      expect(compares).toBe(1);
      expect(sent).toBeLessThan(1710);
      await expectSame();
    });
  });

  it("gets a word that was made one of two while it refused them", async () => {
    await createList(a, "mine");
    expect(await trySync()).toBe(true);
    await syncOn(b);
    for (const [db, id] of [
      [a, "one"],
      [b, "two"],
    ] as const) {
      await createEntry(db, id, "mine");
      await dateBack(db, "list_entries");
    }
    await syncOn(b);
    pass(20 * MINUTE);
    refuses = true;
    for (let i = 0; i < 19; i++) expect(await trySync()).toBe(false);
    refuses = false;
    expect(await trySync()).toBe(true);
    const live = "SELECT id, updated_at FROM list_entries WHERE deleted_at IS NULL ORDER BY id";
    expect(await a.getAllAsync(live)).toHaveLength(1);
    expect(server.prepare(live).all()).toEqual(await a.getAllAsync(live));
  });

  it("gets a row it once refused for itself, and that is no longer noted", async () => {
    server.exec("CREATE TRIGGER no_lists BEFORE INSERT ON lists BEGIN SELECT RAISE(IGNORE); END");
    await createList(a, "mine");
    expect(await trySync()).toBe(true);
    expect(await refusedRows()).toEqual([["push", "lists", "mine"]]);
    await reasons["an update"]();
    refuses = true;
    expect(await trySync()).toBe(false);
    server.exec("DROP TRIGGER no_lists");
    refuses = false;
    expect(await trySync()).toBe(true);
    expect(serverIds("lists")).toEqual(["mine"]);
    expect(await refusedRows()).toEqual([]);
  });

  it("is not compared with at every try of a device that is full itself", async () => {
    await reasons["news from another device"]();
    for (let i = 0; i < 19; i++) expect(await trySync(true, full())).toBe(false);
    expect(compares).toBe(1);
    expect(await trySync()).toBe(true);
    await expectSame();
  });

  describe("and a device that is full and has no date of a compare", () => {
    const forget = (...keys: string[]) =>
      a.runAsync(`DELETE FROM sync_meta WHERE key IN (${keys.map(() => "?")})`, keys);
    const missing = {
      "since an update": () => forget(COMPARED_AT_KEY, COMPARED_VERSION_KEY),
      "since an update, nor stored anything whole yet": () =>
        forget(COMPARED_AT_KEY, COMPARED_VERSION_KEY, STORED_KEY),
      "since a restore": () => importBackup(a, file({ 三: "restored", 四: "restored" })),
    };

    it.each(Object.entries(missing))("is not compared with at every try %s", async (_, lose) => {
      await lose();
      for (let i = 0; i < 19; i++) expect(await trySync(true, full())).toBe(false);
      expect(compares).toBe(1);
      await expectSame();
      expect(await trySync()).toBe(true);
      await expectSame();
    });

    it.each(Object.entries(missing))("gets what is restored after that %s", async (_, lose) => {
      await lose();
      expect(await trySync(true, full())).toBe(false);
      await importBackup(a, file({ 百: "late", 千: "late" }));
      expect(await trySync(true, full())).toBe(false);
      expect(compares).toBe(2);
      await expectSame();
    });

    it.each(Object.entries(missing))(
      "gets an edit made once there was room and the clock was set back %s",
      async (_, lose) => {
        await lose();
        expect(await trySync(true, full())).toBe(false);
        pass(-30 * MINUTE);
        await note(a, "六", "edited");
        const { execute } = app;
        app.execute = async () => {
          throw new Error("Network request failed");
        };
        expect(await trySync()).toBe(false);
        app.execute = execute;
        pass(34 * MINUTE);
        expect(await trySync()).toBe(true);
        await expectSame();
      },
    );

    it.each(Object.entries(missing))("gives all back after a hard sync %s", async (_, lose) => {
      await lose();
      expect(await trySync(true, full())).toBe(false);
      await resetLocalUserData(a);
      expect(await trySync()).toBe(true);
      await expectSame();
      expect(await ids(a, "(SELECT literal AS id FROM user_kanji_notes)")).toContain("一");
    });
  });

  it("still gets what a device without room for a note of it has", async () => {
    await reasons["an update"]();
    const full = withStatements(a, (db) => ({
      runAsync: async (sql, params) => {
        if (params?.[0] === COMPARED_AT_KEY) throw new Error("database or disk is full");
        return db.runAsync(sql, params);
      },
    }));
    expect((await sync(full, app, { userId: "me", background: true })).ok).toBe(true);
    await expectSame();
  });

  it("is compared with again if another device pushed meanwhile", async () => {
    await reasons["an update"]();
    refuses = true;
    expect(await trySync()).toBe(false);
    refuses = false;
    await note(b, "五", "theirs");
    await syncOn(b);
    await note(a, "六", "mine");
    expect(await trySync()).toBe(true);
    expect(await trySync()).toBe(true);
    expect(compares).toBe(2);
    await expectSame();
  });
});

describe("books dropped to make room", () => {
  const names = (n: number) =>
    Array.from({ length: n }, (_, i) => `b${String(i).padStart(2, "0")}`);

  /** Twelve books of `source` that were in the library and were taken out of it. */
  async function removedBooks(source: string) {
    for (const id of names(12)) await createBook(a, id, 1, source);
    await syncOn(a);
    await syncOn(b);
    for (const id of names(12)) await setBookSaved(a, id, 0);
    await syncOn(a);
    expect(serverIds("books WHERE saved = 0")).toHaveLength(12);
  }

  it.each([
    ["the cap on unsaved books", "aozora", () => capUnsaved(a, "books"), 10],
    [
      "a new article",
      "article",
      () =>
        importArticle(a, {
          title: "new",
          content: "c",
          url: "https://example.com/new",
        } as never),
      9,
    ],
  ])("do not come back, dropped for %s", async (_, source, drop, left) => {
    await removedBooks(source);
    await drop();
    const kept = await ids(a, "books WHERE id LIKE 'b%'");
    expect(kept).toHaveLength(left);
    await compareAfterNews();
    expect(await ids(a, "books WHERE id LIKE 'b%'")).toEqual(kept);
    await expectNoDifference(a);
  });

  it("come back once another device puts them in its library again", async () => {
    await removedBooks("aozora");
    await capUnsaved(a, "books");
    await syncOn(b);
    await setBookSaved(b, "b00", 1);
    await compareAfterNews();
    expect(await ids(a, "books WHERE saved = 1")).toEqual(["b00"]);
  });

  it("were never sent if they were only previews", async () => {
    await syncOn(a);
    for (const id of names(12)) await createBook(a, id, 0);
    await compareAfterNews();
    await capUnsaved(a, "books");
    await compareAfterNews();
    expect(serverIds("books")).toEqual([]);
    expect(await ids(a, "books")).toHaveLength(10);
    await expectNoDifference(a);
  });
});

describe("lists that stay on the device", () => {
  const dictionary = {
    getAllAsync: async (sql: string, [level]: number[]) =>
      level !== 5 ? [] : /FROM entries/.test(sql) ? [{ id: 1 }, { id: 2 }] : [{ literal: "人" }],
    getFirstAsync: async () => ({}),
  } as unknown as SQLite.SQLiteDatabase;

  it("are not sent, or missed, when the built-in ones are made anew", async () => {
    await seedDefaultListsIfNeeded(a, dictionary);
    const builtIn = await ids(a, "lists");
    await createCard(a, "card", "default-jlpt-n5-words");
    await syncOn(a);
    await syncOn(b);

    await a.runAsync("DELETE FROM app_flags");
    await seedDefaultListsIfNeeded(a, dictionary);
    const entriesAnew = await ids(a, "list_entries");
    // Only the words of the list are replaced, so the card keeps its place in it.
    expect(await ids(a, "srs_cards WHERE list_id = 'default-jlpt-n5-words'")).toEqual(["card"]);
    await compareAfterNews();
    expect(await ids(a, "lists")).toEqual(builtIn);
    expect(await ids(a, "list_entries")).toEqual(entriesAnew);
    expect(serverIds("lists")).toEqual([]);
    expect(serverIds("list_entries")).toEqual([]);
    expect(await ids(a, "srs_cards WHERE list_id = 'default-jlpt-n5-words'")).toEqual(["card"]);
    await expectNoDifference(a);
  });

  it("are not sent when a smart review is made, made again and cleaned up", async () => {
    await createList(a, "l");
    await createEntry(a, "e", "l");
    await a.runAsync(
      "INSERT INTO review_marks (id, entry_id, list_id, marked_at) VALUES ('m', 1, 'l', ?)",
      [now()],
    );
    await syncOn(a);
    const all = async () =>
      (await Promise.all(["lists", "list_entries", "srs_cards"].map((t) => ids(a, t)))).flat();
    const plain = await all();
    for (let i = 0; i < 2; i++)
      await getOrCreateSmartList(a, { id: "l", name: "l" } as never, 7, 4);
    expect((await all()).length).toBeGreaterThan(plain.length);
    await compareAfterNews();
    expect(["lists", "list_entries", "srs_cards"].flatMap(serverIds)).toEqual(plain);

    await a.runAsync("UPDATE lists SET updated_at = '2020' WHERE id LIKE '\\_smart%' ESCAPE '\\'");
    await cleanupOrphanedSmartLists(a);
    await compareAfterNews();
    expect(await all()).toEqual(plain);
    expect(["lists", "list_entries", "srs_cards"].flatMap(serverIds)).toEqual(plain);
    await expectNoDifference(a);
  });

  it("are not sent when marked words are reviewed and their list is dropped", async () => {
    await insertEphemeralList(a, "_marked_1", "Marked", undefined, now());
    await createEntry(a, "e", "_marked_1");
    await createCard(a, "c", "_marked_1");
    await compareAfterNews();
    // Both user providers, once it is a day old. Its card stays, without a list.
    await a.runAsync("DELETE FROM lists WHERE id LIKE '_marked_%'");
    await compareAfterNews();
    expect(["lists", "list_entries", "srs_cards"].flatMap(serverIds)).toEqual([]);
    expect(await ids(a, "lists")).toEqual([]);
    await expectNoDifference(a);
  });
});

describe("rows held here that do not take part", () => {
  it("include the starter book until it is opened", async () => {
    await seedDefaultBookIfNeeded(a);
    await compareAfterNews();
    expect(serverIds("books")).toEqual([]);
    await expectNoDifference(a);
  });

  it("include a card dated 1970 until it is studied, in a list of any kind", async () => {
    await createList(a, "own");
    await createList(a, "default-l", 1);
    for (const list of ["own", "default-l"]) await createCard(a, `in-${list}`, list);
    await a.runAsync("UPDATE srs_cards SET updated_at = ?", [UNTOUCHED_DATE]);
    await compareAfterNews();
    expect(serverIds("srs_cards")).toEqual([]);
    await expectNoDifference(a);
    // Restored by an old build, say: with progress it is the learner's own.
    await a.runAsync("UPDATE srs_cards SET state = 2 WHERE id = 'in-own'");
    await compareAfterNews();
    expect(serverIds("srs_cards")).toEqual(["in-own"]);
    await a.runAsync("UPDATE srs_cards SET reps = 1, updated_at = ?", [now()]);
    await syncOn(a);
    expect(serverIds("srs_cards")).toEqual(["in-default-l", "in-own"]);
  });

  it("are neither sent nor asked for if the server has an older version", async () => {
    await createList(a, "l");
    await createCard(a, "c", "l");
    await syncOn(a);
    await a.runAsync("UPDATE srs_cards SET list_id = NULL, updated_at = ?", [now()]);
    await expectNoDifference(a);
    await compareAfterNews();
    expect(serverIds("srs_cards WHERE list_id = 'l'")).toEqual(["c"]);
  });
});

describe("rows removed by a migration", () => {
  const position = (sql: RegExp) => USER_DB_MIGRATIONS.findIndex((s) => sql.test(s));

  it("are all known to these tests", () => {
    expect(USER_DB_MIGRATIONS.filter((sql) => /^\s*DELETE/i.test(sql))).toEqual([
      expect.stringMatching(/^DELETE FROM srs_cards .*is_default = 1 AND id NOT LIKE 'default-%'/),
      "DELETE FROM lists WHERE is_default = 1 AND id NOT LIKE 'default-%'",
      expect.stringContaining("DELETE FROM app_flags"),
      "DELETE FROM list_entries WHERE list_id NOT IN (SELECT id FROM lists)",
    ]);
  });

  it("were never on a server if they went before there was sync", () => {
    expect(position(/DELETE FROM lists/)).toBeLessThan(position(/TABLE IF NOT EXISTS sync_meta/));
  });

  it("do not come back as entries of a list that is gone", async () => {
    await syncOn(a);
    server.pragma("foreign_keys = OFF");
    server.exec(
      "INSERT INTO list_entries (id, list_id, entry_id, added_at, updated_at) VALUES ('e', 'gone', 1, '2026', '2026')",
    );
    await compareAfterNews();
    expect(await ids(a, "list_entries")).toEqual([]);
    await expectNoDifference(a);
  });
});

describe("Delete Data", () => {
  const live = async (db: TestDb) => {
    const found: string[] = [];
    for (const { name } of MUTABLE_TABLES)
      if (await db.getFirstAsync(`SELECT 1 FROM ${name} WHERE deleted_at IS NULL`))
        found.push(name);
    if (await db.getFirstAsync("SELECT 1 FROM practice_sessions")) found.push("practice_sessions");
    return found;
  };
  const onServer = () => {
    const db = { getFirstAsync: async (sql: string) => server.prepare(sql).get() };
    return live(db as unknown as TestDb);
  };

  /** One row in every table, on both devices, which are of one account as any that sync. */
  async function fill() {
    for (const device of [a, b])
      for (const key of [DATA_OWNER_KEY, ROWS_OF])
        await device.runAsync("INSERT INTO sync_meta (key, value) VALUES (?, 'me')", [key]);
    await createList(a, "l");
    await createEntry(a, "e", "l");
    await createCard(a, "c", "l");
    await createBook(a, "b", 1);
    await logSession(a, "s");
    for (const [table, columns, values] of [
      ["user_kanji_notes", "literal, mnemonic, updated_at", "'火', 'm', ?"],
      [
        "furigana_pins",
        "id, book_id, surface, reading, created_at, updated_at",
        "'p', 'b', '火', 'ひ', '', ?",
      ],
      [
        "confusion_pairs",
        "id, entry_id_a, entry_id_b, confusion_type, confusion_count, last_confused_at, created_at, updated_at",
        "'q', 1, 2, 'meaning', 1, '', '', ?",
      ],
      ["course_progress", "id, course, unit, node, crown, updated_at", "'r', 'rtk', 1, 1, 1, ?"],
      ["built_in_lists", "id, place, updated_at", "'default-jlpt-n5-words', 1, ?"],
    ])
      await a.runAsync(`INSERT INTO ${table} (${columns}) VALUES (${values})`, [now()]);
    await syncOn(a);
    await syncOn(b);
    expect(await live(b)).toHaveLength(MUTABLE_TABLES.length + 1);
  }
  const everything = new Set(Object.keys(DATA_CATEGORIES));

  it("is not undone by a device that was offline and still holds everything", async () => {
    await fill();
    pass(24 * 3_600_000);
    await deleteSelectedData(a, connect(server), everything);
    await syncOn(a);
    pass(24 * 3_600_000);
    await syncOn(b);
    for (let i = 0; i < 2; i++) await compareAfterNews();
    // Only the note that compareAfterNews writes.
    expect(await live(a)).toEqual(["user_kanji_notes"]);
    expect(await onServer()).toEqual(["user_kanji_notes"]);
    expect(await live(b)).toEqual(["user_kanji_notes"]);
    await expectNoDifference(a);
  });

  it("is undone only by what the other device did since", async () => {
    await fill();
    await logSession(b, "too early");
    pass(1000);
    await deleteSelectedData(a, connect(server), everything);
    await syncOn(a);
    pass(1000);
    await logSession(b, "since");
    await b.runAsync("UPDATE lists SET name = 'edited since', updated_at = ?", [now()]);
    await syncOn(b);
    await syncOn(a);
    expect(await live(a)).toEqual(["lists", "practice_sessions"]);
    expect(await a.getAllAsync<Row>("SELECT session_id FROM practice_sessions")).toEqual([
      { session_id: "since" },
    ]);
  });

  it("made offline is sent later", async () => {
    await fill();
    await deleteSelectedData(a, null, everything);
    await compareAfterNews();
    expect(await live(a)).toEqual(["user_kanji_notes"]);
    expect(await live(b)).toEqual(["user_kanji_notes"]);
  });
});
