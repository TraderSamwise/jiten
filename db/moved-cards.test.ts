/**
 * A sync after the built-in lists got their fixed ids, cut off at each of its requests, and
 * the next one, which goes on with what the first had found.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import SQLite from "better-sqlite3";
import type Database from "better-sqlite3";
import type { Client } from "@libsql/client/web";
import { connect, createSyncServer } from "@/test/sync-server";
import { createMigratedDb, createTestDb, withStatements } from "@/test/test-db";
import { giveDefaultsFixedIds } from "./default-ids";
import { moveCardsInCloud } from "./moved-cards";
import { compare } from "./sync-compare";
import { sync } from "./sync-engine";
import { CARDS_MOVED_KEY, COMPARED_VERSION_KEY } from "./sync-local";
import type { WrappedUserDb } from "./user-db";

vi.mock("@/db/data-owner", () => ({ requireOwner: async () => {} }));
vi.mock("@/lib/sentry", () => ({ captureException: () => {} }));

const day = (n: number) => new Date(Date.UTC(2026, 2, n)).toISOString();
const WORDS = "default-jlpt-n5-words";

type Row = Record<string, string | number>;
function insert(file: Database.Database, table: string, row: Row) {
  const names = Object.keys(row);
  file
    .prepare(`INSERT INTO ${table} (${names}) VALUES (${names.map((name) => `@${name}`)})`)
    .run(row);
}
const addList = (file: Database.Database, id: string, name: string, is_default: number) =>
  insert(file, "lists", { id, name, is_default, created_at: day(1), updated_at: day(3) });
const addWord = (file: Database.Database, id: string, list_id: string, entry_id: number) =>
  insert(file, "list_entries", {
    ...{ id, list_id, entry_id, position: entry_id, added_at: day(1), updated_at: day(1) },
  });
const addCard = (file: Database.Database, id: string, list_id: string) =>
  insert(file, "srs_cards", {
    ...{ id, entry_id: 1, list_id, due: day(1), stability: 0, difficulty: 0 },
    ...{ elapsed_days: 0, scheduled_days: 0, reps: 4, lapses: 0, state: 2 },
    ...{ created_at: day(1), updated_at: day(1) },
  });
const addSession = (file: Database.Database, list_id: string) =>
  insert(file, "practice_sessions", {
    ...{ id: list_id, session_id: list_id, list_id, practice_mode: "simple" },
    ...{ started_at: day(2), duration_ms: 1, total_items: 1, correct_count: 1 },
  });
const addNote = (file: Database.Database, literal: string) =>
  insert(file, "user_kanji_notes", { literal, mnemonic: "m", updated_at: day(2) });
const review = (file: Database.Database, id: string, reps: number) =>
  file
    .prepare("UPDATE srs_cards SET reps = ?, updated_at = ? WHERE id = ?")
    .run(reps, new Date().toISOString(), id);
const live = (file: Database.Database, columns: string, from: string) =>
  file
    .prepare(`SELECT ${columns} FROM ${from} AND deleted_at IS NULL ORDER BY 1`)
    .raw()
    .all()
    .map((row) => (row as unknown[]).join(" "));

/** Every open of a file is another connection to the app, as its caches go by that. */
const open = (file: Database.Database) => createTestDb(file);
const syncs = (file: Database.Database, cloud: Client) =>
  sync(open(file), cloud, { userId: "me", background: true });

let server: Database.Database;
beforeEach(() => {
  for (const level of ["log", "warn", "error"] as const)
    vi.spyOn(console, level).mockImplementation(() => {});
});
afterEach(() => void vi.restoreAllMocks());

/** Two devices on a build before JTN-87, and what only a compare finds, on either side. */
async function twoDevices() {
  server = createSyncServer();
  const [file, other] = [createMigratedDb(), createMigratedDb()];
  // Its check is left out here, but no sync runs on data without one.
  for (const each of [file, other])
    insert(each, "sync_meta", { key: "data_owner", value: "me@test" });
  file.exec("INSERT INTO app_flags (key, value) VALUES ('default_ids_migrated', '1')");
  addList(file, "one", "JLPT N5 Words", 1);
  addList(file, "mine", "Mine", 0);
  for (const list of ["one", "mine"])
    for (const n of [1, 2]) addWord(file, `${list}-${n}`, list, n);
  for (const id of ["a", "b", "c"]) addCard(file, id, "one");
  addCard(file, "of mine", "mine");
  for (const each of [file, other])
    expect(await syncs(each, connect(server))).toMatchObject({ ok: true });
  review(other, "b", 9);
  expect(await syncs(other, connect(server))).toMatchObject({ ok: true });
  // As the builds of 7 March 2026 sent it, and builds that did not make one of two words.
  addList(server, "one", "JLPT N5 Words", 1);
  for (const list of ["one", "mine"]) addWord(server, `${list}-again`, list, 1);
  addNote(server, "水");
  addNote(file, "火");
  for (const each of [file, other])
    each
      .prepare("DELETE FROM sync_meta WHERE key IN (?, ?)")
      .run(COMPARED_VERSION_KEY, CARDS_MOVED_KEY);
  return [file, other];
}
const getsFixedIds = async (file: Database.Database) => {
  file.exec("DELETE FROM app_flags WHERE key = 'default_ids_migrated'");
  await giveDefaultsFixedIds(open(file));
};
/** As builds before JTN-87 did it, which kept the date of the cards. */
const gotFixedIds = async (file: Database.Database) => {
  file.pragma("foreign_keys = OFF");
  for (const table of ["list_entries", "srs_cards"])
    file.exec(`UPDATE ${table} SET list_id = '${WORDS}' WHERE list_id = 'one'`);
  file.exec(`UPDATE lists SET id = '${WORDS}' WHERE id = 'one'`);
  file.pragma("foreign_keys = ON");
};

/** The connection of one app, which is lost at request `n`, or just after the server did it. */
function cutOffAt(n: number, answered: boolean) {
  const cloud = connect(server);
  const seen = { requests: 0, compares: 0, armed: true };
  for (const name of ["execute", "batch", "migrate"] as const) {
    const request = cloud[name].bind(cloud) as (statements: unknown) => Promise<never>;
    cloud[name] = (async (statements: unknown) => {
      const isLost = seen.requests++ === n && seen.armed;
      if (isLost && !answered) throw new Error("Network request failed");
      const answer = await request(statements);
      if (isLost) throw new Error("Network request failed");
      // Its last request. One that is itself cut off begins again.
      if (/ AS pk, updated_at AS at /.test(JSON.stringify(statements))) seen.compares++;
      return answer;
    }) as never;
  }
  return { cloud, seen };
}

describe.each([
  ["just now", getsFixedIds],
  ["by an earlier build", gotFixedIds],
])("a sync after a list got its fixed id %s", (_when, move) => {
  it.each([
    ["before the server did it", false],
    ["after the server did it", true],
  ])("can be cut off at any request, %s", async (_which, answered) => {
    let cut = 0;
    for (let ok = false; !ok; cut++) {
      const [file, other] = await twoDevices();
      await move(file);
      const { cloud, seen } = cutOffAt(cut, answered);
      ok = (await syncs(file, cloud)).ok;
      seen.armed = false;
      review(file, "c", 7);
      expect(await syncs(file, cloud)).toMatchObject({ ok: true });
      const at = `cut off at request ${cut}`;
      expect(seen.compares, at).toBe(1);

      for (const each of [other, file, other])
        expect(await syncs(each, connect(server))).toMatchObject({ ok: true });
      for (const each of [server, file, other]) {
        expect(live(each, "id, list_id, reps", "srs_cards WHERE 1"), at).toEqual([
          ...[`a ${WORDS} 4`, `b ${WORDS} 9`, `c ${WORDS} 7`],
          "of mine mine 4",
        ]);
        expect(live(each, "entry_id", "list_entries WHERE list_id = 'mine'"), at).toEqual([
          "1",
          "2",
        ]);
        expect(live(each, "literal", "user_kanji_notes WHERE 1"), at).toEqual(["水", "火"]);
      }
      expect(live(file, "id", `list_entries WHERE list_id = '${WORDS}'`), at).toEqual([
        "one-1",
        "one-2",
      ]);
      const { pull, push } = await compare(open(file), connect(server));
      expect([...pull, ...push], at).toEqual([]);
    }
  });
});

it("goes on with what it found though the list only then gets it", async () => {
  const [file, other] = await twoDevices();
  const cloud = connect(server);
  const { migrate } = cloud;
  cloud.migrate = async () => {
    throw new Error("Network request failed");
  };
  // The list still has its old id, so there is nothing to move in the cloud yet.
  expect(await syncs(file, cloud)).toMatchObject({ ok: false });
  cloud.migrate = migrate;
  await getsFixedIds(file);
  for (const each of [file, other, file])
    expect(await syncs(each, each === file ? cloud : connect(server))).toMatchObject({
      ok: true,
    });
  for (const each of [server, file, other])
    expect(live(each, "id, list_id, reps", "srs_cards WHERE list_id != 'mine'")).toEqual([
      ...[`a ${WORDS} 4`, `b ${WORDS} 9`, `c ${WORDS} 4`],
    ]);
  expect(live(file, "id", `list_entries WHERE list_id = '${WORDS}'`)).toEqual(["one-1", "one-2"]);
});

describe("a server that refuses writes, or a device that does", () => {
  const MINUTE = 60_000;
  let device: Database.Database;
  let cloud: Client;
  let refuses: boolean;
  let seen: { searches: number; compares: number };

  beforeEach(async () => {
    vi.useFakeTimers({ now: new Date("2026-06-01T10:00:00Z"), toFake: ["Date"] });
    [device] = await twoDevices();
    cloud = connect(server);
    refuses = true;
    seen = { searches: 0, compares: 0 };
    const { batch, migrate } = cloud;
    cloud.batch = async (statements, mode) => {
      const text = JSON.stringify(statements);
      if (/SELECT id, list_id FROM srs_cards/.test(text)) seen.searches++;
      if (/ AS pk, updated_at AS at /.test(text)) seen.compares++;
      return batch(statements, mode);
    };
    cloud.migrate = async (statements) => {
      if (refuses) throw new Error("database or disk is full");
      return migrate(statements);
    };
  });
  afterEach(() => void vi.useRealTimers());

  /** The app tries every 30 seconds. */
  async function tries(n: number, { background = true, db = open(device) as WrappedUserDb } = {}) {
    const results: boolean[] = [];
    for (let i = 0; i < n; i++) {
      results.push((await sync(db, cloud, { userId: "me", background })).ok);
      vi.setSystemTime(Date.now() + MINUTE / 2);
    }
    return results;
  }
  const none = (n: number) => Array(n).fill(false);
  const cardsThere = () => live(server, "id, list_id", "srs_cards WHERE list_id != 'mine'");
  const MOVED = [`a ${WORDS}`, `b ${WORDS}`, `c ${WORDS}`];

  it("is searched once in ten minutes for cards to move", async () => {
    await gotFixedIds(device);
    expect(await tries(20)).toEqual(none(20));
    expect(seen).toEqual({ searches: 1, compares: 0 });
    expect(await tries(20)).toEqual(none(20));
    expect(seen).toEqual({ searches: 2, compares: 0 });
  });

  it("is searched once if there is none to move", async () => {
    await gotFixedIds(device);
    server.pragma("foreign_keys = OFF");
    server.exec(`UPDATE srs_cards SET list_id = '${WORDS}' WHERE list_id = 'one'`);
    server.pragma("foreign_keys = ON");
    expect(await tries(20)).toEqual(none(20));
    expect(seen).toEqual({ searches: 1, compares: 1 });
  });

  it("gets the cards moved at the first try after it takes writes again", async () => {
    await gotFixedIds(device);
    await tries(5);
    refuses = false;
    expect(await tries(1)).toEqual([true]);
    expect(cardsThere()).toEqual(MOVED);
    // Once more for what came after the first search, and never again.
    await tries(5);
    expect(seen.searches).toBe(2);
  });

  it("is searched each time the user asks", async () => {
    await gotFixedIds(device);
    await tries(3);
    await tries(3, { background: false });
    expect(seen.searches).toBe(4);
  });

  /** The device has no room for what `isRefused` says. */
  const full = (isRefused: (key: unknown) => boolean) =>
    withStatements(open(device), (db) => ({
      runAsync: async (sql, params) => {
        if (isRefused(params?.[0])) throw new Error("database or disk is full");
        return db.runAsync(sql, params);
      },
    }));

  it.each([
    ["cards to move", async () => {}],
    ["none", async () => void server.exec("DELETE FROM srs_cards WHERE list_id = 'one'")],
  ])("is searched twice at most for a device without any room, with %s", async (_what, change) => {
    addSession(server, "one");
    await gotFixedIds(device);
    await change();
    refuses = false;
    await tries(20, { db: full(() => true) });
    expect(seen.searches).toBeLessThanOrEqual(2);
    expect(seen.compares).toBe(1);
  });

  it("gets what a device has that finds no room to note the search", async () => {
    // With another of its date, the list's row alone says what the old id stood for.
    addList(server, "two", "JLPT N4 Words", 1);
    addSession(server, "one");
    await gotFixedIds(device);
    refuses = false;
    const db = full((key) => key === CARDS_MOVED_KEY);
    addNote(device, "木");
    expect(await tries(10, { db })).toEqual(Array(10).fill(true));
    expect(seen.searches).toBe(1);
    expect(cardsThere()).toEqual(MOVED);
    expect(live(server, "literal", "user_kanji_notes WHERE 1")).toEqual(["木", "水", "火"]);
    // Noted by the next search that finds room, and what came since is moved first: here a card
    // that a device which has yet to update sent again.
    server.exec("UPDATE srs_cards SET list_id = 'one' WHERE id = 'a'");
    await tries(11);
    expect(cardsThere()).toEqual(MOVED);
    await tries(30);
    expect(seen.searches).toBe(2);
  });

  it.each([
    ["the server refused", () => tries(2)],
    ["the device could not note", () => tries(2, { db: full((key) => key === CARDS_MOVED_KEY) })],
  ])(
    "gets the cards and sessions moved of a list that has its fixed id only since %s",
    async (what, wait) => {
      addList(device, "two", "JLPT N4 Words", 1);
      addCard(device, "d", "two");
      server.pragma("foreign_keys = OFF");
      addList(server, "two", "JLPT N4 Words", 1);
      addCard(server, "d", "two");
      addSession(server, "two");
      server.pragma("foreign_keys = ON");
      await gotFixedIds(device);
      refuses = what === "the server refused";
      await wait();
      refuses = false;
      await getsFixedIds(device);
      vi.setSystemTime(Date.now() + 10 * MINUTE);
      expect(await tries(2)).toEqual([true, true]);
      expect(cardsThere()).toEqual([...MOVED, "d default-jlpt-n4-words"]);
      expect(server.prepare("SELECT list_id FROM practice_sessions").pluck().all()).toEqual([
        "default-jlpt-n4-words",
      ]);
    },
  );

  it("is searched again before a card is taken that only this device can explain", async () => {
    addList(device, "default-jlpt-n4-words", "JLPT N4 Words", 1);
    addCard(device, "d", "default-jlpt-n4-words");
    await gotFixedIds(device);
    await tries(2);
    refuses = false;
    // Reviewed since on a device that has yet to update, where the list has an id of its own.
    server.pragma("foreign_keys = OFF");
    addCard(server, "d", "its own");
    server.pragma("foreign_keys = ON");
    review(server, "d", 9);
    expect(await tries(2)).toEqual([true, true]);
    for (const each of [server, device])
      expect(live(each, "id, list_id, reps", "srs_cards WHERE id = 'd'")).toEqual([
        "d default-jlpt-n4-words 9",
      ]);
  });

  describe("a device that has room again after it could not note that all is moved", () => {
    const N4 = "default-jlpt-n4-words";
    const noRoom = () => tries(2, { db: full((key) => key === CARDS_MOVED_KEY) });

    it("still has to search if the search it then begins fails", async () => {
      await gotFixedIds(device);
      refuses = false;
      await noRoom();
      const { batch } = cloud;
      cloud.batch = async (statements, mode) => {
        if (/SELECT id, list_id FROM srs_cards/.test(JSON.stringify(statements)))
          throw new Error("Network request failed");
        return batch(statements, mode);
      };
      expect(await tries(1)).toEqual([false]);
      const note = device.prepare("SELECT value FROM sync_meta WHERE key = ?").pluck();
      expect(note.get(CARDS_MOVED_KEY)).toBe("");
      cloud.batch = batch;
      server.exec("UPDATE srs_cards SET list_id = 'one' WHERE id = 'a'");
      expect(await tries(1)).toEqual([true]);
      expect(cardsThere()).toEqual(MOVED);
      expect(note.get(CARDS_MOVED_KEY)).toBe("1");
    });

    it("searches again before it takes a card that only it can explain", async () => {
      addList(device, N4, "JLPT N4 Words", 1);
      addCard(device, "d", N4);
      await gotFixedIds(device);
      refuses = false;
      await noRoom();
      server.pragma("foreign_keys = OFF");
      server.exec("UPDATE srs_cards SET list_id = 'its own' WHERE id = 'd'");
      server.pragma("foreign_keys = ON");
      review(server, "d", 9);
      device.prepare("DELETE FROM sync_meta WHERE key = ?").run(COMPARED_VERSION_KEY);
      expect(await tries(2)).toEqual([true, true]);
      for (const each of [server, device])
        expect(live(each, "list_id, reps", "srs_cards WHERE id = 'd'")).toEqual([`${N4} 9`]);
      expect(seen.searches).toBe(2);
    });

    it("searches again before it sends the card that explains a session", async () => {
      addList(device, "two", "JLPT N4 Words", 1);
      addCard(device, "d", "two");
      await gotFixedIds(device);
      refuses = false;
      await noRoom();
      addSession(server, "two");
      await getsFixedIds(device);
      expect(await tries(2)).toEqual([true, true]);
      vi.setSystemTime(Date.now() + 10 * MINUTE);
      await tries(2);
      expect(server.prepare("SELECT list_id FROM practice_sessions").pluck().all()).toEqual([N4]);
    });
  });

  it("is not sent a move again that got through before a search that did not", async () => {
    await gotFixedIds(device);
    await tries(2);
    refuses = false;
    let moves = 0;
    const { batch, migrate } = cloud;
    cloud.migrate = async (statements) => {
      if (/UPDATE srs_cards SET list_id/.test(JSON.stringify(statements))) moves++;
      return migrate(statements);
    };
    cloud.batch = async () => {
      throw new Error("Network request failed");
    };
    expect(await tries(5)).toEqual(none(5));
    cloud.batch = batch;
    expect(await tries(1)).toEqual([true]);
    expect(moves).toBe(1);
    expect(cardsThere()).toEqual(MOVED);
  });

  it("gets a card moved that another device sent under an old id since the search", async () => {
    await gotFixedIds(device);
    await tries(2);
    refuses = false;
    addList(server, "other", "JLPT N4 Words", 1);
    addCard(server, "d", "other");
    expect(await tries(2)).toEqual([true, true]);
    expect(cardsThere()).toEqual([...MOVED, "d default-jlpt-n4-words"]);
  });
});

describe("on a damaged database", () => {
  const ID_INDEX = "sqlite_autoindex_srs_cards_1";
  const rootOf = (file: Database.Database, name: string) =>
    file.prepare("SELECT rootpage FROM sqlite_master WHERE name = ?").pluck().get(name) as number;

  /** Has the table's index by id lose these. */
  function loseIds(file: Database.Database, table: string, ids: string[]) {
    const lost = ids.map((id) => `'${id}'`).join(", ");
    file.exec(`CREATE INDEX part ON ${table}(id) WHERE id NOT IN (${lost})`);
    const byId = `sqlite_autoindex_${table}_1`;
    const [index, part] = [rootOf(file, byId), rootOf(file, "part")];
    file.unsafeMode().exec(`PRAGMA writable_schema = ON;
      UPDATE sqlite_master SET rootpage = ${part} WHERE name = '${byId}';
      UPDATE sqlite_master SET rootpage = ${index} WHERE name = 'part';
      PRAGMA writable_schema = RESET; DROP INDEX part`);
  }

  it("moves the cards though the index by id cannot be read", async () => {
    const [file] = await twoDevices();
    await gotFixedIds(file);
    const bytes = file.serialize();
    const [pageSize, page] = [bytes.readUInt16BE(16), rootOf(file, ID_INDEX)];
    bytes.fill(0, (page - 1) * pageSize, page * pageSize);
    await moveCardsInCloud(open(new SQLite(bytes)), connect(server));
    expect(live(server, "id, list_id", "srs_cards WHERE id != 'of mine'")).toEqual([
      ...[`a ${WORDS}`, `b ${WORDS}`, `c ${WORDS}`],
    ]);
  });

  it("knows a list from a card that the index by id has lost", async () => {
    const [file] = await twoDevices();
    await gotFixedIds(file);
    // Only the cards say what the old id stood for.
    server.pragma("foreign_keys = OFF");
    server.exec("DELETE FROM lists WHERE id = 'one'");
    loseIds(file, "srs_cards", ["a", "b", "c"]);
    await moveCardsInCloud(open(file), connect(server));
    expect(live(server, "id, list_id", "srs_cards WHERE id != 'of mine'")).toEqual([
      ...[`a ${WORDS}`, `b ${WORDS}`, `c ${WORDS}`],
    ]);
  });

  it("does not take the user's own list for a built-in one if the index has lost it", async () => {
    const [file] = await twoDevices();
    await gotFixedIds(file);
    // Marked by its name by an old release, and since put right on this device only.
    server.exec("UPDATE lists SET is_default = 1 WHERE id = 'mine'");
    loseIds(file, "lists", ["mine"]);
    await moveCardsInCloud(open(file), connect(server));
    expect(live(server, "id, list_id", "srs_cards WHERE id = 'of mine'")).toEqual(["of mine mine"]);
  });
});
