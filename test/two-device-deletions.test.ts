/** What is left of a word or a list that one device removes or adds while another uses it. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type Database from "better-sqlite3";
import { setDataOwner } from "@/db/data-owner";
import { getUserDrizzle } from "@/db/drizzle";
import { addMissingCards, dropSpareCards } from "@/db/missing-cards";
import { loadSimpleQueuePools } from "@/db/simple-queue";
import { softDelete } from "@/db/sync-helpers";
import type { WrappedUserDb } from "@/db/user-db";
import { cardsIn, singleList } from "@/lib/list-scope";
import { addEntryToList, removeEntryFromList } from "@/lib/quick-bookmark";
import { answerInPlace, nextSequentialCards } from "@/lib/study-place";
import { useListsStore } from "@/stores/lists";
import { UNLIMITED } from "@/stores/simple-srs";
import { createNativeTestDb } from "./native-user-db";
import { oldSync } from "./old-app";
import { connect, createSyncServer } from "./sync-server";
import { createTestDb } from "./test-db";

vi.mock("@/lib/sentry", () => ({ captureException: () => {} }));
vi.mock("@/components/GlobalErrorHandler", () => ({ notifyDbError: () => {} }));

const LIST = "l";
interface Device {
  db: WrappedUserDb;
  sync: () => Promise<{ pulled: number; pushed: number }>;
}
let server: Database.Database;

const now = () => new Date().toISOString();
const later = (ms = 1000) => vi.setSystemTime(Date.now() + ms);

async function addDevice(kind: "web" | "native" | "old" = "web"): Promise<Device> {
  vi.resetModules(); // the engine knows the server's columns by device
  const { sync } = await import("@/db/sync-engine");
  const db = kind === "native" ? createNativeTestDb() : createTestDb();
  await setDataOwner(db, "me");
  return {
    db,
    sync: async () => {
      later();
      if (kind === "old") await oldSync(db, connect(server));
      const result =
        kind === "old"
          ? { ok: true, pulled: 0, pushed: 0 }
          : await sync(db, connect(server), { userId: "me" });
      expect(result).toMatchObject({ ok: true });
      later();
      return result;
    },
  };
}

const add = async ({ db }: Device, word: number) => {
  await addEntryToList(getUserDrizzle(db), word, LIST);
  later();
};
const remove = async ({ db }: Device, word: number) => {
  await removeEntryFromList(getUserDrizzle(db), word, LIST);
  later();
};
const review = async ({ db }: Device, word: number) => {
  await db.runAsync(
    `UPDATE srs_cards SET simple_stage = 1, simple_n = 1, simple_interval = 5, updated_at = ?
     WHERE list_id = ? AND entry_id = ? AND deleted_at IS NULL`,
    [now(), LIST, word],
  );
  later();
};
const studyInOrder = async ({ db }: Device) => {
  const user = getUserDrizzle(db);
  const [word] = await nextSequentialCards(user, LIST, 1, async (rows) => rows);
  await answerInPlace(user, LIST, word.id, true);
  later();
};
const deleteList = async ({ db }: Device) => {
  for (const table of ["srs_cards", "list_entries"]) {
    await softDelete(db, table, "list_id = ?", [LIST]);
    later(1);
  }
  await softDelete(db, "lists", "id = ?", [LIST]);
  later();
};

/** The words the list shows, in order. */
const words = async ({ db }: Device) =>
  (
    await db.getAllAsync<{ entry_id: number }>(
      `SELECT entry_id FROM list_entries WHERE list_id = ? AND deleted_at IS NULL
       ORDER BY position, added_at, id`,
      [LIST],
    )
  ).map((row) => row.entry_id);

/** The words a session asks, and how far each is. */
async function asked({ db }: Device) {
  await dropSpareCards(db, singleList(LIST));
  await addMissingCards(db, LIST);
  const { dueRows, newRows } = await loadSimpleQueuePools({
    query: (sql, args) => db.getAllAsync(sql, args as any[]),
    scope: cardsIn(singleList(LIST)),
    dueCutoffDays: 1e6,
    newCap: UNLIMITED,
  });
  const byWord = (a: string, b: string) => a.localeCompare(b);
  return [...dueRows, ...newRows]
    .map((card) => `${card.entryId}:${card.simpleInterval ?? "new"}`)
    .sort(byWord);
}

const listsShown = async ({ db }: Device) => {
  await useListsStore.getState().load(db);
  return useListsStore.getState().lists.map((list) => `${list.name} ${list.entryCount}`);
};

const settle = async (devices: Device[]) => {
  for (let round = 0; round < 4; round++) for (const device of devices) await device.sync();
};

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-03-10T10:00:00Z"), toFake: ["Date"] });
  for (const level of ["log", "warn", "error"] as const)
    vi.spyOn(console, level).mockImplementation(() => {});
  server = createSyncServer();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** Every device has a list with these words. */
async function share(devices: Device[], entries = [1, 2, 3]) {
  const [first] = devices;
  await first.db.runAsync(
    "INSERT INTO lists (id, name, created_at, updated_at) VALUES (?, 'List', ?, ?)",
    [LIST, now(), now()],
  );
  for (const word of entries) await add(first, word);
  for (const device of devices) await device.sync();
}

describe.each([
  ["web", "a first"],
  ["web", "b first"],
  ["native", "a first"],
  ["native", "b first"],
  ["old", "a first"],
  ["old", "b first"],
] as const)("beside a device on %s, %s", (kind, order) => {
  let a: Device;
  let b: Device;
  let both: Device[];
  /** Those whose app has this build. */
  let ours: Device[];
  beforeEach(async () => {
    [a, b] = [await addDevice(), await addDevice(kind)];
    both = order === "a first" ? [a, b] : [b, a];
    ours = kind === "old" ? [a] : [a, b];
  });

  it("does not ask a removed word that was reviewed elsewhere since, and keeps its card", async () => {
    await share([a, b]);
    await remove(a, 2);
    await review(b, 2);
    await settle(both);
    for (const device of ours) {
      expect(await words(device)).toEqual([1, 3]);
      expect(await asked(device)).toEqual(["1:new", "3:new"]);
    }
    await add(a, 2);
    await settle(both);
    for (const device of ours) expect(await asked(device)).toEqual(["1:new", "2:5", "3:new"]);
  });

  it("keeps a deleted list away though it was studied elsewhere since", async () => {
    await share([a, b]);
    await deleteList(a);
    await studyInOrder(b);
    await settle(both);
    for (const device of ours) expect(await listsShown(device)).toEqual([]);
  });

  it("shows it with a word that was added to it since", async () => {
    await share([a, b]);
    await deleteList(a);
    await add(b, 9);
    await studyInOrder(b);
    await settle(both);
    for (const device of ours) expect(await listsShown(device)).toEqual(["List 1"]);
  });

  it("makes one of a word that both added", async () => {
    await share([a, b]);
    await add(a, 9);
    await add(b, 9);
    await settle(both);
    for (const device of ours) {
      expect(await words(device)).toEqual([1, 2, 3, 9]);
      expect(await asked(device)).toEqual(["1:new", "2:new", "3:new", "9:new"]);
    }
    // And that is the end of it.
    for (const device of ours) await device.sync();
    for (const device of ours) expect(await device.sync()).toMatchObject({ pulled: 0, pushed: 0 });

    await remove(b, 9);
    await settle(both);
    for (const device of ours) expect(await words(device)).toEqual([1, 2, 3]);
  });
});

describe("a word that several devices added", () => {
  it.each([
    [0, 1, 2],
    [0, 2, 1],
    [1, 0, 2],
    [1, 2, 0],
    [2, 0, 1],
    [2, 1, 0],
  ])("is one on all three, syncing in the order %i, %i, %i", async (...order) => {
    const devices = [await addDevice(), await addDevice(), await addDevice()];
    await share(devices);
    for (const device of devices) await add(device, 9);
    await review(devices[1], 9);
    await settle(order.map((i) => devices[i]));
    for (const device of devices) {
      expect(await words(device)).toEqual([1, 2, 3, 9]);
      expect(await asked(device)).toEqual(["1:new", "2:new", "3:new", "9:5"]);
    }
    await remove(devices[order[0]], 9);
    await settle(order.map((i) => devices[i]));
    for (const device of devices) expect(await words(device)).toEqual([1, 2, 3]);
  });

  it("stays if it was removed and added again, though the removal arrives last", async () => {
    const [a, b] = [await addDevice(), await addDevice()];
    await share([a, b], [2]);
    const [{ id: first }] = await a.db.getAllAsync<{ id: string }>("SELECT id FROM list_entries");
    await b.db.runAsync("UPDATE list_entries SET id = '0'");
    server.exec("UPDATE list_entries SET id = '0'");
    await a.db.runAsync("UPDATE list_entries SET id = '0' WHERE id = ?", [first]);
    await remove(b, 2);
    const removed = await b.db.getFirstAsync<any>("SELECT * FROM list_entries WHERE id = '0'");
    await add(b, 2);
    // As if `b` had been cut off after sending the new entry.
    await b.db.runAsync(
      "UPDATE list_entries SET deleted_at = NULL, updated_at = '' WHERE id = '0'",
    );
    await b.sync();
    await a.sync();
    expect(await words(a)).toEqual([2]);
    await b.db.runAsync("UPDATE list_entries SET deleted_at = ?, updated_at = ? WHERE id = '0'", [
      removed.deleted_at,
      removed.updated_at,
    ]);
    await settle([b, a]);
    expect([await words(a), await words(b)]).toEqual([[2], [2]]);
  });
});

it("sends what it made one of a word that has been there twice for long", async () => {
  const a = await addDevice();
  await share([a]);
  later(86_400_000);
  await a.sync();
  server.exec(`INSERT INTO list_entries (id, list_id, entry_id, added_at, position, updated_at)
    SELECT 'twin', list_id, entry_id, added_at, 9, updated_at FROM list_entries WHERE entry_id = 2`);
  server.exec("UPDATE sync_meta SET value = value + 1 WHERE key = 'push_version'");
  await a.sync();
  expect(await words(a)).toEqual([1, 2, 3]);
  const live = "SELECT COUNT(*) FROM list_entries WHERE entry_id = 2 AND deleted_at IS NULL";
  expect(server.prepare(live).pluck().get()).toBe(1);
});

describe("a list without words", () => {
  it("is still shown if they were removed one by one", async () => {
    const a = await addDevice();
    await share([a]);
    for (const word of [1, 2, 3]) await remove(a, word);
    expect(await listsShown(a)).toEqual(["List 0"]);
  });

  it("is still shown if some of them had been there twice", async () => {
    const [a, b] = [await addDevice(), await addDevice()];
    await share([a, b]);
    for (const device of [a, b]) for (const word of [8, 9]) await add(device, word);
    await settle([a, b]);
    for (const word of [1, 2, 3, 8, 9]) await remove(a, word);
    await settle([a, b]);
    for (const device of [a, b]) expect(await listsShown(device)).toEqual(["List 0"]);
  });

  it("comes back if it had one word, as that looks like removing the word", async () => {
    const [a, b] = [await addDevice(), await addDevice()];
    await share([a, b], [1]);
    await deleteList(a);
    await studyInOrder(b);
    await settle([a, b]);
    for (const device of [a, b]) expect(await listsShown(device)).toEqual(["List 0"]);
  });
});

it("asks the cards of a built-in list whose words are not here yet", async () => {
  const { db } = await addDevice();
  await db.runAsync("PRAGMA foreign_keys = OFF");
  await db.runAsync(
    `INSERT INTO srs_cards (id, list_id, entry_id, due, stability, difficulty, elapsed_days,
       scheduled_days, reps, lapses, state, created_at, updated_at)
     VALUES ('c', 'default-rtk', 1, '', 0, 0, 0, 0, 1, 0, 2, '', '')`,
  );
  const { clause, args } = cardsIn(singleList("default-rtk"));
  expect(await db.getAllAsync(`SELECT id FROM srs_cards WHERE ${clause}`, args)).toHaveLength(1);
});
