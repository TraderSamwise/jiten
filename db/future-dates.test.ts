/** Edits of a row that another device, or this one, dated with a clock that was ahead. */
import type Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createNativeTestDb } from "@/test/native-user-db";
import { oldSync } from "@/test/old-app";
import { connect, createSyncServer } from "@/test/sync-server";
import { createMigratedDb, createTestDb } from "@/test/test-db";
import { setDataOwner } from "./data-owner";
import { MUTABLE_TABLES, softDelete } from "./sync-helpers";
import { MOVED_VERSION, NEXT_VERSION } from "./sync-local";

vi.mock("@/lib/sentry", () => ({ captureException: () => {} }));
vi.mock("@/components/GlobalErrorHandler", () => ({ notifyDbError: () => {} }));

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const NOW = "2026-03-10T10:00:00.250Z";
const FUTURE = "2026-03-13T10:00:00.000Z";

const triggers = (file: Database.Database) =>
  file
    .prepare("SELECT tbl_name FROM sqlite_master WHERE type = 'trigger' ORDER BY 1")
    .pluck()
    .all();

beforeEach(() => {
  vi.useFakeTimers({ now: new Date(NOW), toFake: ["Date"] });
  for (const level of ["log", "warn", "error"] as const)
    vi.spyOn(console, level).mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("the date of an edit", () => {
  /** What becomes of a list's date when an edit gives it another. */
  const dated = (before: string, edit: string) => {
    const file = createMigratedDb();
    file
      .prepare("INSERT INTO lists (id, name, created_at, updated_at) VALUES ('l', 'old', ?, ?)")
      .run(before, before);
    const { changes } = file.prepare("UPDATE lists SET name = 'new', updated_at = ?").run(edit);
    expect(changes).toBe(1);
    expect(file.prepare("SELECT name FROM lists").pluck().get()).toBe("new");
    return file.prepare("SELECT updated_at FROM lists").pluck().get();
  };

  it("is looked at in every table that is synced by it", () => {
    expect(triggers(createMigratedDb())).toEqual(MUTABLE_TABLES.map(({ name }) => name).sort());
  });

  it("comes after one in the future", () => {
    expect(dated(FUTURE, NOW)).toBe("2026-03-13T10:00:00.300Z");
    expect(dated(FUTURE, "2026-03-10T10:00:00.000Z")).toBe("2026-03-13T10:00:00.050Z");
  });

  it("stays if the row has none in the future, or an earlier one", () => {
    expect(dated("2026-03-10T09:00:00.000Z", NOW)).toBe(NOW);
    // What the app dates back on purpose.
    expect(dated("2026-03-10T09:00:00.000Z", "2026-01-01")).toBe("2026-01-01");
    expect(dated(FUTURE, "2026-03-14T10:00:00.000Z")).toBe("2026-03-14T10:00:00.000Z");
  });

  it("stays if the row's own is none, or the last there can be", () => {
    for (const none of ["never", "9999-12-31T23:59:59.999Z"]) expect(dated(none, NOW)).toBe(NOW);
  });

  it("is not looked at if a write leaves it as it was", () => {
    const file = createMigratedDb();
    file.exec(`INSERT INTO books (id, title, created_at, updated_at) VALUES ('b', 'B', '', '${FUTURE}');
      UPDATE books SET raw_content = 'text'; UPDATE books SET updated_at = updated_at`);
    expect(file.prepare("SELECT raw_content, updated_at FROM books").raw().get()).toEqual([
      "text",
      FUTURE,
    ]);
  });

  it.each([
    ["web", createTestDb],
    ["native", createNativeTestDb],
  ])("does not count as a row changed, on %s", async (_, open) => {
    const db = open();
    for (const literal of ["水", "火"])
      await db.runAsync(
        "INSERT INTO user_kanji_notes (literal, mnemonic, updated_at) VALUES (?, 'old', ?)",
        [literal, FUTURE],
      );
    const save = `INSERT INTO user_kanji_notes (literal, mnemonic, updated_at) VALUES ('水', 'new', ?)
      ON CONFLICT(literal) DO UPDATE SET mnemonic = excluded.mnemonic, updated_at = excluded.updated_at
      WHERE mnemonic IS NOT excluded.mnemonic`;
    expect((await db.runAsync(save, [NOW])).changes).toBe(1);
    expect((await db.runAsync(save, [NOW])).changes).toBe(0);
    expect((await db.runAsync("UPDATE user_kanji_notes SET updated_at = ?", [NOW])).changes).toBe(
      2,
    );
  });
});

describe("two devices, of which one had its clock ahead", () => {
  let server: Database.Database;
  let time: number;

  class Device {
    /** By how much its clock is ahead. */
    ahead = 0;
    readonly db;
    private constructor(
      private engine: typeof import("./sync-engine"),
      private file: Database.Database,
      private isOld: boolean,
      open: typeof createTestDb,
    ) {
      this.db = open(file);
    }

    static async add(isOld = false, open = createTestDb) {
      vi.resetModules(); // the engine caches the server's columns per device
      const file = createMigratedDb();
      if (isOld)
        for (const table of triggers(file)) file.exec(`DROP TRIGGER ${table}_after_future_date`);
      const device = new Device(await import("./sync-engine"), file, isOld, open);
      await setDataOwner(device.db, "me");
      return device;
    }

    private at(wait: number) {
      time += wait;
      vi.setSystemTime(time + this.ahead);
      return new Date().toISOString();
    }

    async sync() {
      this.at(2000);
      const cloud = connect(server);
      if (this.isOld) return oldSync(this.db, cloud);
      const result = await this.engine.sync(this.db, cloud, { userId: "me" });
      expect(result).toMatchObject({ ok: true });
      return result;
    }

    write = (story: string) =>
      this.db.runAsync(
        `INSERT INTO user_kanji_notes (literal, mnemonic, updated_at) VALUES ('水', ?, ?)
         ON CONFLICT(literal) DO UPDATE SET mnemonic = excluded.mnemonic,
           updated_at = excluded.updated_at, deleted_at = NULL`,
        [story, this.at(3141)],
      );
    /** At a time that ends in that many milliseconds. */
    review(reps: number, ms: number) {
      const wait = 1000 + ((ms - (time % 1000) + 1000) % 1000);
      return this.db.runAsync("UPDATE srs_cards SET reps = ?, updated_at = ?", [
        reps,
        this.at(wait),
      ]);
    }
    reps = () => this.file.prepare("SELECT reps FROM srs_cards").pluck().get();
    delete() {
      this.at(3141);
      return softDelete(this.db, "user_kanji_notes", "literal = '水'", []);
    }
    story = () =>
      this.file
        .prepare("SELECT IIF(deleted_at IS NULL, mnemonic, 'deleted') FROM user_kanji_notes")
        .pluck()
        .get();
  }

  const inCloud = () =>
    server
      .prepare("SELECT IIF(deleted_at IS NULL, mnemonic, 'deleted') FROM user_kanji_notes")
      .pluck()
      .get();

  beforeEach(() => {
    server = createSyncServer();
    time = Date.parse(NOW);
  });

  const settle = async (...devices: Device[]) => {
    for (let i = 0; i < 3; i++) for (const device of devices) await device.sync();
  };

  it.each([5 * MINUTE, 3 * DAY])("keep the last edit, whoever makes it (%i ms)", async (ahead) => {
    const [a, b] = [await Device.add(), await Device.add()];
    a.ahead = ahead;
    await a.write("from a");
    await settle(a, b);
    const last = async (device: Device, story: string) => {
      await device.write(story);
      await settle(device, a, b);
      expect([a.story(), b.story(), inCloud()]).toEqual([story, story, story]);
    };
    await last(b, "from b");
    await last(b, "b again");
    await last(a, "a again");
    a.ahead = 0;
    await last(a, "a, put right");
    await last(b, "b at last");
    await b.delete();
    await settle(b, a);
    expect([a.story(), b.story(), inCloud()]).toEqual(["deleted", "deleted", "deleted"]);
    // Nothing goes back and forth, and the server has no trigger of its own.
    for (const device of [a, b, a, b])
      expect(await device.sync()).toMatchObject({ pulled: 0, pushed: 0 });
    expect(triggers(server)).toEqual([]);
  });

  it("end with the same one if both edit it before they sync", async () => {
    const [a, b] = [await Device.add(), await Device.add()];
    a.ahead = 3 * DAY;
    await a.write("from a");
    await settle(a, b);
    a.ahead = 0;
    await a.write("a offline");
    await b.write("b offline");
    await settle(a, b);
    expect(a.story()).toBe(b.story());
    expect(inCloud()).toBe(b.story());
  });

  it("keep an edit that an older build answers with its version from the future", async () => {
    const [a, b] = [await Device.add(true), await Device.add()];
    a.ahead = 3 * DAY;
    await a.write("from a");
    await settle(a, b);
    await b.write("from b");
    await settle(b, a);
    expect([b.story(), inCloud()]).toEqual(["from b", "from b"]);
    await a.write("a again");
    await settle(a, b);
    expect([b.story(), inCloud()]).toEqual(["a again", "a again"]);
  });

  // Of a card dated 5 ms after the one here, a sync takes only the list, as `MOVED_VERSION` says.
  describe.each([
    ["web", createTestDb],
    ["native", createNativeTestDb as typeof createTestDb],
  ])("take a review over from each other, whenever it is made (%s)", (_, open) => {
    let a: Device;
    let b: Device;
    beforeEach(async () => {
      [a, b] = [await Device.add(false, open), await Device.add(false, open)];
      await a.db.runAsync(
        "INSERT INTO lists (id, name, created_at, updated_at) VALUES ('l', 'Own', ?, ?)",
        [NOW, NOW],
      );
      await a.db.runAsync(
        `INSERT INTO srs_cards (id, entry_id, list_id, due, stability, difficulty, elapsed_days, scheduled_days,
           reps, lapses, state, created_at, updated_at)
         VALUES ('c', 1, 'l', ?, 1, 1, 0, 0, 1, 0, 2, ?, ?)`,
        [FUTURE, FUTURE, FUTURE],
      );
    });

    it.each([0, 4, 9, 999])("at %i ms past the second", async (ms) => {
      await settle(a, b);
      await b.review(9, ms);
      await settle(b, a);
      expect([a.reps(), b.reps()]).toEqual([9, 9]);
      await a.review(10, ms);
      await settle(a, b);
      expect([a.reps(), b.reps()]).toEqual([10, 10]);
    });

    it.each([
      ["moved to another list", MOVED_VERSION],
      ["changed for another reason", NEXT_VERSION],
    ])("when the other's card was %s by the app", async (_what, version) => {
      for (const ms of [0, 1, 2, 3, 4]) {
        await settle(a, b);
        await a.db.runAsync(`UPDATE srs_cards SET updated_at = ${version}`);
        await b.review(20 + ms, ms);
        await settle(b, a);
        expect([ms, a.reps(), b.reps()]).toEqual([ms, 20 + ms, 20 + ms]);
      }
    });
  });
});
