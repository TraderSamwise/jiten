/** How much of the cloud a compare reads, for somebody who has studied for two years. */
import { beforeAll, afterAll, describe, expect, it, vi } from "vitest";
import Database from "better-sqlite3";
import { NOTES_KEPT } from "@/db/changed-rows";
import { sync } from "@/db/sync-engine";
import type { WrappedUserDb } from "@/db/user-db";
import { countRowsRead } from "./rows-read";
import { connect, createSyncServer } from "./sync-server";
import { createMigratedDb, createTestDb } from "./test-db";

vi.mock("@/db/data-owner", () => ({ requireOwner: async () => {} }));

const [WORDS, CARDS, SESSIONS, PAIRS, NOTES] = [13_800, 13_500, 6_800, 830, 230];
const DAY = 86_400_000;
const NOW = Date.parse("2027-01-04T10:00:00Z");

/** Sizes and days as those of the library that was measured on the server. */
function fill(raw: Database.Database) {
  const at = (day: number, n: number) => new Date(NOW - day * DAY - n * 1000).toISOString();
  const rows = (sql: string, count: number, args: (n: number) => unknown[]) => {
    const insert = raw.prepare(sql);
    for (let n = 0; n < count; n++) insert.run(...args(n));
  };
  raw.transaction(() => {
    rows(
      "INSERT INTO lists (id, name, flashcard_mode, created_at, updated_at) VALUES (?, ?, 'srs', ?, ?)",
      27,
      (n) => [`list${n}`, `List ${n}`, at(700, n), at(700 - n * 25, n)],
    );
    rows(
      `INSERT INTO list_entries (id, list_id, entry_id, added_at, position, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      WORDS,
      (n) => [
        ...[`word${n}`, `list${n % 27}`, n, at(700, n), n],
        at(700 - (n % 27) * 25, n % 9000),
      ],
    );
    rows(
      `INSERT INTO srs_cards (id, entry_id, list_id, due, stability, difficulty, elapsed_days,
         scheduled_days, reps, lapses, state, created_at, updated_at)
       VALUES (?, ?, ?, ?, 1, 1, 0, 1, 5, 0, 2, ?, ?)`,
      CARDS,
      (n) => [
        ...[`card${n}`, n, `list${n % 27}`, at(0, n), at(700, n)],
        at(1 + (n % 330), n % 9000),
      ],
    );
    rows(
      `INSERT INTO practice_sessions (id, session_id, practice_mode, started_at, duration_ms,
         total_items, correct_count) VALUES (?, ?, 'flashcard', ?, 60000, 20, 18)`,
      SESSIONS,
      (n) => [`session${n}`, `session${n}`, at(1 + (n % 660), n)],
    );
    rows(
      `INSERT INTO confusion_pairs (id, entry_id_a, entry_id_b, confusion_type, last_confused_at,
         created_at, updated_at) VALUES (?, ?, ?, 'reading', ?, ?, ?)`,
      PAIRS,
      (n) => [`pair${n}`, n, n + 1, ...Array(3).fill(at(1 + (n % 400), n))],
    );
    rows(
      "INSERT INTO user_kanji_notes (literal, mnemonic, updated_at) VALUES (?, 'a note', ?)",
      NOTES,
      (n) => [String.fromCodePoint(0x4e00 + n), at(n, n)],
    );
  })();
}

describe("the rows that a compare reads in the cloud", () => {
  let server: Database.Database;
  let phone: WrappedUserDb;
  let tablet: WrappedUserDb;
  const turso = () => connect(server);
  const pass = (ms: number) => vi.setSystemTime(Date.now() + ms);
  const syncOn = async (db: WrappedUserDb, client = turso()) => {
    pass(1000);
    expect(await sync(db, client, { userId: "me" })).toMatchObject({ ok: true });
  };
  async function readBy(db: WrappedUserDb): Promise<number> {
    const { counted, count } = countRowsRead(server, turso());
    await syncOn(db, counted);
    return count.rows;
  }
  /** A day of study: 150 cards and 15 sessions. */
  async function study(db: WrappedUserDb, from: number) {
    pass(1000);
    const at = new Date().toISOString();
    await db.runAsync(
      "UPDATE srs_cards SET reps = reps + 1, updated_at = ? WHERE entry_id >= ? AND entry_id < ?",
      [at, from, from + 150],
    );
    for (let n = 0; n < 15; n++)
      await db.runAsync(
        `INSERT INTO practice_sessions (id, session_id, practice_mode, started_at, duration_ms,
           total_items, correct_count) VALUES (?, ?, 'flashcard', ?, 0, 10, 9)`,
        [`new${from}-${n}`, `new${from}-${n}`, at],
      );
  }
  async function changeNote(db: WrappedUserDb) {
    pass(1000);
    await db.runAsync("UPDATE user_kanji_notes SET updated_at = ? WHERE literal = '一'", [
      new Date().toISOString(),
    ]);
    await syncOn(db);
  }
  const reps = (db: WrappedUserDb) => db.getFirstAsync("SELECT SUM(reps) AS cards FROM srs_cards");

  beforeAll(async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: NOW });
    vi.spyOn(console, "log").mockImplementation(() => {});
    server = createSyncServer();
    const raw = createMigratedDb();
    fill(raw);
    phone = createTestDb(raw);
    await syncOn(phone);
    await syncOn(phone);
    tablet = createTestDb(new Database(raw.serialize()));
    await tablet.runAsync("DELETE FROM sync_meta WHERE key = 'mark_in_cloud'");
    await syncOn(tablet);
  }, 60_000);
  afterAll(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("are about those of the other device's day", async () => {
    await study(tablet, 0);
    await syncOn(tablet);
    expect(await readBy(phone)).toBeLessThan(400);
    expect(await reps(phone)).toEqual(await reps(tablet));
  });

  it("are each row once if it has to look at everything, but for the sessions", async () => {
    await changeNote(tablet);
    await phone.runAsync("DELETE FROM sync_meta WHERE key = 'compared_whole_at'");
    const all = WORDS + CARDS + 2 * (SESSIONS + PAIRS + NOTES);
    const read = await readBy(phone);
    expect(read).toBeGreaterThan(all);
    expect(read).toBeLessThan(all + 1000);
  });

  it("are all of them for a device that was away longer than the notes reach", async () => {
    for (let n = 0; n <= NOTES_KEPT; n++) await changeNote(tablet);
    const notes = server.prepare("SELECT COUNT(*) FROM sync_meta WHERE key LIKE 'changed_rows:%'");
    expect(notes.pluck().get()).toBe(NOTES_KEPT);
    expect(await readBy(phone)).toBeGreaterThan(WORDS + CARDS);
  }, 60_000);
});
