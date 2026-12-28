/** Cards made for words without one, on devices that sync through the real engine. */
import type { InStatement } from "@libsql/client/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type Database from "better-sqlite3";
import { addMissingCards, mergeCards } from "@/db/missing-cards";
import { getUserDrizzle } from "@/db/drizzle";
import { singleList } from "@/lib/list-scope";
import { addEntryToList } from "@/lib/quick-bookmark";
import type { CourseFrame } from "@/lib/rtk-course";
import { graduateFrames, lessonListId } from "@/lib/rtk-graduate";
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

/** What opening an SRS session does first. */
async function open({ db }: Pick<Device, "db">, listId: string) {
  await mergeCards(db, singleList(listId));
  await addMissingCards(db, listId);
}

/** Both devices open the list again, which is when a word's cards become one. */
async function settle(listId: string, ...devices: Device[]) {
  for (let round = 0; round < 2; round++) {
    for (const device of devices) await device.sync();
    for (const device of devices) await open(device, listId);
  }
  for (const device of devices) await device.sync();
}

describe("opening a list while its cards are still to come", () => {
  const cutOff = async () => {
    throw new Error("Network request failed");
  };

  it("leaves none beside them, during the sync", async () => {
    const [a, b] = [await addDevice(), await addDevice()];
    await makeOwnList(a);
    await a.sync();
    await b.sync(() => open(b, "own"));
    await open(b, "own");
    expect(await cards(b, "own")).toEqual(["1:9", "2:0", "3:0"]);
  });

  it("leaves none beside them, after a sync that was cut off", async () => {
    const [a, b] = [await addDevice(), await addDevice()];
    await makeOwnList(a);
    await a.sync();
    expect((await b.sync(cutOff)).ok).toBe(false);
    await open(b, "own");
    expect(await cards(b, "own")).toEqual(["1:0", "2:0", "3:0"]);
    await b.sync();
    await open(b, "own");
    expect(await cards(b, "own")).toEqual(["1:9", "2:0", "3:0"]);
  });

  it("keeps the longer history of a word studied before its card came", async () => {
    const [a, b] = [await addDevice(), await addDevice()];
    await makeOwnList(a);
    await a.sync();
    await b.sync(cutOff);
    await open(b, "own");
    await study(b, "own", 1, 1);
    await study(b, "own", 2, 1);
    await settle("own", a, b);
    expect(await cards(a, "own")).toEqual(["1:9", "2:1", "3:0"]);
    expect(await cards(b, "own")).toEqual(["1:9", "2:1", "3:0"]);
  });
});

describe("a default list opened on two devices", () => {
  it.each([
    [2, ["1:9", "2:4", "3:0"]],
    [1, ["1:9", "2:0", "3:0"]], // the same word on both
  ])("keeps the progress of both (word %i on the second)", async (word, expected) => {
    const [a, b] = [await addDevice(), await addDevice()];
    await open(a, DEFAULT);
    await study(a, DEFAULT, 1);
    await a.sync();
    await open(b, DEFAULT); // later, and offline
    await study(b, DEFAULT, word, 4);
    await settle(DEFAULT, b, a);
    for (const device of [a, b]) expect(await cards(device, DEFAULT)).toEqual(expected);
  });

  it("has one card for each word once both have synced", async () => {
    const [a, b] = [await addDevice(), await addDevice()];
    await open(a, DEFAULT);
    await open(b, DEFAULT);
    await settle(DEFAULT, a, b);
    expect(await cards(a, DEFAULT)).toEqual(["1:0", "2:0", "3:0"]);
    expect(await cards(b, DEFAULT)).toEqual(["1:0", "2:0", "3:0"]);
  });

  it("begins again after its cards were deleted, without undoing what was studied since", async () => {
    const [a, b] = [await addDevice(), await addDevice()];
    await open(a, DEFAULT);
    for (const word of WORDS) await study(a, DEFAULT, word);
    await a.sync();
    await b.sync();
    later();
    const at = new Date().toISOString();
    await b.db.runAsync("UPDATE srs_cards SET deleted_at = ?, updated_at = ?", [at, at]);
    await b.sync();
    await a.sync();
    await open(b, DEFAULT);
    await study(b, DEFAULT, 1, 5);
    later();
    await open(a, DEFAULT);
    await settle(DEFAULT, b, a);
    expect(await cards(a, DEFAULT)).toEqual(["1:5", "2:0", "3:0"]);
    expect(await cards(b, DEFAULT)).toEqual(["1:5", "2:0", "3:0"]);
  });
});

describe("a kanji crowned on two devices", () => {
  const LESSON = lessonListId(1);
  const addLesson = async () => {
    const device = await addDevice();
    const { db } = device;
    await db.runAsync(
      "INSERT INTO lists (id, name, is_default, created_at, updated_at) VALUES (?, 'L', 1, '', '')",
      [LESSON],
    );
    await db.runAsync(
      `INSERT INTO list_entries (id, list_id, entry_id, kanji_literal, added_at)
       SELECT 'k' || entry_id, ?, 0, entry_id, '' FROM list_entries`,
      [LESSON],
    );
    return device;
  };
  const crown = (device: Device, literal: string) =>
    graduateFrames(
      getUserDrizzle(device.db),
      [{ literal, index: Number(literal) }] as CourseFrame[],
      1,
    );
  const kanji = async ({ db }: Device) =>
    (
      await db.getAllAsync<{ card: string }>(
        `SELECT kanji_literal || ':' || reps AS card FROM srs_cards
         WHERE list_id = ? AND deleted_at IS NULL ORDER BY 1`,
        [LESSON],
      )
    ).map((row) => row.card);

  it("is sent, though its lesson was opened as a list before", async () => {
    const [a, b] = [await addLesson(), await addLesson()];
    await crown(a, "1");
    await a.sync();
    await open(b, LESSON);
    await b.sync();
    await crown(b, "2");
    await b.sync();
    await a.sync();
    await open(b, LESSON);
    expect(await kanji(a)).toEqual(["1:0", "2:0"]);
    expect(await kanji(b)).toEqual(["1:0", "2:0", "3:0"]);
  });

  it("keeps what one of them had studied", async () => {
    const [a, b] = [await addLesson(), await addLesson()];
    await crown(a, "1");
    await study(a, LESSON, 0);
    await a.sync();
    await crown(b, "1"); // later, and before its first sync
    await settle(LESSON, b, a);
    expect(await kanji(a)).toEqual(["1:9"]);
    expect(await kanji(b)).toEqual(["1:9"]);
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
  await open({ db }, DEFAULT);
  await db.runAsync("UPDATE srs_cards SET updated_at = 'studied' WHERE entry_id < 4000");
  await db.runAsync("DELETE FROM srs_cards WHERE entry_id >= 4000");
  const started = performance.now();
  await open({ db }, DEFAULT);
  expect(performance.now() - started).toBeLessThan(150);
  expect(await cards({ db } as Device, DEFAULT)).toHaveLength(8003);
});
