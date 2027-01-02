/**
 * An account whose database at the host was lost: an empty one or an older copy stands in its
 * place. The devices still have everything, and bring it back.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Database from "better-sqlite3";
import type { Client } from "@libsql/client/web";
import { connect, createSyncServer } from "@/test/sync-server";
import { createMigratedDb, createTestDb, withStatements } from "@/test/test-db";
import { oldSync } from "@/test/old-app";
import { requireKnownCloud } from "./lost-cloud";
import { noteSessionsAdded } from "./cleared-history";
import { setDataOwner } from "./data-owner";
import { emptyCloud } from "./empty-cloud";
import { deleteSelectedData } from "./sync-helpers";

vi.mock("@/components/GlobalErrorHandler", () => ({ notifyDbError: () => {} }));
vi.mock("@/lib/sentry", () => ({ captureException: () => {} }));

interface Device {
  raw: Database.Database;
  db: ReturnType<typeof createTestDb>;
  sync: (
    turso?: Client,
    background?: boolean,
  ) => Promise<{ ok: boolean; error?: string; pushed: number }>;
}
let server: Database.Database;
const opened: { close: () => void }[] = [];

const pass = (ms: number) => vi.setSystemTime(Date.now() + ms);
const now = () => new Date().toISOString();

async function addDevice(copyOf?: Device): Promise<Device> {
  // What the engine keeps in memory is of one device.
  vi.resetModules();
  const { sync } = await import("./sync-engine");
  const raw = copyOf ? new Database(copyOf.raw.serialize()) : createMigratedDb();
  const db = createTestDb(raw);
  opened.push(db);
  if (!copyOf) await setDataOwner(db, "me");
  return {
    ...{ raw, db },
    sync: async (turso = connect(server), background = false) => {
      pass(1000);
      const result = await sync(db, turso, { userId: "me", background });
      pass(1000);
      return result;
    },
  };
}
const saveNote = ({ db }: Device, literal: string) =>
  db.runAsync(
    "INSERT INTO user_kanji_notes (literal, mnemonic, updated_at) VALUES (?, 'mine', ?)",
    [literal, now()],
  );
const notes = async ({ db }: Device) =>
  (
    await db.getAllAsync<{ literal: string }>(
      "SELECT literal FROM user_kanji_notes WHERE deleted_at IS NULL ORDER BY literal",
    )
  ).map((row) => row.literal);

function newServer(copy?: Buffer) {
  server = createSyncServer(Date.now, copy);
  opened.push(server);
}
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2027, 0, 1) });
  for (const level of ["log", "warn", "error"] as const)
    vi.spyOn(console, level).mockImplementation(() => {});
  newServer();
});
afterEach(() => {
  opened.splice(0).forEach((db) => db.close());
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** Something in every table that syncs, a book with its text, and a word deleted again. */
async function fill(device: Device) {
  const { db } = device;
  const at = now();
  await saveNote(device, "水");
  const run = (sql: string, ...params: unknown[]) => db.runAsync(sql, params as any);
  await run(
    "INSERT INTO lists (id, name, created_at, updated_at) VALUES ('l', 'Mine', ?, ?)",
    ...[at, at],
  );
  for (const [id, deleted] of [
    ["kept", null],
    ["gone", at],
  ] as const)
    await run(
      `INSERT INTO list_entries (id, list_id, entry_id, added_at, updated_at, deleted_at)
       VALUES (?, 'l', 1, ?, ?, ?)`,
      ...[id, at, at, deleted],
    );
  await run(
    `INSERT INTO srs_cards (id, list_id, entry_id, due, state, reps, updated_at, stability,
       difficulty, elapsed_days, scheduled_days, lapses, created_at, simple_stage)
     VALUES ('c', 'l', 1, ?, 2, 7, ?, 3, 5, 1, 3, 0, '2027', 2)`,
    ...[at, at],
  );
  await run(
    `INSERT INTO books (id, title, saved, raw_content, created_at, updated_at)
     VALUES ('b', 'Book', 1, 'its text', ?, ?)`,
    ...[at, at],
  );
  await study(device, "s");
}
const study = ({ db }: Device, id: string, at = now()) =>
  db.runAsync(
    `INSERT INTO practice_sessions (id, session_id, practice_mode, started_at, duration_ms, total_items, correct_count)
     VALUES (?, ?, 'flashcard', ?, 0, 1, 1)`,
    [id, id, at],
  );
const QUERIES = {
  notes: "SELECT literal, mnemonic, updated_at, deleted_at FROM user_kanji_notes",
  lists: "SELECT id, name, updated_at, deleted_at FROM lists WHERE is_default = 0",
  entries: "SELECT id, updated_at, deleted_at FROM list_entries",
  cards: "SELECT id, reps, simple_stage, updated_at, deleted_at FROM srs_cards",
  books: "SELECT id, title, raw_content, updated_at, deleted_at FROM books WHERE is_default = 0",
  sessions: "SELECT id FROM practice_sessions",
};
async function contents({ db }: Device) {
  const all: Record<string, unknown> = {};
  for (const [name, sql] of Object.entries(QUERIES))
    all[name] = (await db.getAllAsync<object>(`${sql} ORDER BY 1`)).map((row) => ({ ...row }));
  return all;
}
const inCloud = () =>
  Object.fromEntries(
    Object.entries(QUERIES).map(([name, sql]) => [
      name,
      server
        .prepare(`${sql} ORDER BY 1`)
        .all()
        .map((row) => ({ ...(row as object) })),
    ]),
  );
const meta = (key: string) =>
  server.prepare("SELECT value FROM sync_meta WHERE key = ?").pluck().get(key);
const forgetMark = ({ db }: Device) =>
  db.runAsync("DELETE FROM sync_meta WHERE key = 'mark_in_cloud'");

/** Counts requests, and how often the whole library was compared. */
function counted() {
  const turso = connect(server);
  const count = { requests: 0, compares: 0 };
  const client = new Proxy(turso, {
    get: (target, key) => (statements: unknown) => {
      count.requests++;
      if (JSON.stringify(statements).includes("GROUP BY 1")) count.compares++;
      return Reflect.get(target, key)(statements);
    },
  }) as Client;
  return { client, count };
}
/** Every device syncs, twice over, and then all hold the same. */
async function expectInStep(...devices: Device[]) {
  for (let i = 0; i < 2; i++)
    for (const device of devices) expect(await device.sync()).toMatchObject({ ok: true });
  for (const device of devices) expect(await contents(device)).toEqual(inCloud());
}

describe("an empty database in place of the account's", () => {
  it("without any tables is set up and filled, and a second device gets it all", async () => {
    const [a, b] = [await addDevice(), await addDevice()];
    await saveNote(a, "水");
    await a.sync();
    newServer();
    expect(await a.sync()).toMatchObject({ ok: true });
    expect(await b.sync()).toMatchObject({ ok: true });
    expect(await notes(b)).toEqual(["水"]);
  });

  it("that another device has set up, with the same version by chance, is filled too", async () => {
    const [a, b] = [await addDevice(), await addDevice()];
    await saveNote(a, "水");
    await a.sync();
    newServer();
    await saveNote(b, "火");
    await b.sync();
    expect(await a.sync()).toMatchObject({ ok: true });
    await b.sync();
    for (const device of [a, b]) expect(await notes(device)).toEqual(["水", "火"]);
  });

  it("gets every table back, a book's text and the practice history too", async () => {
    const [a, b] = [await addDevice(), await addDevice()];
    await fill(a);
    await expectInStep(a, b);
    const before = inCloud();
    newServer();
    await a.sync();
    expect(inCloud()).toEqual(before);
    const c = await addDevice();
    await expectInStep(c, b, a);
    expect(inCloud()).toEqual(before);
  });

  it("gets what only one device has, whichever comes first", async () => {
    for (const isFirst of [true, false]) {
      newServer();
      const [a, b] = [await addDevice(), await addDevice()];
      await fill(a);
      await a.sync();
      newServer();
      await saveNote(b, "火");
      for (const device of isFirst ? [a, b] : [b, a]) await device.sync();
      await expectInStep(a, b);
      expect(await notes(a)).toEqual(["水", "火"]);
      expect(inCloud().sessions).toEqual([{ id: "s" }]);
    }
  });

  it("is never taken for deletions, and keeps those that were made", async () => {
    const [a, b] = [await addDevice(), await addDevice()];
    await fill(a);
    await expectInStep(a, b);
    await b.db.runAsync(
      "UPDATE user_kanji_notes SET deleted_at = ?, updated_at = ? WHERE literal = '水'",
      [now(), now()],
    );
    await expectInStep(b, a);
    const before = await contents(a);
    newServer();
    await expectInStep(a, b);
    expect(await contents(a)).toEqual(before);
    expect(await notes(b)).toEqual([]);
  });

  it("does not bring back a practice history that was cleared", async () => {
    const [a, b] = [await addDevice(), await addDevice()];
    await study(a, "old");
    await expectInStep(a, b);
    await deleteSelectedData(a.db, null, new Set(["practice"]));
    await a.sync();
    // b has yet to hear of it.
    newServer();
    await study(a, "new");
    for (const device of [a, b]) await device.sync();
    await expectInStep(a, b);
    expect(inCloud().sessions).toEqual([{ id: "new" }]);
  });

  it("keeps the history cleared also for a device whose clock is ahead", async () => {
    const [a, b] = [await addDevice(), await addDevice()];
    await study(a, "old");
    await expectInStep(a, b);
    pass(30 * 60_000);
    const ahead = 2 * 60 * 60_000;
    /** The clock of a, and not that of the cloud or of b. */
    const onA = async <T>(work: () => Promise<T>) => {
      pass(ahead);
      const result = await work();
      pass(-ahead);
      return result;
    };
    const late = () => createSyncServer(() => Date.now() - skew, server.serialize());
    let skew = 0;
    const syncA = () =>
      onA(async () => {
        skew = ahead;
        const cloud = late();
        const result = await a.sync(connect(cloud));
        server = cloud;
        opened.push(cloud);
        skew = 0;
        return result;
      });
    await onA(() => deleteSelectedData(a.db, null, new Set(["practice"])));
    await syncA();
    expect(inCloud().sessions).toEqual([]);
    newServer();
    await syncA();
    for (const sync of [b.sync, syncA, b.sync]) expect(await sync()).toMatchObject({ ok: true });
    expect(inCloud().sessions).toEqual([]);
    for (const device of [a, b]) expect((await contents(device)).sessions).toEqual([]);
  });

  it("is restored by two devices at the same time", async () => {
    for (let n = 0; n < 12; n++) {
      newServer();
      const [a, b] = [await addDevice(), await addDevice()];
      await fill(a);
      await saveNote(b, "火");
      await expectInStep(a, b);
      const before = inCloud();
      newServer();
      await saveNote(a, "木");
      await saveNote(b, "土");
      // One of them answers a little later each time.
      let asked = 0;
      const late = new Proxy(connect(server), {
        get: (target, key) => async (statements: unknown) => {
          if (asked++ === n) await new Promise((resolve) => setTimeout(resolve, 15));
          return Reflect.get(target, key)(statements);
        },
      }) as Client;
      const results = await Promise.all([a.sync(late), b.sync()]);
      expect(results.map(({ ok }) => ok)).toEqual([true, true]);
      await expectInStep(a, b);
      expect(await notes(a)).toEqual(["土", "木", "水", "火"]);
      expect(inCloud()).toMatchObject({ books: before.books, sessions: before.sessions });
    }
  });

  it("is restored by the next sync if the first breaks off, at whichever request", async () => {
    for (let n = 1, broke = true; broke; n++) {
      newServer();
      const [a, b] = [await addDevice(), await addDevice()];
      await fill(a);
      await expectInStep(a, b);
      const before = inCloud();
      newServer();
      let asked = 0;
      broke = !(await a.sync(connect(server, () => ++asked === n))).ok;
      if (!broke) expect(n).toBeGreaterThan(8);
      await expectInStep(a, b);
      expect(inCloud()).toEqual(before);
    }
  });

  it("has a version that no older build knew, wherever the only device breaks off", async () => {
    for (let n = 1, broke = true; broke; n++) {
      newServer();
      const a = await addDevice();
      await saveNote(a, "水");
      await a.sync();
      newServer();
      let asked = 0;
      broke = !(await a.sync(connect(server, () => ++asked === n))).ok;
      expect(await a.sync()).toMatchObject({ ok: true });
      expect(Number(meta("push_version"))).toBeGreaterThan(1000);
      expect(inCloud().notes).toHaveLength(1);
    }
  });
});

describe("a database that is still the same", () => {
  it("is read by a new device also while it takes nothing", async () => {
    const [a, b] = [await addDevice(), await addDevice()];
    await saveNote(a, "水");
    await a.sync();
    await b.sync();
    await forgetMark(b);
    await saveNote(a, "火");
    await a.sync();
    const blocked = new Proxy(connect(server), {
      get: (target, key) => async (statements: unknown) => {
        if (key !== "migrate" && !/INSERT/.test(JSON.stringify(statements)))
          return Reflect.get(target, key)(statements);
        throw Object.assign(new Error("writes are blocked"), { code: "BLOCKED" });
      },
    }) as Client;
    await b.sync(blocked);
    expect(await notes(b)).toEqual(["水", "火"].sort());
    await b.sync();
    expect(
      server.prepare("SELECT COUNT(*) FROM sync_meta WHERE key LIKE 'pushes_of:%'").pluck().get(),
    ).toBeGreaterThan(1);
  });

  it("is compared once for the mark that the update brings, by each device, and no more", async () => {
    const [a, b] = [await addDevice(), await addDevice()];
    await fill(a);
    await expectInStep(a, b);
    // As builds without a mark left it.
    server.exec("DELETE FROM sync_meta WHERE key LIKE 'pushes_of:%'");
    for (const device of [a, b]) await forgetMark(device);
    const version = meta("push_version");
    for (const device of [a, b]) {
      const first = counted();
      expect(await device.sync(first.client)).toMatchObject({ ok: true, pushed: 0 });
      expect(first.count.compares).toBe(1);
      const next = counted();
      await device.sync(next.client);
      expect(next.count.compares).toBe(0);
    }
    expect(meta("push_version")).toBe(version);
    await expectInStep(a, b);
  });

  it("costs no request more than before once that is known", async () => {
    const a = await addDevice();
    await saveNote(a, "水");
    await a.sync();
    const { client, count } = counted();
    await a.sync(client);
    expect(count.requests).toBe(1);
  });

  it("is not taken for lost by two tabs of a browser that sync for the first time at once", async () => {
    for (let n = 0; n < 30; n++) {
      newServer();
      const a = await addDevice();
      await saveNote(a, "水");
      const late = (turns: number) =>
        new Proxy(connect(server), {
          get: (target, key) => async (statements: unknown) => {
            for (let i = 0; i < turns; i++) await new Promise(setImmediate);
            return Reflect.get(target, key)(statements);
          },
        }) as Client;
      await Promise.all([a.sync(late(n % 5)), a.sync(late(n % 6))]);
      await saveNote(a, "火");
      await Promise.all([a.sync(late(n % 3)), a.sync(late(n % 4))]);
      expect(await a.sync()).toMatchObject({ ok: true });
      expect(Number(meta("push_version"))).toBeLessThan(1000);
    }
  });

  it("is not taken for lost if the host answers from a copy that lags behind", async () => {
    const a = await addDevice();
    await saveNote(a, "水");
    await a.sync();
    const copy = server.serialize();
    await saveNote(a, "火");
    await a.sync();
    const main = server;
    newServer(copy);
    const lagging = connect(server);
    server = main;
    const turso = connect(main);
    const host = {
      ...turso,
      execute: lagging.execute,
      batch: (statements, mode) => (mode === "write" ? turso : lagging).batch(statements, mode),
    } as Client;
    await saveNote(a, "木");
    await a.sync(host);
    expect(await a.sync()).toMatchObject({ ok: true });
    expect(Number(meta("push_version"))).toBeLessThan(1000);
    expect(await notes(a)).toEqual(inCloud().notes.map((row) => (row as any).literal));
  });

  it("wakes no other device if only a column was missing", async () => {
    const a = await addDevice();
    await fill(a);
    await a.sync();
    const before = inCloud();
    for (let n = 0; n < 3; n++) {
      server.exec("ALTER TABLE srs_cards DROP COLUMN simple_stage");
      await a.db.runAsync("UPDATE srs_cards SET reps = ?, updated_at = ?", [n, now()]);
      expect(await a.sync()).toMatchObject({ ok: true });
    }
    expect(Number(meta("push_version"))).toBeLessThan(1000);
    expect(inCloud().books).toEqual(before.books);
  });

  it("is not taken for lost if it refused the mark and then took what was sent", async () => {
    const a = await addDevice();
    const turso = connect(server);
    const refusing = (isHeard: boolean) =>
      ({
        ...turso,
        execute: async (statement) => {
          if (/INSERT OR IGNORE INTO sync_meta/.test(JSON.stringify(statement)))
            throw Object.assign(new Error("writes are blocked"), { code: "BLOCKED" });
          return turso.execute(statement);
        },
        migrate: async (statements) => {
          const results = await turso.migrate(statements);
          if (!isHeard) throw new Error("Network request failed");
          return results;
        },
      }) as Client;
    await saveNote(a, "水");
    expect(await a.sync(refusing(false))).toMatchObject({ ok: false });
    await a.sync(refusing(true), true);
    for (let n = 0; n < 2; n++) expect(await a.sync()).toMatchObject({ ok: true });
    expect(Number(meta("push_version"))).toBeLessThan(1000);
    expect(inCloud().notes).toHaveLength(1);
  });

  it("stays empty if its owner has emptied it", async () => {
    const [a, b] = [await addDevice(), await addDevice()];
    await fill(a);
    await expectInStep(a, b);
    await emptyCloud(connect(server), async () => {});
    expect(await b.sync()).toMatchObject({ ok: true, pushed: 0 });
    expect(inCloud().notes).toEqual([]);
  });

  it("gets one mark from a device without room for its own notes, which still sends", async () => {
    const a = await addDevice();
    await saveNote(a, "水");
    const full = withStatements(a.db, (db) => ({
      runAsync: async (sql, params) => {
        if (/mark_in_cloud/.test(JSON.stringify(params)))
          throw new Error("database or disk is full");
        return db.runAsync(sql, params);
      },
    }));
    const { sync } = await import("./sync-engine");
    for (let n = 0; n < 3; n++) await sync(full, connect(server), { userId: "me" });
    expect(inCloud().notes).toHaveLength(1);
    expect(
      server.prepare("SELECT COUNT(*) FROM sync_meta WHERE key LIKE 'pushes_of:%'").pluck().get(),
    ).toBe(0);
  });
});

describe("an older copy in place of the account's database", () => {
  async function restored() {
    const [a, b] = [await addDevice(), await addDevice()];
    await fill(a);
    await expectInStep(a, b);
    const copy = server.serialize();
    await saveNote(a, "火");
    await study(a, "later");
    await a.db.runAsync(
      "UPDATE user_kanji_notes SET deleted_at = ?, updated_at = ? WHERE literal = '水'",
      [now(), now()],
    );
    await expectInStep(a, b);
    const before = inCloud();
    newServer(copy);
    expect(inCloud()).not.toEqual(before);
    return { a, b, before };
  }

  it("is brought up to date by whichever device comes first", async () => {
    for (const isFirst of [true, false]) {
      newServer();
      const { a, b, before } = await restored();
      await (isFirst ? a : b).sync();
      expect(inCloud()).toEqual(before);
      await expectInStep(a, b);
      expect(inCloud()).toEqual(before);
      // So that older builds compare as well.
      expect(Number(meta("push_version"))).toBeGreaterThan(1000);
    }
  });

  it("is noticed by devices that come once it has the old version again", async () => {
    const { a, b, before } = await restored();
    const old = Number(meta("push_version"));
    await a.sync();
    expect(Number(meta("push_version"))).toBeGreaterThan(old + 1000);
    await b.sync();
    expect(inCloud()).toEqual(before);
  });

  it("is noticed though other devices have brought it to the same version, and past it", async () => {
    for (const more of [0, 1]) {
      newServer();
      const [a, b] = [await addDevice(), await addDevice()];
      await fill(a);
      await expectInStep(a, b);
      const copy = server.serialize();
      await study(a, "later");
      await saveNote(a, "火");
      await a.sync();
      const version = Number(meta("push_version"));
      newServer(copy);
      // b had not heard of that push, so nothing tells it of the loss.
      for (let n = Number(meta("push_version")); n < version + more; n++) {
        await saveNote(b, `b${n}`);
        await b.sync();
      }
      expect(Number(meta("push_version"))).toBe(version + more);
      await expectInStep(a, b);
      expect(inCloud().sessions).toEqual([{ id: "later" }, { id: "s" }]);
      expect(await notes(b)).toContain("火");
    }
  });

  it.each([0, 1])(
    "is noticed by a phone that was set up from the other's backup; further uploads: %i",
    async (more) => {
      const a = await addDevice();
      await fill(a);
      await a.sync();
      await a.sync();
      // So both count in the same mark.
      const b = await addDevice(a);
      const c = await addDevice();
      await expectInStep(a, b, c);
      const copy = server.serialize();
      await study(b, "later");
      await saveNote(b, "火");
      await b.sync();
      const version = Number(meta("push_version"));
      newServer(copy);
      // The first had not heard of that, and brings count and version back to where they were.
      for (let n = Number(meta("push_version")); n < version + more; n++) {
        await saveNote(a, `a${n}`);
        await a.sync();
      }
      await saveNote(b, "木");
      await b.sync();
      for (const { sync } of [c, a, b, c]) await sync();
      for (const device of [a, b, c]) {
        expect(await notes(device)).toEqual(expect.arrayContaining(["木", "水", "火"]));
        expect((await contents(device)).sessions).toEqual([{ id: "later" }, { id: "s" }]);
      }
    },
  );

  it("is noticed by such a phone also if it had put off the news of others", async () => {
    const a = await addDevice();
    await fill(a);
    for (let n = 0; n < 2; n++) await a.sync();
    const [b, c] = [await addDevice(a), await addDevice()];
    await expectInStep(a, b, c);
    await saveNote(c, "一");
    await c.sync();
    const copy = server.serialize();
    await study(b, "later");
    await saveNote(b, "火");
    // In the background it sends, and looks for news only ten minutes after the last time.
    expect(await b.sync(connect(server), true)).toMatchObject({ ok: true, pushed: 2 });
    expect(await notes(b)).not.toContain("一");
    newServer(copy);
    await saveNote(a, "木");
    await a.sync();
    for (const { sync } of [b, c, a, b, c]) await sync();
    for (const device of [a, b, c]) {
      expect(await notes(device)).toEqual(expect.arrayContaining(["一", "木", "水", "火"]));
      expect((await contents(device)).sessions).toEqual([{ id: "later" }, { id: "s" }]);
    }
  });

  it("is noticed by a device that never heard the answer to its push", async () => {
    const [a, b] = [await addDevice(), await addDevice()];
    await expectInStep(a, b);
    const copy = server.serialize();
    await study(a, "s");
    const turso = connect(server);
    const unheard = {
      ...turso,
      migrate: async (statements) => {
        await turso.migrate(statements);
        throw new Error("Network request failed");
      },
    } as Client;
    expect(await a.sync(unheard, true)).toMatchObject({ ok: false });
    expect(inCloud().sessions).toEqual([{ id: "s" }]);
    // In the background, where the next compare, which would tell of the version, can wait.
    expect(await a.sync(connect(server), true)).toMatchObject({ ok: true, pushed: 0 });
    newServer(copy);
    await expectInStep(a, b);
    expect(inCloud().sessions).toEqual([{ id: "s" }]);
  });

  describe("from just before the practice history was cleared", () => {
    /** Nothing was sent after the clearing, so no version and no count tells of the loss. */
    async function cleared() {
      const [a, b] = [await addDevice(), await addDevice()];
      await study(a, "old");
      await expectInStep(a, b);
      const copy = server.serialize();
      await deleteSelectedData(a.db, null, new Set(["practice"]));
      await expectInStep(a, b);
      const version = meta("push_version");
      newServer(copy);
      expect(meta("push_version")).toBe(version);
      expect(inCloud().sessions).toEqual([{ id: "old" }]);
      return { a, b };
    }

    it.each([true, false])(
      "keeps it cleared (the device that did it first: %s)",
      async (isFirst) => {
        const { a, b } = await cleared();
        await (isFirst ? a : b).sync();
        expect(inCloud().sessions).toEqual([]);
        await expectInStep(b, a);
        const c = await addDevice();
        await expectInStep(c, a, b);
        expect(inCloud().sessions).toEqual([]);
      },
    );

    it("keeps it cleared if the sync breaks off and the cloud is lost once more", async () => {
      for (let n = 1, broke = true; broke; n++) {
        newServer();
        const { a, b } = await cleared();
        // b has yet to hear of the clearing, and still has the session.
        await b.db.runAsync("DELETE FROM sync_meta WHERE key = 'sessions_cleared_until'");
        await study(b, "old", new Date(Date.UTC(2027, 0, 1)).toISOString());
        let asked = 0;
        broke = !(await a.sync(connect(server, () => ++asked === n))).ok;
        newServer();
        await expectInStep(b, a);
        expect(inCloud().sessions).toEqual([]);
      }
    });

    it("lets a history stand that another device has brought in since, and goes on syncing", async () => {
      const { a, b } = await cleared();
      // As a backup that is restored, or a first sign-in with sessions of its own.
      const c = await addDevice();
      await study(c, "brought in");
      await noteSessionsAdded(c.db, now(), ["brought in"]);
      await c.sync();
      for (let n = 0; n < 3; n++)
        for (const device of [a, b]) expect(await device.sync()).toMatchObject({ ok: true });
      await expectInStep(a, b, c);
      expect(inCloud().sessions).toContainEqual({ id: "brought in" });
      expect(Number(meta("push_version"))).toBeLessThan(1000);
    });
  });
});

describe("another database that was set up", () => {
  it("by a build without marks is filled, and lacks no column", async () => {
    const a = await addDevice();
    await fill(a);
    await a.sync();
    const before = inCloud();
    newServer();
    const old = createTestDb();
    opened.push(old);
    await oldSync(old, connect(server));
    server.exec("DROP TABLE built_in_lists; ALTER TABLE srs_cards DROP COLUMN simple_stage");
    expect(await a.sync()).toMatchObject({ ok: true });
    expect(inCloud()).toEqual(before);
  });

  it("before this device had a mark lets it sync again", async () => {
    const a = await addDevice();
    await fill(a);
    await a.sync();
    const before = inCloud();
    await forgetMark(a);
    newServer();
    expect(await a.sync()).toMatchObject({ ok: true });
    expect(inCloud()).toEqual(before);
  });

  it("is not the one to get everything from before a hard sync", async () => {
    const a = await addDevice();
    await fill(a);
    await a.sync();
    await expect(requireKnownCloud(a.db, connect(server))).resolves.toBeUndefined();
    newServer();
    await expect(requireKnownCloud(a.db, connect(server))).rejects.toThrow("Sync first");
    await a.sync();
    await expect(requireKnownCloud(a.db, connect(server))).resolves.toBeUndefined();
    const offline = connect(server, () => true);
    await expect(requireKnownCloud(a.db, offline)).rejects.toThrow("Network request failed");
  });
});
