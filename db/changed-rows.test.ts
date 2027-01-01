/** What a device looks at of the cloud: the rows uploaded since, or all, and that it misses none. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type Database from "better-sqlite3";
import type { Client } from "@libsql/client/web";
import { connect, createSyncServer } from "@/test/sync-server";
import { createMigratedDb, createTestDb } from "@/test/test-db";
import { isWholeDue, noteWhole } from "./changed-rows";
import { compare } from "./sync-compare";
import { sync } from "./sync-engine";

vi.mock("@/db/data-owner", () => ({ requireOwner: async () => {} }));
vi.mock("@/lib/sentry", () => ({ captureException: () => {} }));

type Db = ReturnType<typeof createTestDb>;
const DAY = 86_400_000;
let server: Database.Database;
let [a, b, c]: Db[] = [];
let said: string[] = [];

const pass = (ms = 1000) => vi.setSystemTime(Date.now() + ms);
async function syncOn(db: Db, turso: Client = connect(server)) {
  pass();
  said = [];
  return (await sync(db, turso, { userId: "me" })).ok;
}
/** What the last sync compared. */
const compared = () => {
  const line = said.find((text) => /compare/.test(text)) ?? "";
  return /no compare/.test(line) ? "nothing" : /only what is new/.test(line) ? "news" : "all";
};
async function save(db: Db, literal: string, mnemonic: string) {
  pass();
  await db.runAsync(
    `INSERT INTO user_kanji_notes (literal, mnemonic, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(literal) DO UPDATE SET mnemonic = excluded.mnemonic,
       updated_at = excluded.updated_at`,
    [literal, mnemonic, new Date().toISOString()],
  );
}
const NOTES = "SELECT literal, mnemonic FROM user_kanji_notes ORDER BY literal";
async function expectSame(...dbs: Db[]) {
  const there = server.prepare(NOTES).all();
  for (const db of dbs) expect(await db.getAllAsync(NOTES)).toEqual(there);
}
const versions = () =>
  server
    .prepare("SELECT substr(key, 14) + 0 FROM sync_meta WHERE key LIKE 'changed_rows:%' ORDER BY 1")
    .pluck()
    .all();
const version = () =>
  Number(server.prepare("SELECT value FROM sync_meta WHERE key = 'push_version'").pluck().get());

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: Date.parse("2027-01-04T10:00:00Z") });
  vi.spyOn(console, "log").mockImplementation((text) => void said.push(String(text)));
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  server = createSyncServer();
  [a, b, c] = [1, 2, 3].map(() => createTestDb(createMigratedDb()));
  await save(a, "一", "one");
  for (const db of [a, b, c, a, b, c]) expect(await syncOn(db)).toBe(true);
  for (const db of [a, b, c]) await noteWhole(db, new Date().toISOString());
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("a compare", () => {
  it("is of what others have uploaded, and there is none after an own upload", async () => {
    await save(a, "二", "two");
    await syncOn(a);
    await save(c, "三", "three");
    await syncOn(c);
    expect(compared()).toBe("news");
    await syncOn(b);
    expect(compared()).toBe("news");
    await expectSame(b, c);
    await save(b, "四", "four");
    await syncOn(b);
    expect(compared()).toBe("nothing");
    await syncOn(a);
    expect(compared()).toBe("news");
    await expectSame(a, b);
  });

  it("finds what was edited long ago, and sent only now", async () => {
    await save(c, "二", "two");
    pass(3 * DAY);
    for (const db of [a, b, c]) await noteWhole(db, new Date().toISOString());
    await save(a, "三", "three");
    for (const db of [a, b, c, b]) await syncOn(db);
    expect(compared()).toBe("news");
    await expectSame(b);
  });

  it("misses nothing of uploads at the same moment", async () => {
    for (let round = 0; round < 10; round++) {
      await save(a, "二", `of a ${round}`);
      await save(b, `b${round}`, "of b");
      await save(c, `c${round}`, "of c");
      const before = version();
      await Promise.all([a, b, c].map((db) => syncOn(db)));
      expect(version()).toBe(before + 3);
      // Each version has its one note.
      expect(versions().slice(-3)).toEqual([before + 1, before + 2, before + 3]);
      for (const db of [a, b, c]) expect(await syncOn(db)).toBe(true);
      expect(compared()).toBe("news");
      await expectSame(a, b, c);
    }
  });

  it("stays of the news if another device uploads in the midst of a sync", async () => {
    await save(a, "二", "two");
    await syncOn(a);
    await save(b, "三", "three");
    const turso = connect(server);
    const migrate = turso.migrate.bind(turso);
    turso.migrate = async (statements) => {
      await save(c, "四", "four");
      await sync(c, connect(server), { userId: "me" });
      return migrate(statements);
    };
    expect(await syncOn(b, turso)).toBe(true);
    await syncOn(b);
    expect(compared()).toBe("news");
    await expectSame(b);
  });

  it("takes an upload whose answer was lost, or that arrives late", async () => {
    const arriving: (() => unknown)[] = [];
    await save(a, "二", "two");
    const cut = connect(server);
    const migrate = cut.migrate.bind(cut);
    cut.migrate = async (statements) => {
      arriving.push(() => migrate(statements));
      throw new TypeError("Network request failed");
    };
    expect(await syncOn(a, cut)).toBe(false);
    await save(c, "三", "three");
    await syncOn(c);
    await syncOn(b);
    await expectSame(b);
    expect(arriving).toHaveLength(1);
    await arriving[0]();
    await syncOn(b);
    expect(compared()).toBe("news");
    await expectSame(b);
    for (const db of [a, b, c, b]) expect(await syncOn(db)).toBe(true);
    await expectSame(a, b, c);
  });

  it("is of everything after a build that leaves no notes", async () => {
    await save(a, "二", "two");
    await syncOn(a);
    // As it does: the row, and the version.
    server.exec(`INSERT INTO user_kanji_notes (literal, mnemonic, updated_at)
      VALUES ('三', 'three', '2027-01-04T10:00:00.000Z');
      UPDATE sync_meta SET value = value + 1 WHERE key = 'push_version'`);
    await save(c, "四", "four");
    await syncOn(c);
    expect(compared()).toBe("all");
    await syncOn(b);
    expect(compared()).toBe("all");
    await expectSame(b, c);
  });

  it("is of everything with an older copy of the cloud that has counted on", async () => {
    const older = server.serialize();
    for (const n of [1, 2]) {
      await save(a, `a${n}`, "lost");
      await syncOn(a);
    }
    await syncOn(b);
    const known = version();
    // The one that sent them is gone, and another that never heard of them goes on with the copy.
    server = createSyncServer(Date.now, older);
    for (const n of [1, 2, 3]) {
      await save(c, `c${n}`, "new");
      await syncOn(c);
    }
    expect(version()).toBeGreaterThan(known);
    expect(versions()).toContain(known);
    await syncOn(b);
    expect(compared()).toBe("all");
    await syncOn(c);
    await expectSame(b, c);
    expect(await b.getAllAsync(NOTES)).toHaveLength(6);
  });

  it("is of everything once a week, also if the first try breaks off", async () => {
    // Missed by a fault that nobody knows of: in the cloud, with no version and no note.
    server.exec(`INSERT INTO user_kanji_notes (literal, mnemonic, updated_at)
      VALUES ('二', 'missed', '2027-01-01T00:00:00.000Z')`);
    let days = 0;
    for (; days < 8; days++) {
      pass(DAY);
      await save(a, "三", `day ${days}`);
      await syncOn(a);
      const broken = connect(server);
      const execute = broken.execute.bind(broken);
      broken.execute = (async (statement: { sql: string }) => {
        if (/FROM user_kanji_notes/.test(statement.sql)) throw new Error("Network request failed");
        return execute(statement);
      }) as Client["execute"];
      expect(await syncOn(b, broken)).toBe(false);
      await syncOn(b);
      if (compared() === "all") break;
    }
    expect(days).toBeLessThan(7);
    await expectSame(b);
  });

  it("is of everything on another day of the week for each device", async () => {
    const days = new Map<number, number>();
    const from = Date.now();
    for (let n = 0; n < 700; n++) {
      vi.setSystemTime(from);
      await noteWhole(a, new Date().toISOString());
      let day = 0;
      for (; !(await isWholeDue(a, `pushes_of:m${n}x`)); day++) pass(DAY);
      days.set(day, (days.get(day) ?? 0) + 1);
    }
    vi.setSystemTime(from);
    expect([...days.keys()].sort()).toEqual([1, 2, 3, 4, 5, 6, 7]);
    for (const count of days.values()) expect(count).toBeGreaterThan(50);
  });

  it("finds the words of a list that the cloud refused at first", async () => {
    server.exec(`CREATE TRIGGER no_list BEFORE INSERT ON lists WHEN NEW.name = 'late'
      BEGIN SELECT RAISE(ABORT, 'CHECK constraint failed: late'); END`);
    const at = new Date().toISOString();
    await a.runAsync(
      "INSERT INTO lists (id, name, created_at, updated_at) VALUES ('l', 'late', ?, ?)",
      [at, at],
    );
    await a.runAsync(
      `INSERT INTO list_entries (id, list_id, entry_id, added_at, position, updated_at)
       VALUES ('w', 'l', 1, ?, 0, ?)`,
      [at, at],
    );
    for (const db of [a, b]) expect(await syncOn(db)).toBe(true);
    expect(server.prepare("SELECT id FROM list_entries").pluck().all()).toEqual(["w"]);
    server.exec("DROP TRIGGER no_list");
    await save(c, "二", "a reason to compare");
    for (const db of [c, a, b]) expect(await syncOn(db)).toBe(true);
    expect(compared()).toBe("news");
    expect(await b.getAllAsync("SELECT id, list_id FROM list_entries")).toEqual([
      { id: "w", list_id: "l" },
    ]);
  });

  it("of everything finds no difference where there is none, whatever the dates", async () => {
    const dates = ["", "2026", "2026-02-03", "2026-02-03é", "2026-02-03~", "?", "9999-12-31T00"];
    const rows = [...dates, "2026-02-03T10:00:00.000Z", "2026-02-04T10:00:00.000Z"];
    const at = "2026-01-01T00:00:00.000Z";
    for (const db of [a, b, server] as const)
      for (const [sql, args] of [
        ["INSERT INTO lists (id, name, created_at, updated_at) VALUES ('l', 'l', ?, ?)", [at, at]],
        ...rows.map((date, n) => [
          `INSERT INTO list_entries (id, list_id, entry_id, added_at, position, updated_at)
           VALUES (?, 'l', ?, ?, ?, ?)`,
          [`w${n}`, n, at, n, date],
        ]),
      ] as [string, unknown[]][])
        if ("prepare" in db) db.prepare(sql).run(...args);
        else await db.runAsync(sql, args);
    const turso = connect(server);
    const batch = vi.spyOn(turso, "batch");
    const { pull, push } = await compare(b, turso);
    expect([...pull, ...push]).toEqual([]);
    // The sums said so, and no row was listed.
    expect(batch).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["a NUL", "2026\0broken"],
    ["a NUL after the day", "2026-01-15\0T10"],
    ["a last character twice", "2026-01-15\u{10ffff}\u{10ffff}"],
    ["nothing", ""],
    ["a BLOB", Buffer.from("2026-01-15T10:00:00.000Z")],
    ["a BLOB with a NUL", Buffer.from([0x32, 0, 0xff])],
    ["nothing, and none", null],
  ])("of everything finds what comes after a date with %s", async (_, odd) => {
    const day = (n: number) => `2026-01-${n}T10:00:00.000Z`;
    const addTo = async (db: Db, rows: [string, unknown][]) => {
      await db.runAsync(
        "INSERT INTO lists (id, name, created_at, updated_at) VALUES ('l', 'l', ?, ?)",
        [day(10), day(10)],
      );
      for (const [id, date] of rows)
        await db.runAsync(
          `INSERT INTO list_entries (id, list_id, entry_id, added_at, position, updated_at)
           VALUES (?, 'l', 1, ?, 0, ?)`,
          [id, day(10), date],
        );
    };
    const both: [string, unknown][] = [
      ["before", day(11)],
      ["odd", odd],
      ["after", day(20)],
    ];
    const cloud = createTestDb(server);
    await addTo(cloud, [...both, ["only there", day(21)]]);
    await addTo(b, [...both, ["only here", day(22)]]);
    const { pull, push } = await compare(b, connect(server));
    expect([pull.get("list_entries"), push.get("list_entries")]).toEqual([
      ["only there"],
      ["only here"],
    ]);
  });

  it("is of everything if the notes are too long to download", async () => {
    for (let n = 0; n < 3; n++) {
      await save(a, "x".repeat(400_000) + n, "long");
      await syncOn(a);
    }
    await syncOn(b);
    expect(compared()).toBe("all");
    await expectSame(b);
  });
});
