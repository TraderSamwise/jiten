/**
 * The place and the settings of the built-in lists on several devices, through the real engine.
 * The dictionaries of the devices have the words in opposite orders, as a place is a number of
 * words and says nothing without them.
 */
import Database from "better-sqlite3";
import type { Client } from "@libsql/client/web";
import type * as SQLite from "expo-sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { attemptBackup, importBackup } from "@/lib/data-backup";
import { makeDefaultListId, seedDefaultListsIfNeeded } from "@/lib/seed-default-lists";
import {
  answerInPlace,
  changeList,
  countStudied,
  nextSequentialCards,
  type SequentialRow,
} from "@/lib/study-place";
import { oldSync } from "@/test/old-app";
import { connect, createSyncServer } from "@/test/sync-server";
import { createTestDb } from "@/test/test-db";
import { setDataOwner } from "./data-owner";
import { getUserDrizzle } from "./drizzle";
import { addMissingCards } from "./missing-cards";
import { deleteSelectedData, resetLocalUserData } from "./sync-helpers";
import { hasUnsentChanges } from "./unsent-changes";
import type { WrappedUserDb } from "./user-db";

vi.mock("@/components/GlobalErrorHandler", () => ({ notifyDbError: () => {} }));
vi.mock("@/lib/sentry", () => ({ captureException: () => {} }));

const WORDS = Array.from({ length: 60 }, (_, i) => i + 1);
const KANJI = [..."日月火水木金土山川田"];
const LISTS = ["JLPT N5 Words", "JLPT N5 Kanji", "Jouyou Grade 1"].map(makeDefaultListId);
const [N5] = LISTS;

/** One with the words and kanji in this order, by the app's own queries. */
function dictionary(words: number[], kanji: string[]): SQLite.SQLiteDatabase {
  const db = new Database(":memory:");
  db.exec(`CREATE TABLE entries (id INTEGER PRIMARY KEY, priority INTEGER, jlpt_level INTEGER);
    CREATE TABLE kanji_characters (literal TEXT, frequency_rank INTEGER, jlpt_level INTEGER, grade INTEGER)`);
  words.forEach((id, i) => db.prepare("INSERT INTO entries VALUES (?, ?, 5)").run(id, -i));
  kanji.forEach((literal, i) =>
    db.prepare("INSERT INTO kanji_characters VALUES (?, ?, 5, 1)").run(literal, i),
  );
  return {
    getAllAsync: async (sql: string, params: unknown[] = []) => db.prepare(sql).all(...params),
    getFirstAsync: async (sql: string, params: unknown[] = []) =>
      db.prepare(sql).get(...params) ?? null,
  } as unknown as SQLite.SQLiteDatabase;
}
const OLD = dictionary(WORDS, KANJI);
const NEW = dictionary(WORDS.toReversed(), KANJI.toReversed());

type Word = number | string;
interface Device {
  db: ReturnType<typeof createTestDb>;
  dict: SQLite.SQLiteDatabase;
  sync: () => Promise<void>;
}

let server: Database.Database;
let opened: { close: () => void }[];

const pass = (ms: number) => vi.setSystemTime(Date.now() + ms);
const now = () => new Date().toISOString();

async function addDevice(dict: SQLite.SQLiteDatabase): Promise<Device> {
  // The engine keeps some of what it knows in the module, and each device has its own.
  vi.resetModules();
  const { sync } = await import("./sync-engine");
  const db = createTestDb();
  opened.push(db);
  await setDataOwner(db, "me");
  return {
    db,
    dict,
    sync: async () => {
      pass(1000);
      expect(await sync(db, connect(server), { userId: "me" })).toMatchObject({ ok: true });
      pass(1000);
    },
  };
}

/** As a page does that needs the lists. */
async function visitLists({ db, dict }: Device) {
  pass(1000);
  await seedDefaultListsIfNeeded(db, dict);
  pass(1000);
}

const wordOf = ({ entry_id, kanji_literal }: SequentialRow): Word => kanji_literal ?? entry_id;
const ask = ({ db }: Device, list: string, limit: number) =>
  nextSequentialCards(getUserDrizzle(db), list, limit, async (rows) => rows);

/** Passes the next words of a list, and says which. */
async function study(device: Device, list: string, limit: number): Promise<Word[]> {
  const rows = await ask(device, list, limit);
  for (const { id } of rows) {
    pass(1000);
    await answerInPlace(getUserDrizzle(device.db), list, id, true);
  }
  return rows.map(wordOf);
}

async function passed({ db }: Device, list: string): Promise<Word[]> {
  const rows = await db.getAllAsync<SequentialRow>(
    `SELECT id, entry_id, kanji_literal FROM list_entries WHERE list_id = ? AND deleted_at IS NULL
     ORDER BY position, added_at, id LIMIT ?`,
    [list, await countStudied(getUserDrizzle(db), list)],
  );
  return rows.map(wordOf);
}

const setNew = ({ db }: Device, list: string, count: number) =>
  changeList(getUserDrizzle(db), list, (at) =>
    db.runAsync("UPDATE lists SET new_per_session = ?, updated_at = ? WHERE id = ?", [
      count,
      at,
      list,
    ]),
  );
const read = (db: Pick<WrappedUserDb, "getFirstAsync">, list: string) =>
  db.getFirstAsync<{ place: number; perSession: number }>(
    "SELECT study_position AS place, new_per_session AS perSession FROM lists WHERE id = ?",
    [list],
  );
function inCloud(list: string) {
  const row = server.prepare("SELECT * FROM built_in_lists WHERE id = ?").get(list) as any;
  return { place: row.place, words: row.words, ...JSON.parse(row.settings) };
}
const countInCloud = (table: string) =>
  (server.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2027, 0, 1) });
  for (const level of ["log", "warn", "error"] as const)
    vi.spyOn(console, level).mockImplementation(() => {});
  opened = [];
  server = createSyncServer();
  opened.push(server);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const db of opened) db.close();
});

describe.each(LISTS)("the place in %s", (list) => {
  it.each([
    ["before", true],
    ["after", false],
  ])("is at the same words on a device that made the list %s it heard", async (_, isMade) => {
    const a = await addDevice(OLD);
    await visitLists(a);
    const first = await study(a, list, 4);
    await a.sync();

    const b = await addDevice(NEW);
    if (isMade) await visitLists(b);
    await b.sync();
    if (!isMade) await visitLists(b);
    expect(await passed(b, list)).toEqual(first);

    const second = await study(b, list, 3);
    expect(first.filter((word) => second.includes(word))).toEqual([]);
    await b.sync();
    await a.sync();
    expect(await passed(a, list)).toEqual([...first, ...second]);
    const third = await study(a, list, 2);
    await a.sync();
    await b.sync();
    expect(await passed(b, list)).toEqual([...first, ...second, ...third]);
    for (const { db } of [a, b])
      expect(
        await db.getFirstAsync(
          `SELECT COUNT(*) - COUNT(DISTINCT entry_id || COALESCE(kanji_literal, '')) AS doubled,
             COUNT(DISTINCT position) = COUNT(*) AS placed FROM list_entries WHERE list_id = ?`,
          [list],
        ),
      ).toEqual({ doubled: 0, placed: 1 });
  });
});

describe("a built-in list in the cloud", () => {
  it("is there once it was changed, with only the words up to the place", async () => {
    const a = await addDevice(OLD);
    await visitLists(a);
    await a.sync();
    expect(countInCloud("built_in_lists")).toBe(0);
    await study(a, N5, 3);
    await a.sync();
    expect(inCloud(N5)).toMatchObject({ place: 3, words: "[1,2,3]" });
    expect(["built_in_lists", "lists", "list_entries"].map(countInCloud)).toEqual([1, 0, 0]);
  });

  it("brings a word that the dictionary here has in no such list", async () => {
    const a = await addDevice(dictionary([900, ...WORDS], KANJI));
    await visitLists(a);
    const words = await study(a, N5, 2);
    await a.sync();
    const b = await addDevice(NEW);
    await visitLists(b);
    await b.sync();
    expect(words).toEqual([900, 1]);
    expect(await passed(b, N5)).toEqual(words);
    expect((await ask(b, N5, 1)).map(wordOf)).toEqual([60]);
  });

  it("leaves new cards alone where the order stays the same", async () => {
    const a = await addDevice(OLD);
    await visitLists(a);
    const b = await addDevice(OLD);
    await visitLists(b);
    await addMissingCards(b.db, N5);
    await study(a, N5, 3);
    await a.sync();
    await b.sync();
    const cards = "SELECT COUNT(*) AS n FROM srs_cards WHERE list_id = ?";
    expect(await b.db.getFirstAsync(cards, [N5])).toEqual({ n: WORDS.length });
  });

  it("counts as a change that was not sent until it is there", async () => {
    const a = await addDevice(OLD);
    await visitLists(a);
    await a.sync();
    await a.db.runAsync(
      "INSERT OR REPLACE INTO sync_meta VALUES ('unsent_changes_queued', '1'), ('last_sync_completed_at', ?)",
      [now()],
    );
    expect(await hasUnsentChanges(a.db)).toBe(false);
    await study(a, N5, 1);
    expect(await hasUnsentChanges(a.db)).toBe(true);
  });
});

describe("two devices that never told each other of a list", () => {
  /** As a device is after the update, with a place from before. */
  async function fromBefore(dict: SQLite.SQLiteDatabase, words: number, perSession: number) {
    const device = await addDevice(dict);
    await device.sync();
    await visitLists(device);
    await study(device, N5, words);
    await setNew(device, N5, perSession);
    await device.db.runAsync("UPDATE sync_meta SET value = ? WHERE key = 'last_pushed_at'", [
      new Date(Date.now() + 1).toISOString(),
    ]);
    pass(3_600_000);
    return device;
  }

  it.each([
    ["phone", "website"],
    ["website", "phone"],
  ])("keep the larger place and the later settings if the %s syncs first", async (...order) => {
    const phone = await fromBefore(OLD, 30, 5);
    const words = await passed(phone, N5);
    const website = await fromBefore(NEW, 0, 20);
    const devices = { phone, website };
    for (const name of [...order, ...order, ...order]) {
      await devices[name as keyof typeof devices].sync();
      expect((await read(phone.db, N5))!.place).toBe(30);
    }
    for (const device of [phone, website]) {
      expect(await read(device.db, N5)).toEqual({ place: 30, perSession: 20 });
      expect(await passed(device, N5)).toEqual(words);
    }
    expect(inCloud(N5)).toMatchObject({ place: 30, new_per_session: 20 });
  });

  it.each([true, false])(
    "keep the larger place with its own settings if those are the later ones (phone first: %s)",
    async (isPhoneFirst) => {
      const website = await fromBefore(NEW, 2, 20);
      const phone = await fromBefore(OLD, 30, 5);
      const words = await passed(phone, N5);
      const order = isPhoneFirst ? [phone, website] : [website, phone];
      for (const device of [...order, ...order]) await device.sync();
      for (const device of order) {
        expect(await read(device.db, N5)).toEqual({ place: 30, perSession: 5 });
        expect(await passed(device, N5)).toEqual(words);
      }
    },
  );

  it("go by the later change from then on, also to a smaller place", async () => {
    const phone = await fromBefore(OLD, 30, 5);
    const website = await fromBefore(NEW, 10, 20);
    for (const device of [phone, website, phone]) await device.sync();
    await website.db.runAsync("UPDATE lists SET study_position = 0, updated_at = ? WHERE id = ?", [
      now(),
      N5,
    ]);
    await website.sync();
    await phone.sync();
    expect(await read(phone.db, N5)).toMatchObject({ place: 0 });
    await resetLocalUserData(phone.db);
    await phone.sync();
    expect(await read(phone.db, N5)).toMatchObject({ place: 0 });
  });

  it("lose nothing if the first sync breaks off", async () => {
    const phone = await fromBefore(OLD, 30, 5);
    const website = await fromBefore(NEW, 0, 20);
    await website.sync();
    const turso = connect(server);
    const broken = new Proxy(turso, {
      get: (target, key) =>
        key === "migrate"
          ? async () => {
              throw new TypeError("Network request failed");
            }
          : Reflect.get(target, key).bind(target),
    }) as Client;
    const { sync } = await import("./sync-engine");
    expect(await sync(phone.db, broken, { userId: "me" })).toMatchObject({ ok: false });
    expect(await read(phone.db, N5)).toEqual({ place: 30, perSession: 20 });
    await phone.sync();
    await website.sync();
    expect(await read(website.db, N5)).toEqual({ place: 30, perSession: 20 });
  });
});

describe("deleting the lists", () => {
  const deleteLists = async ({ db }: Device) => {
    pass(1000);
    await deleteSelectedData(db, null, new Set(["lists"]));
    pass(1000);
  };
  async function twoDevices() {
    const a = await addDevice(OLD);
    const b = await addDevice(NEW);
    for (const device of [a, b]) await visitLists(device);
    await study(a, N5, 5);
    await a.sync();
    await b.sync();
    expect(await read(b.db, N5)).toMatchObject({ place: 5 });
    return [a, b];
  }

  it.each([true, false])(
    "begins them anew on every device (made again before the sync: %s)",
    async (isMadeBefore) => {
      const [a, b] = await twoDevices();
      await deleteLists(a);
      if (isMadeBefore) await visitLists(a);
      for (const device of [a, b, a, b]) await device.sync();
      await visitLists(a);
      const c = await addDevice(NEW);
      await c.sync();
      await visitLists(c);
      for (const { db } of [a, b, c]) {
        expect(await read(db, N5)).toMatchObject({ place: 0 });
        expect(
          await db.getFirstAsync("SELECT COUNT(*) AS n FROM lists WHERE deleted_at IS NOT NULL"),
        ).toEqual({ n: 0 });
      }
      expect((await ask(b, N5, 60)).length).toBe(60);
    },
  );

  it("keeps what was studied since", async () => {
    const [a, b] = await twoDevices();
    await deleteLists(a);
    await visitLists(a);
    const words = await study(a, N5, 2);
    for (const device of [a, b, a]) await device.sync();
    for (const device of [a, b]) expect(await passed(device, N5)).toEqual(words);
  });

  it("is undone by a backup, on every device", async () => {
    const [a, b] = await twoDevices();
    const words = await passed(a, N5);
    const file = JSON.stringify({ version: 1, tables: (await attemptBackup(a.db)).tables });
    await deleteLists(a);
    await visitLists(a);
    for (const device of [a, b]) await device.sync();
    pass(3_600_000);
    await importBackup(a.db, file);
    for (const device of [a, b, a]) await device.sync();
    for (const device of [a, b]) expect(await passed(device, N5)).toEqual(words);
  });

  it("is a change that was not sent until the cloud knows", async () => {
    const [a] = await twoDevices();
    await a.db.runAsync(
      "INSERT OR REPLACE INTO sync_meta VALUES ('unsent_changes_queued', '1'), ('last_sync_completed_at', ?)",
      [now()],
    );
    expect(await hasUnsentChanges(a.db)).toBe(false);
    await deleteLists(a);
    await visitLists(a);
    expect(await hasUnsentChanges(a.db)).toBe(true);
  });
});

it("is left alone by an app from before, which keeps a place that it never sent", async () => {
  const old = createTestDb();
  opened.push(old);
  await seedDefaultListsIfNeeded(old, NEW);
  await old.runAsync("UPDATE lists SET study_position = 9, updated_at = ? WHERE id = ?", [
    now(),
    N5,
  ]);
  const a = await addDevice(OLD);
  await visitLists(a);
  await study(a, N5, 5);
  await a.sync();
  const sent = inCloud(N5);
  for (let i = 0; i < 2; i++) {
    pass(1000);
    await oldSync(old, connect(server));
  }
  expect(await read(old, N5)).toMatchObject({ place: 9 });
  expect(inCloud(N5)).toEqual(sent);
  await a.sync();
  expect(await read(a.db, N5)).toMatchObject({ place: 5 });
});
