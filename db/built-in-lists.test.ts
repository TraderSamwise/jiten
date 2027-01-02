/**
 * The place and the settings of the built-in lists on several devices, through the real engine.
 * The dictionaries of the devices have the words in opposite orders, as a place is a number of
 * words and says nothing without them.
 */
import Database from "better-sqlite3";
import type { Client } from "@libsql/client/web";
import type * as SQLite from "expo-sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { importBackup } from "@/lib/data-backup";
import { attemptBackup } from "@/test/backup";
import { makeDefaultListId, seedDefaultListsIfNeeded } from "@/lib/seed-default-lists";
import {
  answerInPlace,
  changeList,
  countStudied,
  nextSequentialCards,
  readOrderProgress,
  type SequentialRow,
  startOver,
} from "@/lib/study-place";
import { oldSync } from "@/test/old-app";
import { connect, createSyncServer } from "@/test/sync-server";
import { createMigratedDb, createTestDb, withStatements } from "@/test/test-db";
import { changeDataOwner, setDataOwner } from "./data-owner";
import { getUserDrizzle } from "./drizzle";
import { addMissingCards } from "./missing-cards";
import {
  deleteSelectedData,
  resetLocalUserData,
  softDelete,
  takeNothingAsSent,
  wipeAccountData,
} from "./sync-helpers";
import { hasUnsentChanges } from "./unsent-changes";
import type { WrappedUserDb } from "./user-db";

vi.mock("@/components/GlobalErrorHandler", () => ({ notifyDbError: () => {} }));
vi.mock("@/lib/sentry", () => ({ captureException: () => {} }));

const WORDS = Array.from({ length: 60 }, (_, i) => i + 1);
const KANJI = [..."日月火水木金土山川田"];
const LISTS = ["JLPT N5 Words", "JLPT N5 Kanji", "Jouyou Grade 1"].map(makeDefaultListId);
const [N5] = LISTS;

/** One with the words and kanji in this order, by the app's own queries, or with these ranks. */
function dictionary(words: number[], kanji: string[], ranked?: number[]): SQLite.SQLiteDatabase {
  const db = new Database(":memory:");
  db.exec(`CREATE TABLE entries (id INTEGER PRIMARY KEY, priority INTEGER, jlpt_level INTEGER);
    CREATE TABLE kanji_characters (literal TEXT, frequency_rank INTEGER, jlpt_level INTEGER, grade INTEGER)`);
  words.forEach((id, i) => db.prepare("INSERT INTO entries VALUES (?, ?, 5)").run(id, -i));
  if (ranked) {
    db.exec("ALTER TABLE entries ADD COLUMN list_rank INTEGER");
    ranked.forEach((id, i) =>
      db.prepare("UPDATE entries SET list_rank = ? WHERE id = ?").run(i + 1, id),
    );
  }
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
const MIDDLE_FIRST = dictionary([...WORDS.slice(20), ...WORDS.slice(0, 20)], KANJI);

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

async function addDevice(
  dict: SQLite.SQLiteDatabase,
  raw: Database.Database = createMigratedDb(),
): Promise<Device> {
  // The engine keeps some of what it knows in the module, and each device has its own.
  vi.resetModules();
  const { sync } = await import("./sync-engine");
  const db = createTestDb(raw);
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
async function study(device: Device, list: string, limit: number, ms = 1000): Promise<Word[]> {
  const rows = await ask(device, list, limit);
  for (const { id } of rows) {
    pass(ms);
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

it("a word that was failed is asked on the other device too, in its own order", async () => {
  const a = await addDevice(OLD);
  const b = await addDevice(NEW);
  for (const device of [a, b]) await visitLists(device);
  const first = await study(a, N5, 2);
  const [failed, ...behind] = await ask(a, N5, 3);
  for (const [{ id }, isRight] of [[failed, false], ...behind.map((row) => [row, true])] as [
    SequentialRow,
    boolean,
  ][]) {
    pass(1000);
    await answerInPlace(getUserDrizzle(a.db), N5, id, isRight);
  }
  await a.sync();
  await b.sync();
  expect(await passed(b, N5)).toEqual(first);
  // The phone itself goes on behind what it passed.
  const next = (await ask(a, N5, 1)).map(wordOf);
  expect(next).toEqual([wordOf(failed), expect.anything()]);

  const all = await study(b, N5, WORDS.length);
  expect(all).toContain(wordOf(failed));
  await b.sync();
  await a.sync();
  expect(await ask(b, N5, 1)).toEqual([]);
  // That it was passed elsewhere nobody can tell for sure.
  expect((await ask(a, N5, 1)).map(wordOf)).toEqual([wordOf(failed)]);
});

it("a word that was failed does not take the place back when all others were passed elsewhere", async () => {
  const a = await addDevice(OLD);
  const b = await addDevice(NEW);
  for (const device of [a, b]) await visitLists(device);
  await study(a, N5, 25);
  const [failed] = await ask(a, N5, 1);
  await answerInPlace(getUserDrizzle(a.db), N5, failed.id, false);
  for (const { id } of (await ask(a, N5, 4)).slice(1)) {
    pass(1000);
    await answerInPlace(getUserDrizzle(a.db), N5, id, true);
  }
  // Up to the failed one, from the other end.
  expect(await study(b, N5, 34)).not.toContain(wordOf(failed));
  for (const device of [a, b, a, b]) await device.sync();
  const { place } = (await read(b.db, N5))!;
  expect(place).toBeGreaterThanOrEqual(59);
  expect((await ask(a, N5, 9)).map(wordOf)).toEqual([wordOf(failed)]);
  await setNew(a, N5, 5);
  for (const device of [a, b, a, b]) await device.sync();
  for (const { db } of [a, b]) expect(await read(db, N5)).toMatchObject({ place });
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
    "count the words of both, with the settings of the one changed last (phone first: %s)",
    async (isPhoneFirst) => {
      const website = await fromBefore(NEW, 2, 20);
      const phone = await fromBefore(OLD, 30, 5);
      const words = [...(await passed(phone, N5)), ...(await passed(website, N5))];
      const order = isPhoneFirst ? [phone, website] : [website, phone];
      for (const device of [...order, ...order]) await device.sync();
      for (const device of order) {
        expect(await read(device.db, N5)).toEqual({ place: 32, perSession: 5 });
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

describe("a dictionary that ranks the words of the lists", () => {
  // N4 has nobody's place, and N5 is begun.
  const N4 = makeDefaultListId("JLPT N4 Words");
  const BY_RANK = WORDS.toSorted((a, b) => (a % 7) - (b % 7) || a - b);
  const withN4 = (ranked?: number[]) => {
    const levels = dictionary(WORDS, KANJI, ranked);
    const query = (sql: string, params: unknown[] = []) =>
      /FROM entries WHERE jlpt_level/.test(sql) && params[0] === 4
        ? levels.getAllAsync(sql, [5] as never)
        : levels.getAllAsync(sql, params as never);
    return { ...levels, getAllAsync: query } as unknown as SQLite.SQLiteDatabase;
  };
  const order = async ({ db }: Device, list: string) =>
    (
      await db.getAllAsync<{ entry_id: number }>(
        "SELECT entry_id FROM list_entries WHERE list_id = ? ORDER BY position, added_at, id",
        [list],
      )
    ).map((row) => row.entry_id);

  it.each([
    ["before", true],
    ["after", false],
  ])("orders only the list that nobody has begun (phone syncs %s it)", async (_, isFirst) => {
    const phone = await addDevice(withN4());
    await visitLists(phone);
    const words = await study(phone, N5, 12);
    const other = await addDevice(withN4(BY_RANK));
    await visitLists(other);
    expect(await order(other, N5)).toEqual(BY_RANK);
    if (isFirst) await phone.sync();
    await other.sync();

    phone.dict = withN4(BY_RANK);
    await visitLists(phone);
    for (const device of [phone, other, phone, other]) await device.sync();
    for (const device of [phone, other]) {
      await visitLists(device);
      expect(await passed(device, N5)).toEqual(words);
      expect((await order(device, N5)).slice(0, 12)).toEqual(words);
      expect(await order(device, N4)).toEqual(BY_RANK);
      expect(await read(device.db, N4)).toMatchObject({ place: 0 });
    }
    // The rest stays as it was on the phone, and goes by the rank on the other.
    expect(await order(phone, N5)).toEqual(WORDS);
    const rest = BY_RANK.filter((id) => !words.includes(id));
    expect(await order(other, N5)).toEqual([...words, ...rest]);
    expect(countInCloud("built_in_lists")).toBe(1);

    const more = await study(other, N5, 5);
    await other.sync();
    await phone.sync();
    expect(more).toEqual(rest.slice(0, 5));
    expect(await passed(phone, N5)).toEqual([...words, ...more]);
  });
});

describe("a finished list", () => {
  it("is finished on the other device, which asks only what it has more", async () => {
    const a = await addDevice(OLD);
    await visitLists(a);
    expect(await study(a, N5, 100)).toEqual(WORDS);
    await a.sync();
    const more = [900, 901];
    const b = await addDevice(dictionary([...more, ...WORDS.toReversed()], KANJI));
    await visitLists(b);
    await b.sync();
    expect(await passed(b, N5)).toEqual(WORDS);
    expect(await study(b, N5, 100)).toEqual(more);
    await b.sync();
    await a.sync();
    expect(await passed(a, N5)).toEqual([...WORDS, ...more]);
  });

  it("stays finished on both, until one starts it over and the other then does too", async () => {
    const a = await addDevice(OLD);
    const b = await addDevice(NEW);
    for (const device of [a, b]) await visitLists(device);
    await study(a, N5, 100);
    for (const device of [a, b]) await device.sync();
    const progress = ({ db }: Device) => readOrderProgress(getUserDrizzle(db), N5);
    const all = WORDS.length;
    for (const device of [a, b]) {
      expect(await ask(device, N5, 1)).toEqual([]);
      expect(await progress(device)).toMatchObject({ left: 0 });
    }

    const startOverOn = ({ db }: Device) => startOver(getUserDrizzle(db), N5, async (rows) => rows);
    expect(await startOverOn(b)).toBe(true);
    for (const device of [b, a]) await device.sync();
    for (const device of [a, b]) {
      expect(await read(device.db, N5)).toMatchObject({ place: 0 });
      expect((await ask(device, N5, 1)).map(wordOf)).toEqual([1]);
    }
    // How often it was finished is known only where it was started over.
    expect(await progress(b)).toMatchObject({ left: all, timesFinished: 1 });
    expect(await progress(a)).toMatchObject({ left: all, timesFinished: 0 });

    // The page that was open on the first device still offers it, and has no effect any more.
    expect(await startOverOn(a)).toBe(false);
    expect(await study(a, N5, 2)).toEqual([1, 2]);
    expect(await startOverOn(a)).toBe(false);
    for (const device of [a, b]) await device.sync();
    expect(await passed(b, N5)).toEqual([1, 2]);
    for (const device of [a, b]) expect(await progress(device)).toMatchObject({ left: all - 2 });
  });

  // The larger place wins where neither knew of the other, so a start over can be taken back.
  it.each([
    [
      "was in the middle and passed a word",
      4,
      async (b: Device) => void (await study(b, N5, 1)),
      5,
    ],
    [
      "had started over too and passed a word",
      100,
      async (b: Device) => {
        await startOver(getUserDrizzle(b.db), N5, async (rows) => rows);
        await study(b, N5, 1);
      },
      1,
    ],
    ["only looked at the finished list", 100, async (b: Device) => void (await ask(b, N5, 1)), 0],
  ])("is started over while the other device %s offline", async (_, before, onB, place) => {
    const a = await addDevice(OLD);
    const b = await addDevice(OLD);
    for (const device of [a, b]) await visitLists(device);
    await study(a, N5, before);
    for (const device of [a, b]) await device.sync();
    pass(1000);
    await study(a, N5, 100);
    await startOver(getUserDrizzle(a.db), N5, async (rows) => rows);
    await a.sync();
    pass(1000);
    await onB(b);
    for (const device of [b, a, b]) await device.sync();
    for (const device of [a, b]) {
      expect(await read(device.db, N5)).toMatchObject({ place });
      expect(await passed(device, N5)).toEqual(WORDS.slice(0, place));
      expect((await ask(device, N5, 1)).map(wordOf)).toEqual([WORDS[place]]);
    }
  });
});

it("keeps the place and the mode when the cards or another list are deleted in between", async () => {
  const a = await addDevice(OLD);
  const b = await addDevice(NEW);
  for (const device of [a, b]) await visitLists(device);
  const words = await study(a, N5, 4);
  await changeList(getUserDrizzle(a.db), N5, (at) =>
    a.db.runAsync("UPDATE lists SET flashcard_mode = 'srs', updated_at = ? WHERE id = ?", [at, N5]),
  );
  await addMissingCards(a.db, N5);
  await a.db.runAsync("UPDATE srs_cards SET state = 2, updated_at = ? WHERE entry_id < 5", [now()]);
  await a.db.runAsync(
    "INSERT INTO lists (id, name, created_at, updated_at) VALUES ('own', 'x', ?, ?)",
    [now(), now()],
  );
  for (const device of [a, b]) await device.sync();
  pass(1000);
  await deleteSelectedData(b.db, null, new Set(["flashcards"]));
  await softDelete(b.db, "lists", "id = ?", ["own"]);
  for (const device of [b, a, b]) await device.sync();
  for (const device of [a, b]) {
    expect(await passed(device, N5)).toEqual(words);
    const live = "SELECT COUNT(*) AS n FROM srs_cards WHERE state = 2 AND deleted_at IS NULL";
    expect(await device.db.getFirstAsync(live)).toEqual({ n: 0 });
    expect(
      await device.db.getFirstAsync("SELECT flashcard_mode AS mode FROM lists WHERE id = ?", [N5]),
    ).toEqual({ mode: "srs" });
  }
});

it("writes nothing for these lists, here or there, if nothing has changed", async () => {
  const a = await addDevice(OLD);
  const b = await addDevice(NEW);
  for (const device of [a, b]) await visitLists(device);
  await study(a, N5, 4);
  for (const device of [a, b, a, b]) await device.sync();
  const version = () =>
    server.prepare("SELECT value FROM sync_meta WHERE key = 'push_version'").get();
  const before = version();
  for (const { db, sync } of [a, b]) {
    for (const table of ["lists", "list_entries", "built_in_lists", "srs_cards"])
      for (const event of ["INSERT", "UPDATE", "DELETE"])
        await db.runAsync(
          `CREATE TRIGGER no_${event}_${table} BEFORE ${event} ON ${table} BEGIN SELECT RAISE(ABORT, 'a write'); END`,
        );
    for (let i = 0; i < 3; i++) await sync();
  }
  expect(version()).toEqual(before);
});

describe("a list changed on two devices that do not know of each other yet", () => {
  /** Two that are in step, at place 5. */
  async function inStep() {
    const phone = await addDevice(OLD);
    const website = await addDevice(NEW);
    for (const device of [phone, website]) await visitLists(device);
    await study(phone, N5, 5);
    for (const device of [phone, website]) await device.sync();
    return [phone, website];
  }
  const expectBoth = async (devices: Device[], place: number) => {
    for (let i = 0; i < 2; i++) for (const device of devices) await device.sync();
    const words = await passed(devices[0], N5);
    for (const device of devices) {
      expect(await read(device.db, N5)).toMatchObject({ place });
      expect(await passed(device, N5)).toEqual(words);
    }
    expect(inCloud(N5).place).toBe(place);
  };
  const dateOf = async ({ db }: Device) =>
    (await db.getFirstAsync<{ at: string }>("SELECT updated_at AS at FROM lists WHERE id = ?", [
      N5,
    ]))!.at;
  /** Its push does not get through. */
  async function syncBreaksOff({ db }: Device) {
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
    pass(1000);
    expect(await sync(db, broken, { userId: "me" })).toMatchObject({ ok: false });
    pass(1000);
  }

  it.each([true, false])(
    "keeps a place whose first sync broke off (the cloud had one: %s)",
    async (hasPlace) => {
      const phone = await addDevice(OLD);
      const website = await addDevice(NEW);
      for (const device of [phone, website]) await visitLists(device);
      await study(phone, N5, 30);
      if (hasPlace) {
        await study(website, N5, 1);
        await website.sync();
      }
      await syncBreaksOff(phone);
      await study(website, N5, 1);
      await website.sync();
      await syncBreaksOff(phone);
      await expectBoth([phone, website], 30 + (hasPlace ? 2 : 1));
    },
  );

  it("counts an answer given during the first sync of a new device", async () => {
    const [phone] = await inStep();
    const fresh = await addDevice(NEW);
    await visitLists(fresh);
    const { sync } = await import("./sync-engine");
    let isStudied = false;
    const turso = new Proxy(connect(server), {
      get: (target, key) => {
        const value = Reflect.get(target, key);
        if (key !== "execute") return value.bind(target);
        return async (statement: { sql: string }) => {
          const answer = await target.execute(statement as never);
          if (/FROM built_in_lists WHERE id IN/.test(statement.sql) && !isStudied) {
            isStudied = true;
            await study(fresh, N5, 1);
          }
          return answer;
        };
      },
    }) as Client;
    pass(1000);
    await sync(fresh.db, turso, { userId: "me" });
    expect(isStudied).toBe(true);
    await expectBoth([phone, fresh], 5 + 1);
  });

  it("adds the words of a device that has not heard of the larger place, and pushes later", async () => {
    const [phone, website] = await inStep();
    await study(phone, N5, 20);
    await phone.sync();
    await study(website, N5, 1);
    const { sync } = await import("./sync-engine");
    pass(1000);
    await sync(website.db, connect(server), { userId: "me", background: true });
    await expectBoth([phone, website], 25 + 1);
  });

  it.each([
    ["an answer", 1, 10, (device: Device) => study(device, N5, 1, 0)],
    ["a setting", 0, 20, (device: Device) => setNew(device, N5, 20)],
  ])(
    "sends %s from the very millisecond that a merge has dated the list",
    async (_, answers, perSession, change) => {
      const [phone, website] = await inStep();
      await setNew(phone, N5, 10);
      await study(phone, N5, 1);
      await phone.sync();
      await study(website, N5, 2);
      const { sync } = await import("./sync-engine");
      expect(await sync(website.db, connect(server), { userId: "me" })).toMatchObject({ ok: true });
      const dated = await dateOf(website);
      expect(Date.parse(dated)).toBeGreaterThan(Date.now());
      vi.setSystemTime(Date.parse(dated));
      await change(website);
      expect((await dateOf(website)) > dated).toBe(true);
      await expectBoth([phone, website], 8 + answers);
      for (const { db } of [phone, website])
        expect(await read(db, N5)).toMatchObject({ perSession });
    },
  );

  it("settles between three devices that bring two to the same state at once", async () => {
    const devices = [];
    for (const [words, dict] of [
      [2, OLD],
      [20, NEW],
      [30, OLD],
    ] as const) {
      const device = await addDevice(dict);
      await visitLists(device);
      await study(device, N5, words);
      devices.push(device);
    }
    const [first, second, third] = devices;
    await setNew(first, N5, 7);
    await first.sync();
    await syncBreaksOff(third);
    await second.sync();
    await expectBoth([first, third, second], 30 + 20);
  });

  it("keeps the larger one wherever the sync comes in the midst of an answer", async () => {
    for (let n = 0, isOver = false; !isOver; n++) {
      server = createSyncServer();
      opened.push(server);
      const [phone, website] = await inStep();
      await study(phone, N5, 20);
      await phone.sync();
      let statements = 0;
      let syncing: Promise<void> | undefined;
      const wait = async () => {
        if (statements++ !== n) return;
        syncing = website.sync();
        await Promise.race([syncing, new Promise((resolve) => setTimeout(resolve, 40))]);
      };
      const watched = withStatements(website.db, (own) => ({
        runAsync: async (...args) => (await wait(), own.runAsync(...args)),
        getFirstAsync: async (...args) => (await wait(), own.getFirstAsync(...args)) as never,
        getAllAsync: async (...args) => (await wait(), own.getAllAsync(...args)) as never,
      }));
      const [next] = await ask(website, N5, 1);
      pass(1000);
      // The one that takes turns with the sync of this device.
      const place = await import("@/lib/study-place");
      await place.answerInPlace(getUserDrizzle(watched), N5, next.id, true);
      isOver = !syncing;
      await syncing;
      for (let i = 0; i < 2; i++) for (const { sync } of [website, phone]) await sync();
      for (const { db } of [phone, website])
        expect((await read(db, N5))!.place, `statement ${n}`).toBeGreaterThanOrEqual(25);
    }
  });

  it("starts over though the other device has had a hard sync that broke off", async () => {
    const [phone, website] = await inStep();
    await resetLocalUserData(phone.db);
    await website.db.runAsync("UPDATE lists SET study_position = 0, updated_at = ? WHERE id = ?", [
      now(),
      N5,
    ]);
    await website.sync();
    await expectBoth([phone, website], 0);
  });

  it("counts as sent once the row of the cloud was taken as it is", async () => {
    const [phone, website] = await inStep();
    await study(phone, N5, 20);
    // As one that was studied on the other device too.
    await website.db.runAsync("UPDATE lists SET updated_at = ? WHERE id = ?", [now(), N5]);
    await phone.sync();
    const { sync } = await import("./sync-engine");
    await sync(website.db, connect(server), { userId: "me", background: true });
    await website.db.runAsync(
      "INSERT OR REPLACE INTO sync_meta VALUES ('unsent_changes_queued', '1'), ('last_sync_completed_at', ?)",
      [now()],
    );
    expect(await read(website.db, N5)).toMatchObject({ place: 25 });
    expect(await hasUnsentChanges(website.db)).toBe(false);
  });

  it("counts each word once of a list that an earlier restore doubled", async () => {
    const phone = await addDevice(OLD);
    await visitLists(phone);
    await phone.db.runAsync(
      `INSERT INTO list_entries (id, list_id, entry_id, position, added_at)
       SELECT 'twice' || id, list_id, entry_id, position, added_at FROM list_entries WHERE list_id = ?`,
      [N5],
    );
    await phone.db.runAsync("UPDATE lists SET study_position = 10, updated_at = ? WHERE id = ?", [
      now(),
      N5,
    ]);
    await phone.sync();
    const website = await addDevice(NEW);
    await visitLists(website);
    await website.sync();
    const { place, words } = inCloud(N5);
    expect(JSON.parse(words)).toHaveLength(place);
    expect(await passed(website, N5)).toEqual(WORDS.slice(0, place));
  });

  it("goes back where the other device knew of the larger place", async () => {
    const [phone, website] = await inStep();
    await changeList(getUserDrizzle(website.db), N5, async () => {});
    await website.db.runAsync("UPDATE lists SET study_position = 0, updated_at = ? WHERE id = ?", [
      now(),
      N5,
    ]);
    await expectBoth([website, phone], 0);
    await study(phone, N5, 3);
    await expectBoth([phone, website], 3);
  });
});

it.each([false, true])(
  "lets a device without any room send the rest (a list is doubled: %s)",
  async (isDoubled) => {
    const a = await addDevice(OLD);
    await visitLists(a);
    await a.sync();
    await study(a, N5, 3);
    if (isDoubled)
      await a.db.runAsync(
        `INSERT INTO list_entries (id, list_id, entry_id, position, added_at)
         SELECT 'twice' || id, list_id, entry_id, position, added_at FROM list_entries WHERE list_id = ?`,
        [N5],
      );
    await a.db.runAsync(
      "INSERT INTO user_kanji_notes (literal, mnemonic, updated_at) VALUES ('水', 'x', ?)",
      [now()],
    );
    const full = withStatements(a.db, () => ({
      runAsync: async () => {
        throw new Error("database or disk is full");
      },
    }));
    const { sync } = await import("./sync-engine");
    pass(1000);
    await sync(full, connect(server), { userId: "me" });
    expect(countInCloud("user_kanji_notes")).toBe(1);
    expect(countInCloud("built_in_lists")).toBe(0);
    await a.sync();
    expect(inCloud(N5).words).toBe("[1,2,3]");
  },
);

it("takes a list though there was no room yet for the note of whose the lists are", async () => {
  const a = await addDevice(OLD);
  const b = await addDevice(NEW);
  await visitLists(a);
  const words = await study(a, N5, 3);
  await a.sync();
  let refused = 0;
  const tight = withStatements(b.db, (own) => ({
    runAsync: async (sql, params) => {
      if (inCloud(N5) && params?.[0] === "built_in_lists_of" && refused < 1) {
        refused++;
        throw new Error("database or disk is full");
      }
      return own.runAsync(sql, params);
    },
  }));
  const { sync } = await import("./sync-engine");
  pass(1000);
  expect(await sync(tight, connect(server), { userId: "me" })).toMatchObject({ ok: true });
  expect(refused).toBe(1);
  await visitLists(b);
  await b.sync();
  expect(await passed(b, N5)).toEqual(words);
});

it("knows each column of a list as a setting or as none", async () => {
  const a = await addDevice(OLD);
  await visitLists(a);
  await a.sync();
  const note = "SELECT value FROM sync_meta WHERE key = 'built_in_settings_had'";
  const settings = JSON.parse((await a.db.getFirstAsync<{ value: string }>(note))!.value);
  const columns = await a.db.getAllAsync<{ name: string }>("PRAGMA table_info(lists)");
  const others = columns.map(({ name }) => name).filter((name) => !settings.includes(name));
  const rule = 'Read "A new setting of a list" in docs/ARCHITECTURE.md before you change this.';
  expect(others.toSorted(), rule).toEqual([
    ...["created_at", "deleted_at", "description", "id", "is_default", "name"],
    ...["study_position", "updated_at"],
  ]);
  expect(settings, rule).toHaveLength(14);
});

describe("with a column of a setting that could not be added to this device", () => {
  async function without(column: string) {
    const [a, b] = [await addDevice(OLD), await addDevice(NEW)];
    await a.db.runAsync(`ALTER TABLE lists DROP COLUMN ${column}`);
    for (const device of [a, b]) await visitLists(device);
    return { a, b };
  }

  it.each(["new_per_session", "mnemonic_cloze"])("sends its place (%s)", async (column) => {
    const { a, b } = await without(column);
    const words = await study(a, N5, 3);
    for (const { sync } of [a, b]) await sync();
    expect(await passed(b, N5)).toEqual(words);
  });

  it("takes the place and the other settings, and leaves that one as it is elsewhere", async () => {
    const { a, b } = await without("new_per_session");
    await setNew(b, N5, 20);
    await b.db.runAsync("UPDATE lists SET flashcard_mode = 'srs' WHERE id = ?", [N5]);
    const words = await study(b, N5, 3);
    for (const { sync } of [b, a]) await sync();
    expect(await passed(a, N5)).toEqual(words);
    const mode = () =>
      a.db.getFirstAsync("SELECT flashcard_mode AS m FROM lists WHERE id = ?", [N5]);
    expect(await mode()).toEqual({ m: "srs" });
    // Each goes on without knowing of the other, and then one after the other.
    const more = [...(await study(a, N5, 2)), ...(await study(b, N5, 1))];
    for (const { sync } of [a, b, a]) await sync();
    await study(a, N5, 1);
    for (const { sync } of [a, b]) await sync();
    expect(await read(b.db, N5)).toMatchObject({ perSession: 20 });
    const fresh = await addDevice(OLD);
    await visitLists(fresh);
    await fresh.sync();
    expect(await read(fresh.db, N5)).toMatchObject({ perSession: 20 });
    expect(await passed(fresh, N5)).toEqual(expect.arrayContaining([...words, ...more]));
  });

  const add = ({ db }: Device) =>
    db.runAsync("ALTER TABLE lists ADD COLUMN new_per_session INTEGER DEFAULT 10");

  it.each(["studies", "has a hard sync and studies", "does nothing"])(
    "has what was chosen elsewhere once it is added, and %s",
    async (what) => {
      const { a, b } = await without("new_per_session");
      await setNew(b, N5, 20);
      for (const { sync } of [b, a]) await sync();
      await study(a, N5, 1);
      await a.sync();
      await add(a);
      if (what.includes("hard sync")) await resetLocalUserData(a.db);
      if (what.includes("studies")) await study(a, N5, 1);
      for (const { sync } of [a, b, a]) await sync();
      for (const { db } of [a, b]) expect(await read(db, N5)).toMatchObject({ perSession: 20 });
    },
  );

  it("keeps what is chosen here once it is added", async () => {
    const { a, b } = await without("new_per_session");
    await setNew(b, N5, 20);
    for (const { sync } of [b, a]) await sync();
    await add(a);
    await setNew(a, N5, 5);
    for (const { sync } of [a, b]) await sync();
    for (const { db } of [a, b]) expect(await read(db, N5)).toMatchObject({ perSession: 5 });
  });

  it("does not send the default if there is no room to put that right", async () => {
    const { a, b } = await without("new_per_session");
    await setNew(b, N5, 20);
    for (const { sync } of [b, a]) await sync();
    await add(a);
    await study(a, N5, 1);
    const full = withStatements(a.db, () => ({
      runAsync: async () => {
        throw new Error("database or disk is full");
      },
    }));
    const { sync } = await import("./sync-engine");
    pass(1000);
    await sync(full, connect(server), { userId: "me" });
    expect(inCloud(N5)).toMatchObject({ new_per_session: 20 });
    for (const device of [a, b]) await device.sync();
    for (const { db } of [a, b]) expect(await read(db, N5)).toMatchObject({ perSession: 20 });
  });
});

it("keeps the larger place after a hard sync if the cloud lost it to an older one", async () => {
  const a = await addDevice(OLD);
  const b = await addDevice(NEW);
  for (const device of [a, b]) await visitLists(device);
  await study(a, N5, 5);
  for (const device of [a, b]) await device.sync();
  await study(a, N5, 20);
  await a.sync();
  server.exec("DELETE FROM built_in_lists");
  await b.db.runAsync("DELETE FROM sync_meta WHERE key = 'compared_at_version'");
  await b.sync();
  expect(inCloud(N5).place).toBe(5);
  await resetLocalUserData(a.db);
  for (const device of [a, b, a, b]) await device.sync();
  for (const { db } of [a, b]) expect(await read(db, N5)).toMatchObject({ place: 25 });
});

it("sends a list again after a hard sync if the cloud has lost it", async () => {
  const a = await addDevice(OLD);
  await visitLists(a);
  const words = await study(a, N5, 3);
  await a.sync();
  server.exec("DELETE FROM built_in_lists");
  await resetLocalUserData(a.db);
  await a.sync();
  const b = await addDevice(NEW);
  await visitLists(b);
  await b.sync();
  expect(await passed(b, N5)).toEqual(words);
});

describe("the settings of a list that two devices changed without knowing of each other", () => {
  /** As the setup before the first session stores them, which asks for none. */
  const setUp = (device: Device, mode = "add_order", perSession = 10) => {
    pass(1000);
    return changeList(getUserDrizzle(device.db), N5, (at) =>
      device.db.runAsync(
        `UPDATE lists SET configured = 1, flashcard_mode = ?, new_per_session = ?, updated_at = ?
         WHERE id = ?`,
        [mode, perSession, at, N5],
      ),
    );
  };
  const settings = ({ db }: Device) =>
    db.getFirstAsync(
      `SELECT flashcard_mode AS mode, new_per_session AS perSession, study_position AS place
       FROM lists WHERE id = ?`,
      [N5],
    );
  const expectAll = async (devices: Device[], expected: object) => {
    for (let i = 0; i < 2; i++) for (const { sync } of devices) await sync();
    for (const device of devices) expect(await settings(device)).toEqual(expected);
    expect(inCloud(N5)).toMatchObject({
      flashcard_mode: ((await settings(devices[0])) as any).mode,
      place: ((await settings(devices[0])) as any).place,
    });
  };
  async function two() {
    const devices = [await addDevice(OLD), await addDevice(NEW)];
    for (const device of devices) await visitLists(device);
    return devices;
  }

  it.each([
    [0, 5, true],
    [0, 5, false],
    [8, 5, true],
    [8, 5, false],
    [5, 5, true],
    [5, 5, false],
  ])(
    "are those of the one that chose any (places %i and %i, that one first: %s)",
    async (ofA, ofB, isFirst) => {
      const [a, b] = await two();
      await setUp(a, "simple_srs", 7);
      if (ofA) await study(a, N5, ofA);
      await setUp(b);
      await study(b, N5, ofB);
      await expectAll(isFirst ? [a, b] : [b, a], {
        mode: "simple_srs",
        perSession: 7,
        place: ofA + ofB,
      });
    },
  );

  it.each([true, false])(
    "are those of the one that changed them since both had the same (first: %s)",
    async (isFirst) => {
      const [a, b] = await two();
      await setUp(a, "simple_srs", 7);
      for (const { sync } of [a, b]) await sync();
      // Also back to those of a new list.
      await setUp(a);
      await study(b, N5, 5);
      await expectAll(isFirst ? [a, b] : [b, a], { mode: "add_order", perSession: 10, place: 5 });
    },
  );

  it.each([true, false])("are the later ones if both chose some (first: %s)", async (isFirst) => {
    const [a, b] = await two();
    await setUp(a, "simple_srs", 7);
    await study(a, N5, 8);
    await setUp(b, "srs", 20);
    await expectAll(isFirst ? [a, b] : [b, a], { mode: "srs", perSession: 20, place: 8 });
  });

  it("are the same on three devices, of which two bring theirs to one that chose none", async () => {
    const [a, b] = await two();
    const c = await addDevice(OLD);
    await visitLists(c);
    await setUp(a, "simple_srs", 7);
    await study(a, N5, 3);
    await setUp(b, "srs", 20);
    await study(b, N5, 3);
    await setUp(c);
    await study(c, N5, 2);
    await c.sync();
    const turso = connect(server);
    const broken = new Proxy(turso, {
      get: (target, key) =>
        key === "migrate"
          ? () => Promise.reject(new TypeError("Network request failed"))
          : Reflect.get(target, key).bind(target),
    }) as Client;
    const { sync } = await import("./sync-engine");
    pass(1000);
    await sync(a.db, broken, { userId: "me" });
    for (let i = 0; i < 3; i++) for (const device of [b, a, c]) await device.sync();
    const [first, ...others] = await Promise.all([a, b, c].map(settings));
    expect(first).toMatchObject({ place: 3 + 3, mode: expect.stringMatching(/srs/) });
    for (const other of others) expect(other).toEqual(first);
  });
});

describe("with a build in between that does not know the table", () => {
  /** As OTA 47 and builds before it give the data to another account, or to none. */
  async function giveAway({ db }: Device, to: string | null, keepsNotes = false) {
    for (const table of ["list_entries", "srs_cards", "lists", "app_flags"])
      await db.runAsync(`DELETE FROM ${table}`);
    await db.runAsync(
      `DELETE FROM sync_meta WHERE key != 'data_owner' ${keepsNotes ? "AND key NOT LIKE 'built_in%'" : ""}`,
    );
    await db.runAsync(
      to
        ? `UPDATE sync_meta SET value = '${to}' || substr(value, instr(value, '@')) WHERE key = 'data_owner'`
        : "DELETE FROM sync_meta WHERE key = 'data_owner'",
    );
  }
  const syncAs = async ({ db }: Device, userId: string, cloud: Database.Database) => {
    const { sync } = await import("./sync-engine");
    pass(1000);
    expect(await sync(db, connect(cloud), { userId })).toMatchObject({ ok: true });
    pass(1000);
  };
  const rowsIn = (cloud: Database.Database) =>
    cloud.prepare("SELECT id, place FROM built_in_lists").all();
  async function annsPhone() {
    const phone = await addDevice(OLD);
    await visitLists(phone);
    for (const list of LISTS) await study(phone, list, 5);
    await phone.sync();
    return phone;
  }
  const bens = () => {
    const cloud = createSyncServer();
    opened.push(cloud);
    return cloud;
  };

  it.each([
    ["at once", true, false],
    ["at once, with the notes on the lists left", true, true],
    ["before the lists are made", false, false],
  ])("gives no place to the next account (%s)", async (_, isMade, keepsNotes) => {
    const phone = await annsPhone();
    await giveAway(phone, "ben", keepsNotes);
    if (isMade) await visitLists(phone);
    const cloud = bens();
    await syncAs(phone, "ben", cloud);
    await visitLists(phone);
    await syncAs(phone, "ben", cloud);
    expect(rowsIn(cloud)).toEqual([]);
    for (const list of LISTS) expect(await read(phone.db, list)).toMatchObject({ place: 0 });
    // What he does himself goes there.
    await study(phone, N5, 2);
    await syncAs(phone, "ben", cloud);
    expect(rowsIn(cloud)).toEqual([{ id: N5, place: 2 }]);
    expect(inCloud(N5).place).toBe(5);
  });

  it("gives none to nobody, nor to who signs in first after that", async () => {
    const phone = await annsPhone();
    await giveAway(phone, null);
    await visitLists(phone);
    expect(await read(phone.db, N5)).toMatchObject({ place: 0 });
    await setDataOwner(phone.db, "ben");
    const cloud = bens();
    await syncAs(phone, "ben", cloud);
    expect(rowsIn(cloud)).toEqual([]);
  });

  it("gives Ann hers back after another account was there", async () => {
    const phone = await annsPhone();
    await giveAway(phone, "ben");
    await visitLists(phone);
    await syncAs(phone, "ben", bens());
    await giveAway(phone, "me");
    await visitLists(phone);
    await phone.sync();
    for (const list of LISTS) expect(await read(phone.db, list)).toMatchObject({ place: 5 });
  });

  it("sends none of them from a phone without any room", async () => {
    const phone = await annsPhone();
    await giveAway(phone, "ben");
    const cloud = bens();
    const full = withStatements(phone.db, () => ({
      runAsync: async () => {
        throw new Error("database or disk is full");
      },
    }));
    const { sync } = await import("./sync-engine");
    pass(1000);
    expect(await sync(full, connect(cloud), { userId: "ben" })).toMatchObject({ ok: false });
    expect(rowsIn(cloud)).toEqual([]);
  });

  it("has no compare after the update where there is nothing to drop", async () => {
    const phone = await addDevice(OLD);
    await visitLists(phone);
    await phone.sync();
    const compared = () =>
      phone.db.getFirstAsync("SELECT value FROM sync_meta WHERE key = 'compared_at_version'");
    const before = await compared();
    expect(before).toBeTruthy();
    await phone.db.runAsync("DELETE FROM sync_meta WHERE key = 'built_in_lists_of'");
    let compares = 0;
    const turso = new Proxy(connect(server), {
      get: (target, key) => {
        const own = Reflect.get(target, key);
        if (key !== "batch") return own.bind(target);
        return (statements: unknown, mode: never) => {
          if (/SUM\(/.test(JSON.stringify(statements))) compares++;
          return target.batch(statements as never, mode);
        };
      },
    }) as Client;
    const { sync } = await import("./sync-engine");
    for (let i = 0; i < 2; i++) await sync(phone.db, turso, { userId: "me" });
    expect([compares, await compared()]).toEqual([0, before]);
  });

  it("keeps the places of an account that stays", async () => {
    const phone = await annsPhone();
    // Without the note, as the first build with the table left it.
    await phone.db.runAsync("DELETE FROM sync_meta WHERE key = 'built_in_lists_of'");
    await study(phone, N5, 2);
    const other = await addDevice(NEW);
    await other.sync();
    await other.db.runAsync("DELETE FROM sync_meta WHERE key = 'built_in_lists_of'");
    await phone.sync();
    await other.sync();
    await visitLists(other);
    for (const { db } of [phone, other]) {
      expect(await read(db, N5)).toMatchObject({ place: 7 });
      expect(await read(db, LISTS[1])).toMatchObject({ place: 5 });
    }
  });
});

describe("the same account with another cloud", () => {
  async function inStep() {
    const phone = await addDevice(OLD);
    await visitLists(phone);
    const words = await study(phone, N5, 5);
    await phone.sync();
    return { phone, words };
  }
  const note = ({ db }: Device) =>
    db.getFirstAsync(
      `SELECT (SELECT COUNT(*) FROM sync_meta WHERE key LIKE 'built_in%') AS notes,
         (SELECT value FROM sync_meta WHERE key = 'built_in_lists_of') AS owner`,
    );
  const newCloud = () => {
    server = createSyncServer();
    opened.push(server);
  };
  /** As a device is whose data had no owner here, such as one of another sign-in service. */
  async function signInAnew({ db }: Device) {
    await db.runAsync("UPDATE sync_meta SET value = 'me@elsewhere' WHERE key = 'data_owner'");
    await db.runAsync(
      "UPDATE sync_meta SET value = 'me@elsewhere' WHERE key = 'built_in_lists_of'",
    );
    await setDataOwner(db, "me");
  }

  it("has the place again in another database, once a compare is due", async () => {
    const { phone, words } = await inStep();
    newCloud();
    const other = await addDevice(NEW);
    await visitLists(other);
    for (const list of [LISTS[1], LISTS[2]]) {
      await study(other, list, 1);
      await other.sync();
    }
    for (const { sync } of [phone, other]) await sync();
    expect(inCloud(N5)).toMatchObject({ place: 5, words: JSON.stringify(words) });
    expect(await passed(other, N5)).toEqual(words);
    expect(await read(phone.db, LISTS[1])).toMatchObject({ place: 1 });
  });

  it("keeps the larger place if a device that is behind was first to restore a lost cloud", async () => {
    const { phone } = await inStep();
    const other = await addDevice(NEW);
    await visitLists(other);
    await other.sync();
    await study(phone, N5, 20);
    await phone.sync();
    newCloud();
    // Dated later, and without having heard of the larger place.
    await study(other, N5, 2);
    for (const device of [other, phone, other]) await device.sync();
    expect(inCloud(N5)).toMatchObject({ place: 25 + 2 });
    for (const { db } of [phone, other])
      expect(await read(db, N5)).toMatchObject({ place: 25 + 2 });
  });

  it("has it again after a deletion of the account that only emptied the cloud", async () => {
    const { phone, words } = await inStep();
    server.exec("DELETE FROM built_in_lists");
    await takeNothingAsSent(phone.db);
    await phone.sync();
    expect(inCloud(N5)).toMatchObject({ place: 5, words: JSON.stringify(words) });
  });

  it("forgets what the cloud before had once the data gets its owner anew", async () => {
    const { phone, words } = await inStep();
    newCloud();
    await signInAnew(phone);
    expect(await note(phone)).toEqual({ notes: 0, owner: null });
    await phone.sync();
    expect(inCloud(N5)).toMatchObject({ place: 5, words: JSON.stringify(words) });
  });

  it.each([3, 9])("adds its words if the new cloud has %i", async (there) => {
    const { phone } = await inStep();
    newCloud();
    const other = await addDevice(NEW);
    await visitLists(other);
    await study(other, N5, there);
    await other.sync();
    await signInAnew(phone);
    for (const device of [phone, other, phone]) await device.sync();
    for (const { db } of [phone, other])
      expect(await read(db, N5)).toMatchObject({ place: 5 + there });
  });

  it("has only what the new cloud has with Use Cloud Data", async () => {
    const { phone } = await inStep();
    newCloud();
    const other = await addDevice(NEW);
    await visitLists(other);
    const words = await study(other, N5, 2);
    await other.sync();
    await changeDataOwner(phone.db, "me", wipeAccountData);
    expect(await phone.db.getAllAsync("SELECT id FROM built_in_lists")).toEqual([]);
    await visitLists(phone);
    for (const device of [phone, other]) await device.sync();
    for (const device of [phone, other]) expect(await passed(device, N5)).toEqual(words);
  });
});

describe("with a build in between that syncs without knowing the table", () => {
  /** As OTA 47 notes that it has all there is, though it has not looked here. */
  async function syncOnOlderBuild({ db }: Device) {
    pass(1000);
    const { value } = server
      .prepare("SELECT value FROM sync_meta WHERE key = 'push_version'")
      .get() as { value: string };
    for (const key of ["compared_at_version", "last_seen_push_version"])
      await db.runAsync("INSERT OR REPLACE INTO sync_meta (key, value) VALUES (?, ?)", [
        key,
        String(value),
      ]);
    for (const key of ["last_pushed_at", "last_pulled_at"])
      await db.runAsync("INSERT OR REPLACE INTO sync_meta (key, value) VALUES (?, ?)", [
        key,
        now(),
      ]);
    pass(1000);
  }
  const set = ({ db }: Device, column: string, value: string | number) => {
    pass(1000);
    return changeList(getUserDrizzle(db), N5, (at) =>
      db.runAsync(`UPDATE lists SET ${column} = ?, updated_at = ? WHERE id = ?`, [value, at, N5]),
    );
  };
  const state = ({ db }: Device) =>
    db.getFirstAsync(
      `SELECT study_position AS place, flashcard_mode AS mode, new_per_session AS perSession
       FROM lists WHERE id = ?`,
      [N5],
    );
  /** The phone is at 5 and was back on the older build while the other one went on to 15. */
  async function movedMeanwhile() {
    const phone = await addDevice(OLD);
    const other = await addDevice(NEW);
    for (const device of [phone, other]) await visitLists(device);
    await study(phone, N5, 5);
    await set(phone, "new_per_session", 7);
    for (const { sync } of [phone, other]) await sync();
    await study(other, N5, 10);
    await set(other, "flashcard_mode", "srs");
    await other.sync();
    await syncOnOlderBuild(phone);
    expect(await state(phone)).toEqual({ place: 5, mode: "add_order", perSession: 7 });
    return { phone, other };
  }
  const expectBoth = async (devices: Device[], expected: object) => {
    for (let i = 0; i < 2; i++) for (const { sync } of devices) await sync();
    for (const device of devices) expect(await state(device)).toEqual(expected);
    expect(await passed(devices[0], N5)).toEqual(await passed(devices[1], N5));
  };

  it("takes what the other device did with the first sync, and asks for it once", async () => {
    const { phone, other } = await movedMeanwhile();
    await phone.sync();
    expect(await state(phone)).toEqual({ place: 15, mode: "srs", perSession: 7 });
    expect(await passed(phone, N5)).toEqual(await passed(other, N5));
    // What is a few minutes old can be sent once more.
    pass(10 * 60_000);
    await phone.sync();
    let asked = 0;
    const turso = new Proxy(connect(server), {
      get: (target, key) => {
        const own = Reflect.get(target, key);
        if (typeof own !== "function") return own;
        return (...args: unknown[]) => {
          if (JSON.stringify(args).includes("built_in_lists")) asked++;
          return own.apply(target, args);
        };
      },
    }) as Client;
    const { sync } = await import("./sync-engine");
    await sync(phone.db, turso, { userId: "me" });
    expect(asked).toBe(0);
  });

  it.each([true, false])(
    "keeps the newer mode if another setting is changed before that (synced first: %s)",
    async (isFirst) => {
      const { phone, other } = await movedMeanwhile();
      await set(phone, "new_per_session", 3);
      await expectBoth(isFirst ? [phone, other] : [other, phone], {
        ...{ place: 15, mode: "srs", perSession: 3 },
      });
    },
  );

  it("keeps the later one of two that changed the same setting", async () => {
    const { phone, other } = await movedMeanwhile();
    await set(phone, "flashcard_mode", "simple_srs");
    await expectBoth([phone, other], { place: 15, mode: "simple_srs", perSession: 7 });
  });

  it("counts an answer given before that", async () => {
    const { phone, other } = await movedMeanwhile();
    await study(phone, N5, 2);
    await expectBoth([phone, other], { place: 15 + 2, mode: "srs", perSession: 7 });
  });

  it("starts over, once it has heard of the larger place", async () => {
    const { phone, other } = await movedMeanwhile();
    await phone.sync();
    await set(phone, "study_position", 0);
    await expectBoth([phone, other], { place: 0, mode: "srs", perSession: 7 });
  });

  it("takes a deletion, and a list that was not made here", async () => {
    const { phone, other } = await movedMeanwhile();
    await deleteSelectedData(other.db, null, new Set(["lists"]));
    await other.sync();
    await syncOnOlderBuild(phone);
    await phone.sync();
    expect(await state(phone)).toMatchObject({ place: 0 });

    await visitLists(other);
    const words = await study(other, N5, 3);
    await other.sync();
    await phone.db.runAsync("DELETE FROM list_entries");
    await phone.db.runAsync("DELETE FROM lists");
    await phone.db.runAsync("DELETE FROM app_flags");
    await syncOnOlderBuild(phone);
    await phone.sync();
    await visitLists(phone);
    expect(await passed(phone, N5)).toEqual(words);
  });
});

describe("words studied on two devices that do not know of each other", () => {
  it.each([
    ["the same order, the first has more", OLD, OLD, 7, 3],
    ["the same order, the second has more", OLD, OLD, 3, 7],
    ["another order, the first has more", OLD, NEW, 7, 3],
    ["another order, the second has more", OLD, NEW, 3, 7],
    ["another order, as many", OLD, NEW, 5, 5],
  ])("in %s", async (name, orderA, orderB, countA, countB) => {
    const [a, b] = [await addDevice(orderA), await addDevice(orderB)];
    for (const device of [a, b]) await visitLists(device);
    await study(a, N5, 5);
    for (const { sync } of [a, b]) await sync();
    const studied = new Set(await passed(a, N5));
    for (const word of await study(a, N5, countA)) studied.add(word);
    for (const word of await study(b, N5, countB)) studied.add(word);
    for (let i = 0; i < 2; i++) for (const { sync } of [a, b]) await sync();
    for (const device of [a, b]) {
      expect(new Set(await passed(device, N5))).toEqual(studied);
      expect(studied).not.toContain(wordOf((await ask(device, N5, 1))[0]));
    }
  });

  it("with three, two of which take up the same version and count as many", async () => {
    const devices = [await addDevice(OLD), await addDevice(NEW), await addDevice(MIDDLE_FIRST)];
    const [a, b, c] = devices;
    for (const device of devices) await visitLists(device);
    const studied = new Set<Word>();
    for (const device of devices) for (const word of await study(device, N5, 3)) studied.add(word);
    expect(studied.size).toBe(9);
    await c.sync();
    let isFirst = true;
    const slow = new Proxy(connect(server), {
      get: (target, key) =>
        key === "migrate"
          ? async (...args: Parameters<Client["migrate"]>) => {
              if (isFirst) await a.sync();
              isFirst = false;
              return target.migrate(...args);
            }
          : Reflect.get(target, key).bind(target),
    }) as Client;
    const { sync } = await import("./sync-engine");
    expect(await sync(b.db, slow, { userId: "me" })).toMatchObject({ ok: true });
    expect(isFirst).toBe(false);
    for (let i = 0; i < 2; i++) for (const device of [b, a, c]) await device.sync();
    for (const device of devices) expect(new Set(await passed(device, N5))).toEqual(studied);
  });
});

describe("a setting changed on each of two devices", () => {
  const set = async ({ db }: Device, values: Record<string, string | number>) => {
    pass(1000);
    await changeList(getUserDrizzle(db), N5, (at) =>
      db.runAsync(
        `UPDATE lists SET ${Object.keys(values)
          .map((column) => `${column} = ?`)
          .join(", ")}, updated_at = ? WHERE id = ?`,
        [...Object.values(values), at, N5],
      ),
    );
  };
  const read = ({ db }: Device) =>
    db.getFirstAsync(
      `SELECT flashcard_mode AS mode, new_per_session AS perSession, voice_mode AS voice,
         typing_mode AS typing, auto_play_audio AS audio FROM lists WHERE id = ?`,
      [N5],
    );
  async function inStep() {
    const devices = [await addDevice(OLD), await addDevice(NEW)];
    for (const device of devices) await visitLists(device);
    await set(devices[0], { new_per_session: 7, flashcard_mode: "srs", configured: 1 });
    for (const { sync } of devices) await sync();
    return devices;
  }
  async function syncBreaksOff({ db }: Device) {
    const broken = new Proxy(connect(server), {
      get: (target, key) =>
        key === "migrate"
          ? () => Promise.reject(new TypeError("Network request failed"))
          : Reflect.get(target, key).bind(target),
    }) as Client;
    const { sync } = await import("./sync-engine");
    pass(1000);
    expect(await sync(db, broken, { userId: "me" })).toMatchObject({ ok: false });
    pass(1000);
  }
  async function losesAnswer({ db }: Device) {
    const deaf = new Proxy(connect(server), {
      get: (target, key) =>
        key === "migrate"
          ? async (...args: Parameters<Client["migrate"]>) => {
              await target.migrate(...args);
              throw new TypeError("Network request failed");
            }
          : Reflect.get(target, key).bind(target),
    }) as Client;
    const { sync } = await import("./sync-engine");
    pass(1000);
    expect(await sync(db, deaf, { userId: "me" })).toMatchObject({ ok: false });
    pass(1000);
  }
  const expectBoth = async (devices: Device[], expected: object) => {
    for (let i = 0; i < 2; i++) for (const { sync } of devices) await sync();
    for (const device of devices) expect(await read(device)).toMatchObject(expected);
  };

  it("keeps both", async () => {
    const [a, b] = await inStep();
    await set(a, { new_per_session: 20 });
    await set(b, { auto_play_audio: 1 });
    await expectBoth([a, b], { mode: "srs", perSession: 20, audio: 1 });
  });

  it("has one way of answering, the later one", async () => {
    const [a, b] = await inStep();
    await set(a, { voice_mode: 1, typing_mode: 0 });
    await set(b, { voice_mode: 0, typing_mode: 1 });
    await expectBoth([a, b], { voice: 0, typing: 1 });
  });

  it.each([
    ["another number", 20],
    ["that of a new list", 10],
  ])("is not undone by a device whose upload broke off (%s)", async (_, perSession) => {
    const [a, b] = await inStep();
    await study(a, N5, 2);
    await syncBreaksOff(a);
    await set(b, { new_per_session: perSession });
    await b.sync();
    await study(a, N5, 1);
    await syncBreaksOff(a);
    await expectBoth([a, b], { mode: "srs", perSession });
  });

  it("is not undone by an answer given while it was being downloaded", async () => {
    const [a, b] = await inStep();
    await study(a, N5, 2);
    await a.sync();
    await b.sync();
    await set(b, { new_per_session: 20 });
    await b.sync();
    const row = server.prepare("SELECT * FROM built_in_lists WHERE id = ?").get(N5) as Record<
      string,
      string | number | null
    >;
    await a.db.runAsync(
      `INSERT OR REPLACE INTO built_in_lists (${Object.keys(row)})
       VALUES (${Object.keys(row).map(() => "?")})`,
      Object.values(row),
    );
    await study(a, N5, 1);
    await expectBoth([a, b], { mode: "srs", perSession: 20 });
  });

  it("is not undone by a device whose uploads broke off before and after it heard of it", async () => {
    const [a, b] = await inStep();
    await study(a, N5, 2);
    await syncBreaksOff(a);
    await set(b, { new_per_session: 20 });
    await b.sync();
    await study(a, N5, 1);
    await syncBreaksOff(a);
    await set(b, { new_per_session: 7 });
    await b.sync();
    await study(a, N5, 1);
    await expectBoth([a, b], { mode: "srs", perSession: 7 });
  });

  it("has both sides of a card from one of them", async () => {
    const [a, b] = await inStep();
    await set(a, { front_faces: '["kana"]' });
    await set(b, { back_faces: '["kanji"]' });
    for (let i = 0; i < 2; i++) for (const { sync } of [a, b]) await sync();
    for (const { db } of [a, b])
      expect(
        await db.getFirstAsync("SELECT front_faces AS f, back_faces AS b FROM lists WHERE id = ?", [
          N5,
        ]),
      ).toEqual({ f: '["kanji"]', b: '["kanji"]' });
  });

  it.each([0, 3])(
    "is not undone if two devices took up the same version of a third one (%s words more there)",
    async (count) => {
      const [a, b] = await inStep();
      const c = await addDevice(OLD);
      await visitLists(c);
      await c.sync();
      await set(a, { new_per_session: 20 });
      await set(b, { auto_play_audio: 1 });
      await set(c, { confusion_detection: 0 });
      if (count) await study(c, N5, count);
      await c.sync();
      await syncBreaksOff(b);
      await expectBoth([a, b, c], { mode: "srs", perSession: 20, audio: 1 });
    },
  );

  it("nor if one of them has gone on since", async () => {
    const [a, b] = await inStep();
    const c = await addDevice(OLD);
    await visitLists(c);
    await c.sync();
    await set(a, { new_per_session: 20 });
    await set(b, { auto_play_audio: 1 });
    await study(c, N5, 1);
    await c.sync();
    await syncBreaksOff(b);
    await a.sync();
    await study(b, N5, 1);
    await expectBoth([a, b, c], { mode: "srs", perSession: 20, audio: 1 });
  });

  it("nor if the other one is faster with its upload", async () => {
    const [a, b] = await inStep();
    const c = await addDevice(OLD);
    await visitLists(c);
    await c.sync();
    await set(a, { new_per_session: 20 });
    await set(b, { auto_play_audio: 1 });
    await study(c, N5, 1);
    await c.sync();
    let isFirst = true;
    const slow = new Proxy(connect(server), {
      get: (target, key) =>
        key === "migrate"
          ? async (...args: Parameters<Client["migrate"]>) => {
              if (isFirst) await a.sync();
              isFirst = false;
              return target.migrate(...args);
            }
          : Reflect.get(target, key).bind(target),
    }) as Client;
    const { sync } = await import("./sync-engine");
    expect(await sync(b.db, slow, { userId: "me" })).toMatchObject({ ok: true });
    expect(isFirst).toBe(false);
    await expectBoth([a, b, c], { mode: "srs", perSession: 20, audio: 1 });
  });

  it("is not undone by what the other one took from here, if the answer was lost", async () => {
    const [a, b] = await inStep();
    await set(a, { new_per_session: 20 });
    await losesAnswer(a);
    await b.sync();
    expect(await read(b)).toMatchObject({ perSession: 20 });
    await study(b, N5, 1);
    await b.sync();
    await set(a, { new_per_session: 30 });
    await study(b, N5, 1);
    await b.sync();
    await expectBoth([a, b], { mode: "srs", perSession: 30 });
  });

  it("can be set back though the answer to the first change was lost", async () => {
    const [a, b] = await inStep();
    await set(a, { new_per_session: 20 });
    await losesAnswer(a);
    await b.sync();
    await study(b, N5, 1);
    await b.sync();
    await set(a, { new_per_session: 7 });
    await study(b, N5, 1);
    await b.sync();
    await expectBoth([a, b], { mode: "srs", perSession: 7 });
  });

  it.each([
    ["studies on", (a: Device) => study(a, N5, 1)],
    ["changes another setting", (a: Device) => set(a, { auto_play_audio: 1 })],
  ])("does not come back if the answer was lost and that device %s", async (_, goOn) => {
    const [a, b] = await inStep();
    await set(a, { new_per_session: 20 });
    await losesAnswer(a);
    await b.sync();
    await set(b, { new_per_session: 30 });
    await b.sync();
    await goOn(a);
    await expectBoth([a, b], { mode: "srs", perSession: 30 });
  });

  it("is not taken for sent by a phone with the same mark, set up from the other's backup", async () => {
    const raw = createMigratedDb();
    const a = await addDevice(OLD, raw);
    const c = await addDevice(OLD);
    for (const device of [a, c]) await visitLists(device);
    await set(a, { new_per_session: 7, flashcard_mode: "srs", configured: 1 });
    for (const { sync } of [a, c, a]) await sync();
    const b = await addDevice(OLD, new Database(raw.serialize()));
    for (const { sync } of [a, b, c]) await sync();
    await set(a, { new_per_session: 20 });
    await set(b, { auto_play_audio: 1 });
    // Both bring theirs to this one, which gives the two results the same date.
    await study(c, N5, 2);
    await c.sync();
    await syncBreaksOff(b);
    await expectBoth([a, b, c], { mode: "srs", perSession: 20, audio: 1 });
  });

  it("does not come back though a phone with the same mark changed it since", async () => {
    const raw = createMigratedDb();
    const a = await addDevice(OLD, raw);
    await visitLists(a);
    await set(a, { new_per_session: 7, flashcard_mode: "srs", configured: 1 });
    await a.sync();
    const b = await addDevice(OLD, new Database(raw.serialize()));
    for (const { sync } of [a, b]) await sync();
    await set(a, { new_per_session: 20 });
    await losesAnswer(a);
    await b.sync();
    await set(b, { new_per_session: 30 });
    await b.sync();
    await set(a, { auto_play_audio: 1 });
    await expectBoth([a, b], { mode: "srs", perSession: 30, audio: 1 });
  });

  it("starts over with the list on another device, though the answer was lost", async () => {
    const [a, b] = await inStep();
    await study(a, N5, 100);
    await losesAnswer(a);
    await b.sync();
    expect(await passed(b, N5)).toHaveLength(WORDS.length);
    expect(await startOver(getUserDrizzle(b.db), N5, async (rows) => rows)).toBe(true);
    for (const { sync } of [b, a, b]) await sync();
    for (const device of [a, b]) expect(await passed(device, N5)).toEqual([]);
  });

  it("can be chosen anew elsewhere though the answer to the same choice was lost", async () => {
    const [a, b] = await inStep();
    await set(a, { new_per_session: 20 });
    await losesAnswer(a);
    await b.sync();
    await set(b, { new_per_session: 7 });
    await b.sync();
    await study(a, N5, 1);
    await expectBoth([a, b], { mode: "srs", perSession: 7 });
  });

  it("is not undone after a hard sync that broke off either", async () => {
    const [a, b] = await inStep();
    await set(b, { new_per_session: 10 });
    await b.sync();
    await resetLocalUserData(a.db);
    await study(a, N5, 1);
    await expectBoth([a, b], { mode: "srs", perSession: 10 });
  });
});

describe("with a clock that was ahead", () => {
  it.each(["another device", "this device"])(
    "sends what is studied after the lists were deleted on %s",
    async (where) => {
      const a = await addDevice(OLD);
      const b = await addDevice(NEW);
      for (const device of [a, b]) await visitLists(device);
      await study(a, N5, 5);
      for (const device of [a, b]) await device.sync();
      const real = Date.now();
      pass(3_600_000);
      await deleteSelectedData(a.db, null, new Set(["lists"]));
      await a.sync();
      vi.setSystemTime(real + 5000);
      await b.sync();
      await visitLists(a);
      const device = where === "this device" ? a : b;
      const words = await study(device, N5, 4);
      for (let i = 0; i < 2; i++) for (const { sync } of [device, a, b]) await sync();
      for (const each of [a, b]) expect(await passed(each, N5)).toEqual(words);
    },
  );
});

it("keeps the place while a step of an update waits for the next launch", async () => {
  const website = await addDevice(NEW);
  await visitLists(website);
  await setNew(website, N5, 20);
  const phone = await addDevice(OLD);
  await visitLists(phone);
  const words = await study(phone, N5, 12);
  pass(1000);
  await setNew(website, N5, 21);
  await website.sync();
  await phone.db.runAsync("PRAGMA user_version = 50");
  await phone.sync();
  expect(await passed(phone, N5)).toEqual(words);
  await website.sync();
  expect(await passed(website, N5)).toEqual(words);
});

it("leaves the cards of a study session where the order changes", async () => {
  const a = await addDevice(OLD);
  const b = await addDevice(NEW);
  for (const device of [a, b]) await visitLists(device);
  await addMissingCards(b.db, N5);
  const ids = async () =>
    (await b.db.getAllAsync<{ id: string }>("SELECT id FROM srs_cards ORDER BY id")).map(
      (card) => card.id,
    );
  const before = await ids();
  await study(a, N5, 4);
  for (const device of [a, b]) await device.sync();
  expect(await ids()).toEqual(before);
  const next = await b.db.getAllAsync<{ entry_id: number }>(
    "SELECT entry_id FROM srs_cards ORDER BY created_at LIMIT 6",
  );
  expect(next.map((card) => card.entry_id)).toEqual([1, 2, 3, 4, 60, 59]);
});

it("tells of an edit made during a sync as of one that was not sent", async () => {
  const a = await addDevice(OLD);
  await visitLists(a);
  await study(a, N5, 2);
  const { sync } = await import("./sync-engine");
  pass(1000);
  const turso = new Proxy(connect(server), {
    get: (target, key) => {
      const value = Reflect.get(target, key);
      if (key !== "batch") return value.bind(target);
      return async (statements: unknown, mode: unknown) => {
        if (/SUM\(/.test(JSON.stringify(statements))) await study(a, N5, 1);
        return target.batch(statements as never, mode as never);
      };
    },
  }) as Client;
  expect(await sync(a.db, turso, { userId: "me" })).toMatchObject({ ok: true });
  await a.db.runAsync(
    "INSERT OR REPLACE INTO sync_meta VALUES ('unsent_changes_queued', '1'), ('last_sync_completed_at', ?)",
    [now()],
  );
  expect(inCloud(N5).place).toBe(2);
  expect(await hasUnsentChanges(a.db)).toBe(true);
  await a.sync();
  expect(inCloud(N5).place).toBe(3);
  expect(await hasUnsentChanges(a.db)).toBe(false);
});

it("sends nothing of lists deleted before the first sign-in", async () => {
  const a = await addDevice(OLD);
  await visitLists(a);
  const words = await study(a, N5, 5);
  await a.sync();
  const b = await addDevice(NEW);
  await b.db.runAsync("DELETE FROM sync_meta");
  await visitLists(b);
  await study(b, N5, 2);
  await deleteSelectedData(b.db, null, new Set(["lists"]));
  await visitLists(b);
  await setDataOwner(b.db, "me");
  for (const device of [b, a]) await device.sync();
  for (const device of [a, b]) expect(await passed(device, N5)).toEqual(words);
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
