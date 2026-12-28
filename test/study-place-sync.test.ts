/** The place in a sequential list that several devices study, through the real sync engine. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type Database from "better-sqlite3";
import { setDataOwner } from "@/db/data-owner";
import { getUserDrizzle, type UserDrizzle } from "@/db/drizzle";
import { removeEntryFromList } from "@/lib/quick-bookmark";
import { deleteList } from "@/lib/delete-list";
import { answerInPlace, changeList, nextSequentialCards, undoInPlace } from "@/lib/study-place";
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
    expect(await this.engine.sync(this.db, connect(server), { userId: "me" })).toMatchObject({
      ok: true,
    });
    later();
  }

  async makeList(words: number, list = LIST) {
    await this.db.runAsync(
      "INSERT INTO lists (id, name, created_at, updated_at) VALUES (?, 'Own', ?, ?)",
      [list, now(), now()],
    );
    for (let id = 1; id <= words; id++) {
      await this.db.runAsync(
        "INSERT INTO list_entries (id, list_id, entry_id, added_at, position, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
        [list === LIST ? `w${id}` : `${list}${id}`, list, id, now(), id - 1, now()],
      );
    }
  }

  /** Words the dictionary on this device does not have. */
  lacks: number[] = [];

  private words = () =>
    nextSequentialCards(this.drizzle, LIST, 10, async (rows) =>
      rows.map(({ entry_id: word }) => (this.lacks.includes(word) ? null : word)),
    );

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
    await changeList(this.drizzle, LIST, (updatedAt) =>
      this.db.runAsync(`UPDATE lists SET ${sql}, updated_at = ?`, [updatedAt]),
    );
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

it("skips no word after a removal, in a list last changed by a clock that was ahead", async () => {
  await syncAll();
  const time = Date.now();
  vi.setSystemTime(time + 86_400_000);
  await a.change("name = 'New'");
  await a.sync();
  vi.setSystemTime(time);
  await b.sync();
  await b.study(5);
  await b.remove(1, 2);
  expect(await b.next()).toBe(6);
  await b.change("name = 'Newer'");
  await b.remove(3);
  expect(await b.next()).toBe(6);
  await syncAll();
  expect(await b.next()).toBe(6);
  for (const device of [a, b])
    expect(await device.list()).toMatchObject({ name: "Newer", place: 3 });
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

it.each([
  { studied: 5, removed: [1], more: 1 },
  { studied: 10, removed: [1, 2, 3, 4, 5], more: 5 },
])("moves on though as many words are passed as were removed: $removed", async (example) => {
  const { studied, removed, more } = example;
  await a.study(studied);
  await syncAll();
  await b.remove(...removed);
  await b.sync();
  await a.sync();
  await a.study(more);
  await syncAll();
  expect(await b.next()).toBe(studied + more + 1);
  expect(await a.next()).toBe(studied + more + 1);
});

it("moves on though both devices removed the same word", async () => {
  await a.study(5);
  await syncAll();
  await b.remove(1);
  await a.remove(1);
  await a.study(1);
  await syncAll();
  expect(await a.next()).toBe(7);
  expect(await b.next()).toBe(7);
});

it.each(["a", "b"])("stays when the list is renamed after a removal, on %s", async (name) => {
  await a.study(5);
  await syncAll();
  const device = name === "a" ? a : b;
  await device.remove(1, 2);
  await device.change("name = 'New'");
  await syncAll();
  expect(await a.next()).toBe(6);
  expect(await b.next()).toBe(6);
  expect(await b.list()).toMatchObject({ name: "New", place: 3 });
});

it("asks a word that only one dictionary lacks on that device once it has it", async () => {
  await syncAll();
  b.lacks = [2, 3];
  await b.study(2);
  await syncAll();
  expect(await a.next()).toBe(5);
  expect(await b.next()).toBe(5);
  b.lacks = [];
  expect(await b.next()).toBe(2);
  await b.study(2);
  expect(await b.next()).toBe(5);
});

it.each([true, false])(
  "keeps another device's progress when an answer is undone",
  async (correct) => {
    await a.study(3);
    later();
    const answer = await answerInPlace(a.drizzle, LIST, "w4", correct);
    await syncAll();
    await b.study(correct ? 5 : 6);
    await syncAll();
    await undoInPlace(a.drizzle, LIST, answer);
    await syncAll();
    expect(await b.next()).toBe(10);
    // The word whose answer was undone, and then on from the other device's place.
    expect(await a.next()).toBe(4);
    await a.study(1);
    expect(await a.next()).toBe(10);
  },
);

it("does not take another device's place for its own if a sync lands during an answer", async () => {
  await a.study(3);
  await syncAll();
  await b.study(5);
  await b.sync();
  const { run } = a.drizzle;
  vi.spyOn(a.drizzle, "run").mockImplementationOnce(((query: Parameters<typeof run>[0]) =>
    a.sync().then(() => run.call(a.drizzle, query))) as typeof run);
  await answerInPlace(a.drizzle, LIST, "w4", false);
  expect(await a.next()).toBe(4);
  await a.study(1);
  expect(await a.next()).toBe(9);
});

it("stays when an answer is refused after a removal and a rename", async () => {
  await a.study(3);
  await a.remove(1);
  await a.change("name = 'New'");
  a.db.runAsync = new Proxy(a.db.runAsync, {
    apply: (run, self, [sql, params]) =>
      /^update lists/i.test(sql)
        ? Promise.reject(new Error("Refused"))
        : run.call(self, sql, params),
  });
  later();
  await expect(answerInPlace(a.drizzle, LIST, "w4", true)).rejects.toThrow();
  expect(await a.next()).toBe(4);
});

it("can be deleted with its list while a sync writes what it pulled", async () => {
  await b.sync();
  await a.study(3);
  await a.sync();
  const { alone } = b.db;
  let deletion: Promise<void> | undefined;
  b.db.alone = (work) => {
    const written = alone(work);
    deletion ??= deleteList({ ...b.db, alone }, LIST);
    return written;
  };
  await a.makeList(3, "other");
  await a.sync();
  await b.sync();
  b.db.alone = alone;
  await deletion;
  expect(deletion).toBeDefined();
  await syncAll();
  for (const { db } of [a, b]) {
    const lists = await db.getAllAsync("SELECT id FROM lists WHERE deleted_at IS NULL");
    expect(lists).toEqual([{ id: "other" }]);
  }
});
