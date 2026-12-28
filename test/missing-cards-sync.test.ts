/** Cards made for words without one, on devices that sync through the real engine. */
import type { InStatement } from "@libsql/client/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type Database from "better-sqlite3";
import { addMissingCards } from "@/db/missing-cards";
import { getUserDrizzle } from "@/db/drizzle";
import { addEntryToList } from "@/lib/quick-bookmark";
import { connect, createSyncServer } from "./sync-server";
import { createTestDb } from "./test-db";

vi.mock("@/lib/sentry", () => ({ captureException: () => {} }));

const DEFAULT = "default-jlpt-n5-words";
const WORDS = [1, 2, 3];

let server: Database.Database;

interface Device {
  db: ReturnType<typeof createTestDb>;
  sync: (atCards?: () => Promise<void>) => Promise<{ ok: boolean }>;
}

const later = (ms = 1000) => vi.setSystemTime(Date.now() + ms);

/** `atCards` runs when the words are here and their cards are about to be asked for. */
async function addDevice(): Promise<Device> {
  vi.resetModules(); // the engine caches the server's columns per device
  const { sync } = await import("@/db/sync-engine");
  const db = createTestDb();
  await db.runAsync(
    "INSERT INTO lists (id, name, is_default, created_at, updated_at) VALUES (?, 'N5', 1, '', '')",
    [DEFAULT],
  );
  for (const id of WORDS) {
    await db.runAsync(
      "INSERT INTO list_entries (id, list_id, entry_id, added_at, position) VALUES (?, ?, ?, '', ?)",
      [Math.random().toString(36), DEFAULT, id, id],
    );
  }
  return {
    db,
    sync: async (atCards) => {
      later();
      const client = connect(server);
      const execute = client.execute.bind(client);
      client.execute = (async (statement: InStatement) => {
        const sql = typeof statement === "string" ? statement : statement.sql;
        if (/^SELECT .* FROM srs_cards /.test(sql)) await atCards?.();
        return execute(statement);
      }) as typeof client.execute;
      const result = await sync(db, client);
      later();
      return result;
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-03-10T10:00:00Z"), toFake: ["Date"] });
  server = createSyncServer();
});
afterEach(() => vi.useRealTimers());

/** A list of the user's own, with word 1 studied. */
async function makeOwnList(device: Device) {
  const at = new Date().toISOString();
  await device.db.runAsync(
    "INSERT INTO lists (id, name, created_at, updated_at) VALUES ('own', 'Own', ?, ?)",
    [at, at],
  );
  for (const id of WORDS) await addEntryToList(getUserDrizzle(device.db), id, "own");
  await study(device, "own", 1);
}

async function study({ db }: Device, listId: string, entryId: number, reps = 9) {
  later();
  await db.runAsync(
    "UPDATE srs_cards SET state = 2, reps = ?, updated_at = ? WHERE list_id = ? AND entry_id = ?",
    [reps, new Date().toISOString(), listId, entryId],
  );
}

/** Word and answers of every card a list has. */
const cards = async ({ db }: Device, listId: string) =>
  (
    await db.getAllAsync<{ entry_id: number; reps: number }>(
      "SELECT entry_id, reps FROM srs_cards WHERE list_id = ? AND deleted_at IS NULL ORDER BY entry_id, reps",
      [listId],
    )
  ).map((row) => `${row.entry_id}:${row.reps}`);

const open = ({ db }: Device, listId: string) => addMissingCards(db, listId, true);

describe("opening a list while its cards are still to come", () => {
  it("makes none beside them, during the sync", async () => {
    const [a, b] = [await addDevice(), await addDevice()];
    await makeOwnList(a);
    await a.sync();
    await b.sync(() => open(b, "own"));
    await open(b, "own");
    expect(await cards(b, "own")).toEqual(["1:9", "2:0", "3:0"]);
  });

  it("makes none beside them, after a sync that was cut off", async () => {
    const [a, b] = [await addDevice(), await addDevice()];
    await makeOwnList(a);
    await a.sync();
    const cutOff = await b.sync(async () => {
      throw new Error("Network request failed");
    });
    expect(cutOff.ok).toBe(false);
    expect(
      await b.db.getAllAsync("SELECT id FROM list_entries WHERE list_id = 'own'"),
    ).toHaveLength(3);
    await open(b, "own");
    await b.sync();
    await open(b, "own");
    expect(await cards(b, "own")).toEqual(["1:9", "2:0", "3:0"]);
  });
});

describe("a default list opened on two devices", () => {
  it("keeps the progress of the one that studied it, whichever opened it later", async () => {
    const [a, b] = [await addDevice(), await addDevice()];
    await open(a, DEFAULT);
    await study(a, DEFAULT, 1);
    await open(b, DEFAULT); // later, and offline
    await a.sync();
    await b.sync();
    await study(b, DEFAULT, 2, 4);
    await b.sync();
    await a.sync();
    for (const device of [a, b]) {
      expect(await cards(device, DEFAULT)).toEqual(["1:9", "2:4", "3:0"]);
    }
  });

  it("drops its unstudied card for one that an earlier version made", async () => {
    const [a, b] = [await addDevice(), await addDevice()];
    await a.db.runAsync(
      `INSERT INTO srs_cards (id, entry_id, list_id, due, stability, difficulty, elapsed_days,
         scheduled_days, reps, lapses, state, created_at, updated_at)
       VALUES ('random', 1, ?, '', 0, 0, 0, 0, 0, 0, 0, '', ?)`,
      [DEFAULT, new Date().toISOString()],
    );
    await study(a, DEFAULT, 1);
    await open(b, DEFAULT);
    for (const device of [a, b, a, b]) await device.sync();
    await open(b, DEFAULT);
    expect(await cards(b, DEFAULT)).toEqual(["1:9", "2:0", "3:0"]);
  });

  it("has one card for each word once both have synced", async () => {
    const [a, b] = [await addDevice(), await addDevice()];
    await open(a, DEFAULT);
    await open(b, DEFAULT);
    for (const device of [a, b, a, b]) await device.sync();
    expect(await cards(a, DEFAULT)).toEqual(["1:0", "2:0", "3:0"]);
    expect(await cards(b, DEFAULT)).toEqual(["1:0", "2:0", "3:0"]);
  });
});

describe("a word whose card is lost", () => {
  it("gets one after the next sync, or at once without an account", async () => {
    const a = await addDevice();
    await makeOwnList(a);
    await a.db.runAsync("DELETE FROM srs_cards WHERE entry_id = 2");
    await open(a, "own");
    expect(await cards(a, "own")).toEqual(["1:9", "3:0"]);
    await a.sync();
    await open(a, "own");
    expect(await cards(a, "own")).toEqual(["1:9", "2:0", "3:0"]);

    await a.db.runAsync("DELETE FROM srs_cards WHERE entry_id = 3");
    await a.db.runAsync("DELETE FROM sync_meta");
    await addMissingCards(a.db, "own", false);
    expect(await cards(a, "own")).toEqual(["1:9", "2:0", "3:0"]);
  });

  it("gets it back from the beginning if it was deleted, on every device", async () => {
    const [a, b] = [await addDevice(), await addDevice()];
    await open(a, DEFAULT);
    await study(a, DEFAULT, 1);
    const at = new Date().toISOString();
    await a.db.runAsync("UPDATE srs_cards SET deleted_at = ?, updated_at = ? WHERE entry_id = 1", [
      at,
      at,
    ]);
    await a.sync();
    await b.sync();
    later();
    await open(a, DEFAULT);
    await a.sync();
    await b.sync();
    expect(await cards(a, DEFAULT)).toEqual(["1:0", "2:0", "3:0"]);
    expect(await cards(b, DEFAULT)).toEqual(["1:0"]);
  });
});

it("does not hold up a list of thousands", async () => {
  const { db } = await addDevice();
  const words = JSON.stringify(Array.from({ length: 8000 }, (_, i) => i + 10));
  await db.runAsync(
    `INSERT INTO list_entries (id, list_id, entry_id, added_at)
     SELECT 'w' || value, ?, value, '' FROM json_each(?)`,
    [DEFAULT, words],
  );
  await addMissingCards(db, DEFAULT, false);
  await db.runAsync("UPDATE srs_cards SET updated_at = 'studied' WHERE entry_id < 4000");
  await db.runAsync("DELETE FROM srs_cards WHERE entry_id >= 4000");
  const started = performance.now();
  await addMissingCards(db, DEFAULT, false);
  expect(performance.now() - started).toBeLessThan(150);
  expect(await cards({ db } as Device, DEFAULT)).toHaveLength(8003);
});
