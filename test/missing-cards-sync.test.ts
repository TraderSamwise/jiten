/** Cards made for words without one, on devices that sync through the real engine. */
import type { InStatement } from "@libsql/client/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type Database from "better-sqlite3";
import { addCrownedCards, addMissingCards, dropSpareCards } from "@/db/missing-cards";
import type { CourseProgressRow } from "@/db/rtk-progress";
import { setDataOwner } from "@/db/data-owner";
import { getUserDrizzle } from "@/db/drizzle";
import { singleList } from "@/lib/list-scope";
import { addEntryToList, removeEntryFromList } from "@/lib/quick-bookmark";
import type { CourseFrame } from "@/lib/rtk-course";
import { graduateFrames, lessonListId } from "@/lib/rtk-graduate";
import { connect, createSyncServer } from "./sync-server";
import { createTestDb } from "./test-db";

vi.mock("@/lib/sentry", () => ({ captureException: () => {} }));

const DEFAULT = "default-jlpt-n5-words";
const WORDS = [1, 2, 3];
const ANSWER = "UPDATE srs_cards SET state = ?, reps = ?, updated_at = ? WHERE id = ?";
const CARD_COLUMNS =
  "entry_id, list_id, due, stability, difficulty, elapsed_days, scheduled_days, reps, lapses, state, created_at, updated_at";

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
  await setDataOwner(db, "me");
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
      const result = await sync(db, client, { userId: "me" });
      later();
      return result;
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-03-10T10:00:00Z"), toFake: ["Date"] });
  server = createSyncServer();
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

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
    `UPDATE srs_cards SET state = 2, reps = ?, updated_at = ? WHERE id = (
       SELECT id FROM srs_cards WHERE list_id = ? AND entry_id = ? AND deleted_at IS NULL
       ORDER BY reps DESC LIMIT 1)`,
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
  await dropSpareCards(db, singleList(listId));
  await addMissingCards(db, listId);
}

/** Both devices open the list again, which is when spare cards go. */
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

  it("keeps both histories of a word studied before its card came", async () => {
    const [a, b] = [await addDevice(), await addDevice()];
    await makeOwnList(a);
    await a.sync();
    await b.sync(cutOff);
    await open(b, "own");
    await study(b, "own", 1, 1);
    await study(b, "own", 2, 1);
    await settle("own", a, b);
    expect(await cards(a, "own")).toEqual(["1:1", "1:9", "2:1", "3:0"]);
    expect(await cards(b, "own")).toEqual(["1:1", "1:9", "2:1", "3:0"]);
  });
});

describe("a default list opened on two devices", () => {
  it.each([
    [2, ["1:9", "2:4", "3:0"]],
    [1, ["1:4", "1:9", "2:0", "3:0"]], // the same word on both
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

describe("a word with two cards", () => {
  /** Word 1 has card X with 2 answers from A, and card Y with 3 from B; B has seen both. */
  async function twoCards() {
    const [a, b] = [await addDevice(), await addDevice()];
    await open(a, DEFAULT);
    await open(b, DEFAULT);
    await study(a, DEFAULT, 1, 2);
    await a.sync();
    await study(b, DEFAULT, 1, 3);
    await b.sync();
    return [a, b];
  }

  it("keeps one, though each device had reason to choose another", async () => {
    const [a, b] = await twoCards();
    await study(a, DEFAULT, 1, 5);
    await a.sync();
    await open(a, DEFAULT);
    later();
    await open(b, DEFAULT);
    await settle(DEFAULT, a, b);
    for (const device of [a, b]) {
      expect(await cards(device, DEFAULT)).toEqual(["1:3", "1:5", "2:0", "3:0"]);
    }
  });

  it("keeps the one studied while another device found it had no progress", async () => {
    const [a, b] = [await addDevice(), await addDevice()];
    await makeOwnList(a);
    await a.sync();
    await b.sync();
    // B adds word 2 once more, as before a first sync; A sees that card unstudied.
    await b.db.runAsync(
      `INSERT INTO srs_cards (id, ${CARD_COLUMNS}) SELECT 'zzz', ${CARD_COLUMNS} FROM srs_cards WHERE entry_id = 2`,
    );
    const at = new Date().toISOString();
    await b.db.runAsync("UPDATE srs_cards SET updated_at = ? WHERE id = 'zzz'", [at]);
    later();
    await b.sync();
    await a.sync();
    expect(await cards(a, "own")).toEqual(["1:9", "2:0", "2:0", "3:0"]);
    await b.db.runAsync(
      "UPDATE srs_cards SET state = 2, reps = 7, updated_at = ? WHERE id = 'zzz'",
      [new Date().toISOString()],
    );
    later();
    await a.db.runAsync("UPDATE srs_cards SET updated_at = ? WHERE entry_id = 2 AND id <> 'zzz'", [
      new Date().toISOString(),
    ]);
    await open(a, "own"); // drops it, later than that answer
    expect(await cards(a, "own")).toEqual(["1:9", "2:0", "3:0"]);
    await settle("own", a, b);
    expect(await cards(a, "own")).toEqual(["1:9", "2:7", "3:0"]);
    expect(await cards(b, "own")).toEqual(["1:9", "2:7", "3:0"]);
  });

  it("is not asked once it was removed on another device", async () => {
    const [a, b] = [await addDevice(), await addDevice()];
    await makeOwnList(a);
    await a.db.runAsync("DELETE FROM srs_cards"); // as an import without history
    await a.sync();
    await b.sync();
    await open(a, "own");
    await open(b, "own");
    await removeEntryFromList(getUserDrizzle(a.db), 1, "own");
    await a.sync();
    await b.sync();
    await open(b, "own");
    expect(await cards(b, "own")).toEqual(["2:0", "3:0"]);
  });
});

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

/** Any order of opening, studying, syncing and losing the connection. */
it.each(
  Array.from({ length: 40 }, (_, i) => [i % 2 ? "a lesson" : "a default list", i + 1] as const),
)("loses no answer between devices in %s (seed %i)", async (kind, seed) => {
  const inLesson = kind === "a lesson";
  const listId = inLesson ? LESSON : DEFAULT;
  let state = seed * 2654435761;
  const random = (below: number) => {
    state = (Math.imul(state ^ (state >>> 15), 0x2c1b3c6d) + 0x6d2b79f5) | 0;
    return ((state ^ (state >>> 13)) >>> 0) % below;
  };
  const devices = [];
  for (let i = 0; i < 2 + (seed % 2); i++) {
    devices.push(await (inLesson ? addLesson() : addDevice()));
  }
  /** The answers of each card as last given, on whichever device. */
  const answers = new Map<string, string>();
  const crowned = new Set<string>();

  for (let step = 0; step < 30; step++) {
    const device = devices[random(devices.length)];
    later(1 + random(100_000));
    const action = random(inLesson ? 6 : 5);
    if (action === 0) await device.sync();
    else if (action === 1) {
      await device.sync(async () => {
        throw new Error("Network request failed");
      });
    } else if (action === 2) await open(device, listId);
    else if (action === 5) {
      const word = String(WORDS[random(WORDS.length)]);
      await crown(device, word);
      crowned.add(word);
    } else {
      const live = await device.db.getAllAsync<{ id: string; word: string; reps: number }>(
        `SELECT id, COALESCE(kanji_literal, entry_id) AS word, reps FROM srs_cards
           WHERE deleted_at IS NULL ORDER BY word, id`,
      );
      if (live.length === 0) continue;
      const { id, word, reps } = live[random(live.length)];
      await device.db.runAsync(ANSWER, [2, reps + 1, new Date().toISOString(), id]);
      answers.set(id, `${word}:${reps + 1}`);
    }
  }

  for (let round = 0; round < 2; round++) {
    for (const device of devices) {
      await device.sync();
      await open(device, listId);
    }
  }
  const studied = [...answers.values()];
  for (const { db } of devices) {
    const live = (
      await db.getAllAsync<{ card: string }>(
        `SELECT COALESCE(kanji_literal, entry_id) || ':' || reps AS card FROM srs_cards
           WHERE deleted_at IS NULL`,
      )
    ).map((row) => row.card);
    expect(live.filter((card) => !card.endsWith(":0")).sort()).toEqual([...studied].sort());
    // One without progress for each word that nobody studied. A lesson has only
    // the kanji met so far, or all of them where it was opened as a list.
    const fresh = live.filter((card) => card.endsWith(":0")).map((card) => card.slice(0, -2));
    expect(new Set(fresh).size).toBe(fresh.length);
    const all = [...fresh, ...studied.map((card) => card.split(":")[0])];
    expect(all).toEqual(expect.arrayContaining(inLesson ? [...crowned] : WORDS.map(String)));
    expect(fresh.filter((word) => studied.some((card) => card.startsWith(`${word}:`)))).toEqual([]);
  }
});

describe("a kanji crowned on two devices", () => {
  const kanji = async ({ db }: Device) =>
    (
      await db.getAllAsync<{ card: string }>(
        `SELECT kanji_literal || ':' || reps AS card FROM srs_cards
         WHERE list_id = ? AND deleted_at IS NULL ORDER BY 1`,
        [LESSON],
      )
    ).map((row) => row.card);

  /** The first node of the lesson is crowned: 1 and four more, but not 2 and 3. */
  const openCourse = ({ db }: Device) =>
    addCrownedCards(db, dictionary, [{ unit: 1, node: 0, crown: 3 }] as CourseProgressRow[]);
  const dictionary = {
    getAllAsync: async () =>
      ["1", "a", "b", "c", "d", "2", "3"].map((literal, i) => ({
        literal,
        heisig_index: i + 1,
        heisig_keyword: "",
        heisig_lesson: 1,
      })),
  } as unknown as Parameters<typeof addCrownedCards>[1];

  it("gets the card it was crowned without, unless it was removed from the lesson", async () => {
    const device = await addLesson();
    await openCourse(device);
    await openCourse(device);
    expect(await kanji(device)).toEqual(["1:0"]);
    await device.db.runAsync("UPDATE srs_cards SET deleted_at = 'then'");
    await device.db.runAsync(
      "UPDATE list_entries SET deleted_at = 'then' WHERE kanji_literal = '1'",
    );
    await openCourse(device);
    expect(await kanji(device)).toEqual([]);
  });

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

  it("keeps a card, though an answer to one was taken back", async () => {
    const [a, b] = [await addLesson(), await addLesson()];
    await crown(a, "1");
    await a.db.runAsync("UPDATE srs_cards SET id = 'first'");
    await a.sync();
    await crown(b, "1");
    await b.db.runAsync("UPDATE srs_cards SET id = 'second'");
    await b.sync();
    await b.db.runAsync(ANSWER, [2, 1, new Date().toISOString(), "second"]);
    later();
    await b.sync();
    await a.sync();
    await b.db.runAsync(ANSWER, [0, 0, new Date().toISOString(), "second"]);
    later();
    await open(a, LESSON);
    await open(b, LESSON);
    for (const device of [b, a, b, a]) await device.sync();
    expect(await kanji(a)).toEqual(["1:0"]);
    expect(await kanji(b)).toEqual(["1:0"]);
  });

  it("keeps a card, though both devices took an answer back", async () => {
    const [a, b] = [await addLesson(), await addLesson()];
    await crown(a, "1");
    await a.db.runAsync("UPDATE srs_cards SET id = 'first'");
    await crown(b, "1");
    await b.db.runAsync("UPDATE srs_cards SET id = 'second'");
    await a.db.runAsync(ANSWER, [2, 1, new Date().toISOString(), "first"]);
    await b.db.runAsync(ANSWER, [2, 1, new Date().toISOString(), "second"]);
    for (const device of [a, b, a]) await device.sync();
    await a.db.runAsync(ANSWER, [0, 0, new Date().toISOString(), "first"]);
    await b.db.runAsync(ANSWER, [0, 0, new Date().toISOString(), "second"]);
    later();
    await open(a, LESSON);
    await open(b, LESSON);
    for (const device of [b, a, b, a]) await device.sync();
    // Each dropped the card that the other had kept.
    for (const device of [a, b]) {
      expect(await kanji(device)).toEqual([]);
      await openCourse(device);
      expect(await kanji(device)).toEqual(["1:0"]);
    }
    await settle(LESSON, a, b);
    await study(a, LESSON, 0);
    await settle(LESSON, a, b);
    for (const device of [a, b]) expect(await kanji(device)).toEqual(["1:9"]);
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
  const words = JSON.stringify(Array.from({ length: 30_000 }, (_, i) => i + 10));
  await db.runAsync(
    `INSERT INTO list_entries (id, list_id, entry_id, added_at)
     SELECT 'w' || value, ?, value, '' FROM json_each(?)`,
    [DEFAULT, words],
  );
  await open({ db }, DEFAULT);
  await db.runAsync("UPDATE srs_cards SET state = 2, updated_at = '2026' WHERE entry_id < 10000");
  await db.runAsync("DELETE FROM srs_cards WHERE entry_id >= 20000");
  const started = performance.now();
  await open({ db }, DEFAULT);
  expect(performance.now() - started).toBeLessThan(1500);
  expect(await cards({ db } as Device, DEFAULT)).toHaveLength(30_003);
});
