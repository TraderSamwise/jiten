import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type Database from "better-sqlite3";
import type { Client } from "@libsql/client/web";
import { connect, createSyncServer } from "@/test/sync-server";
import { createTestDb } from "@/test/test-db";
import { setDataOwner } from "./data-owner";
import { emptyCloud } from "./empty-cloud";
import { sync } from "./sync-engine";
import { prepareServer } from "./sync-schema";
import { REQUEST_LIMIT_MS } from "./turso-client";

vi.mock("@/components/GlobalErrorHandler", () => ({ notifyDbError: () => {} }));
vi.mock("@/lib/sentry", () => ({ captureException: () => {} }));

let server: Database.Database;
const opened: { close: () => void }[] = [];

const tablesOf = () =>
  server
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name <> 'sync_meta'")
    .pluck()
    .all() as string[];
const filled = () =>
  tablesOf().filter((table) => server.prepare(`SELECT 1 FROM ${table} LIMIT 1`).get());
const version = () =>
  server.prepare("SELECT value FROM sync_meta WHERE key = 'push_version'").pluck().get();

/** A row in each table there is, whether or not anything syncs it now. */
function fillAll() {
  server.pragma("foreign_keys = OFF");
  for (const table of tablesOf()) {
    const columns = server.pragma(`table_info(${table})`) as { name: string; type: string }[];
    const values = columns.map(({ type }) => (/INT|REAL/i.test(type) ? 1 : "x"));
    server
      .prepare(`INSERT INTO ${table} VALUES (${columns.map(() => "?").join(", ")})`)
      .run(...values);
  }
  server.pragma("foreign_keys = ON");
}

async function addDevice() {
  const db = createTestDb();
  opened.push(db);
  await setDataOwner(db, "me");
  const turso = connect(server);
  return {
    db,
    sync: async () => {
      vi.setSystemTime(Date.now() + 60_000);
      const result = await sync(db, turso, { userId: "me" });
      vi.setSystemTime(Date.now() + 60_000);
      expect(result.error).toBeUndefined();
      return result;
    },
    addNote: (literal: string) =>
      db.runAsync(
        "INSERT INTO user_kanji_notes (literal, mnemonic, updated_at) VALUES (?, 'm', ?)",
        [literal, new Date().toISOString()],
      ),
    notes: async () =>
      (await db.getAllAsync<{ literal: string }>("SELECT literal FROM user_kanji_notes")).map(
        (row) => row.literal,
      ),
  };
}
const notesThere = () => server.prepare("SELECT literal FROM user_kanji_notes").pluck().all();

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.spyOn(console, "log").mockImplementation(() => {});
  server = createSyncServer();
});
afterEach(() => {
  opened.splice(0).forEach((db) => db.close());
  server.close();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("leaves no row in any table the server has, and no news for other devices", async () => {
  const { db } = await addDevice();
  await prepareServer(db, connect(server));
  fillAll();
  expect(filled()).toEqual(tablesOf());
  const before = version();
  await emptyCloud(connect(server), async () => {});
  expect(filled()).toEqual([]);
  expect(version()).toBe(before);
});

it("has nothing to do on a server that was never set up", async () => {
  await emptyCloud(connect(server), async () => {});
  expect(tablesOf()).toEqual([]);
});

it("says so if something is left", async () => {
  const { db } = await addDevice();
  await prepareServer(db, connect(server));
  fillAll();
  server.exec("CREATE TRIGGER keep BEFORE DELETE ON books BEGIN SELECT RAISE(IGNORE); END");
  await expect(emptyCloud(connect(server), async () => {})).rejects.toThrow("still in the cloud");
});

it("does nothing with a request that arrives after the app has given up", async () => {
  const { db } = await addDevice();
  await prepareServer(db, connect(server));
  fillAll();
  const turso = connect(server);
  let arrive!: () => Promise<unknown>;
  const slow = {
    ...turso,
    migrate: async (statements: never) => {
      arrive = () => turso.migrate(statements);
      throw new Error("Network request timed out");
    },
  } as Client;
  await expect(emptyCloud(slow, async () => {})).rejects.toThrow("timed out");
  vi.setSystemTime(Date.now() + REQUEST_LIMIT_MS + 1000);
  await arrive();
  expect(filled()).toEqual(tablesOf());
});

describe("another device that is still signed in", () => {
  it("keeps its data and sends none of it again, but for what is changed there later", async () => {
    const [a, b] = [await addDevice(), await addDevice()];
    await a.addNote("一");
    await b.addNote("二");
    for (const device of [a, b, a, b]) await device.sync();
    expect(notesThere()).toEqual(expect.arrayContaining(["一", "二"]));

    await emptyCloud(connect(server), async () => {});
    await b.sync();
    expect(notesThere()).toEqual([]);
    expect((await b.notes()).sort()).toEqual(["一", "二"]);
    await b.addNote("三");
    await b.sync();
    expect(notesThere()).toEqual(["三"]);
  });

  it("sends none of it either if it had yet to see what others sent", async () => {
    const [a, b] = [await addDevice(), await addDevice()];
    await b.addNote("二");
    for (const device of [a, b, a]) await device.sync();
    await a.addNote("一");
    await a.sync();
    await emptyCloud(connect(server), async () => {});
    // Nor is there anything left of what they were.
    const notes = "SELECT value FROM sync_meta WHERE key LIKE 'changed_rows:%'";
    expect(server.prepare(notes).pluck().all().join()).not.toMatch(/[一二]/);
    await b.sync();
    expect(notesThere()).toEqual([]);
    expect(await b.notes()).toEqual(["二"]);
  });
});
