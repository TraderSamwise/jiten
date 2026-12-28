/** The place in a sequential list that several devices study, through the real sync engine. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type Database from "better-sqlite3";
import { setDataOwner } from "@/db/data-owner";
import { getUserDrizzle, type UserDrizzle } from "@/db/drizzle";
import { removeEntryFromList } from "@/lib/quick-bookmark";
import { answerInPlace, nextSequentialCards } from "@/lib/study-place";
import { connect, createSyncServer } from "./sync-server";
import { createTestDb } from "./test-db";

vi.mock("@/lib/sentry", () => ({ captureException: () => {} }));

const LIST = "own";
let server: Database.Database;

const now = () => new Date().toISOString();
const later = () => vi.setSystemTime(Date.now() + 1000);

class Device {
  readonly db = createTestDb();
  readonly drizzle: UserDrizzle = getUserDrizzle(this.db);

  private constructor(private engine: typeof import("@/db/sync-engine")) {}

  static async add() {
    vi.resetModules(); // the engine caches the server's columns per device
    const device = new Device(await import("@/db/sync-engine"));
    await setDataOwner(device.db, "me");
    return device;
  }

  async sync() {
    later();
    await this.engine.sync(this.db, connect(server), { userId: "me" });
    later();
  }

  async makeList(words: number) {
    await this.db.runAsync(
      "INSERT INTO lists (id, name, created_at, updated_at) VALUES (?, 'Own', ?, ?)",
      [LIST, now(), now()],
    );
    for (let id = 1; id <= words; id++) {
      await this.db.runAsync(
        "INSERT INTO list_entries (id, list_id, entry_id, added_at, position, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
        [`w${id}`, LIST, id, now(), id - 1, now()],
      );
    }
  }

  private words = () =>
    nextSequentialCards(this.drizzle, LIST, 10, async (rows) => rows.map((row) => row.entry_id));

  /** The word a session would ask first. */
  next = async () => (await this.words())[0];

  /** Answers that many words, from the next one on. */
  async study(count: number, correct = true) {
    for (let i = 0; i < count; i++) {
      later();
      await answerInPlace(this.drizzle, LIST, `w${await this.next()}`, correct);
    }
  }

  async remove(...words: number[]) {
    for (const word of words) {
      later();
      await removeEntryFromList(this.drizzle, word, LIST);
    }
  }

  async change(sql: string) {
    later();
    await this.db.runAsync(`UPDATE lists SET ${sql}, updated_at = ?`, [now()]);
  }

  list = () =>
    this.db.getFirstAsync("SELECT name, flashcard_mode, study_position AS place FROM lists");
}

let a: Device;
let b: Device;

const syncAll = async () => {
  for (const device of [a, b, a, b]) await device.sync();
};

beforeEach(async () => {
  vi.useFakeTimers({ now: new Date("2026-03-10T10:00:00Z"), toFake: ["Date"] });
  vi.spyOn(console, "log").mockImplementation(() => {});
  server = createSyncServer();
  a = await Device.add();
  b = await Device.add();
  await a.makeList(60);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("follows a word removed after it was studied, on a device that did not study it", async () => {
  await a.study(5);
  await a.remove(1, 2);
  await syncAll();
  expect(await b.next()).toBe(6);
  expect(await a.next()).toBe(6);
});

it("is not taken back by a removal on a device that has yet to sync", async () => {
  await a.study(5);
  await syncAll();
  await a.study(40);
  await a.sync();
  await b.remove(1);
  await syncAll();
  expect(await a.next()).toBe(46);
  // Which words the count is about, B can only tell from the dates: it removed 1 later.
  expect(await b.next()).toBe(46);
});

it("does not lose new settings to a removal on a device that has yet to sync", async () => {
  await syncAll();
  await a.change("name = 'New', flashcard_mode = 'simple_srs'");
  await a.sync();
  await b.remove(1);
  await syncAll();
  expect(await a.list()).toMatchObject({ name: "New", flashcard_mode: "simple_srs" });
  expect(await b.list()).toEqual(await a.list());
});

it("is another device's though the count is the same", async () => {
  await a.study(5);
  await syncAll();
  await b.remove(1, 2);
  await b.study(2);
  expect(await b.list()).toMatchObject({ place: 5 });
  await syncAll();
  expect(await a.next()).toBe(8);
  await a.study(1);
  await syncAll();
  expect(await b.next()).toBe(9);
});

it("stays on the device that studied when others remove words", async () => {
  await a.study(5);
  await syncAll();
  await b.remove(1, 5, 6);
  await syncAll();
  expect(await a.next()).toBe(7);
  await a.study(1);
  await syncAll();
  expect(await b.next()).toBe(8);
});

it("asks failed words again only on the device they were failed on", async () => {
  await a.study(1, false);
  await answerInPlace(a.drizzle, LIST, "w2", true);
  await syncAll();
  expect(await a.next()).toBe(1);
  expect(await b.next()).toBe(3);
});
