/**
 * What becomes of user.db on web when a write is cut off or finds no room: the shipping
 * provider and restore, on the patched SQLite worker, over a recorded OPFS.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { Origin, type BrowserWindow } from "@/test/browser-windows";
import { Opfs, startWorker } from "@/test/sqlite-worker";
import { describeFailedImport, importBackup } from "@/lib/data-backup";
import type { WrappedUserDb } from "./user-db";

const T = "2026-01-01T00:00:00.000Z";
const CARDS = 300;
const MANY = `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${CARDS})`;

const origins: Origin[] = [];
afterEach(() => {
  while (origins.length) origins.pop()!.dispose();
});

/** A window with the app in it, and its database. */
async function openApp(opfs: Opfs) {
  const origin = new Origin(opfs);
  origins.push(origin);
  const page = await origin.open("A");
  await vi.waitFor(() => expect(page.userDb).not.toBeNull(), 10_000);
  return { page, db: page.userDb! };
}

async function fill(db: WrappedUserDb) {
  await db.runAsync(
    "INSERT INTO lists (id, name, created_at, updated_at) VALUES ('l', 'l', ?, ?)",
    [T, T],
  );
  await db.runAsync(
    `INSERT INTO srs_cards (id, entry_id, list_id, due, stability, difficulty, elapsed_days,
       scheduled_days, reps, lapses, state, front_mode, created_at, updated_at)
     ${MANY} SELECT 'card-' || i, i, 'l', ?, 0, 0, 0, 0, 1, 0, 0, hex(zeroblob(100)), ?, ? FROM n`,
    [T, T, T],
  );
}

/** Every row of every table, so that nothing at all may differ. */
async function contents(db: Pick<WrappedUserDb, "getAllAsync">) {
  const tables = await db.getAllAsync<{ name: string }>(
    "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name",
  );
  const all: Record<string, unknown[]> = {};
  for (const { name } of tables) all[name] = await db.getAllAsync(`SELECT * FROM ${name}`);
  return all;
}

/** Opened again, as by a reload: which `reps` the cards have now. Two are half a write. */
async function reopened(opfs: Opfs) {
  const worker = await startWorker(opfs.copy());
  try {
    await worker.open();
    const check = await worker.getAllAsync<{ integrity_check: string }>("PRAGMA integrity_check");
    if (check[0].integrity_check !== "ok") return check[0].integrity_check;
    const reps = await worker.getAllAsync<{ reps: number }>("SELECT DISTINCT reps FROM srs_cards");
    return reps.map((row) => row.reps).join();
  } catch (err) {
    return String(err);
  } finally {
    await worker.closeVfs();
  }
}

it("starts for the first time without an error, and leaves nothing undone", async () => {
  const opfs = new Opfs();
  const { page, db } = await openApp(opfs);
  expect(page.errors).toEqual([]);
  const flags = await db.getAllAsync<{ key: string }>("SELECT key FROM app_flags ORDER BY key");
  expect(flags.map(({ key }) => key)).toEqual([
    "default_ids_migrated",
    "mnemonic_markup_migrated_v1",
  ]);
  const first = await contents(db);
  origins.pop()!.dispose();

  const again = await openApp(new Opfs(opfs.files));
  expect(again.page.errors).toEqual([]);
  expect(await contents(again.db)).toEqual(first);
});

describe("a page that dies while it writes", () => {
  /** What is left of a large write cut off at some 60 points, by a crash or a power cut. */
  async function cutOff(prepare: (db: WrappedUserDb) => Promise<unknown>) {
    const opfs = new Opfs();
    const { db } = await openApp(opfs);
    await fill(db);
    await prepare(db);
    // Less than the write needs, so that it is in the file long before the commit.
    await db.runAsync("PRAGMA cache_size = 10");
    const before = opfs.copy();
    const changes = (opfs.changes = []) as NonNullable<Opfs["changes"]>;
    await db.runAsync("BEGIN");
    await db.runAsync("UPDATE srs_cards SET reps = 2");
    await db.runAsync("COMMIT");

    const left: string[] = [];
    for (let cut = 0; cut <= changes.length; cut += Math.max(1, Math.floor(changes.length / 60))) {
      const crash = before.copy();
      const powerCut = before.copy();
      changes.slice(0, cut).forEach((change, i) => {
        crash.apply(change);
        // Without power, a part of what was not flushed yet is lost.
        const flushed = changes
          .slice(i, cut)
          .some((later) => later.type === "flush" && later.file === change.file);
        if (flushed || i % 2) powerCut.apply(change);
      });
      left.push(await reopened(crash), await reopened(powerCut));
    }
    return left;
  }

  it("has all of the write or none of it afterwards", async () => {
    const left = await cutOff(async () => {});
    expect(new Set(left)).toEqual(new Set(["1", "2"]));
  }, 60_000);

  it("would have a damaged database with the journal in memory", async () => {
    const left = await cutOff((db) => db.runAsync("PRAGMA journal_mode = MEMORY"));
    expect(left.filter((each) => each !== "1" && each !== "2").length).toBeGreaterThan(20);
  }, 60_000);
});

describe("with no storage left", () => {
  const FULL = "There is no storage left for Jiten";
  const backup = JSON.stringify({
    version: 1,
    tables: {
      user_kanji_notes: Array.from({ length: 200 }, (_, i) => ({
        literal: `k${i}`,
        mnemonic: "x".repeat(400),
        updated_at: T,
      })),
      books: [{ id: "b", title: "b", raw_content: "文".repeat(60_000), created_at: T }],
    },
  });
  const restore = (db: WrappedUserDb) => importBackup(db, backup);
  const isInUse = (page: BrowserWindow) => page.text === "App" && page.reloads === 0;

  it("restores all of a backup or nothing, and says why", async () => {
    const opfs = new Opfs();
    const { page, db } = await openApp(opfs);
    await fill(db);
    await db.runAsync("PRAGMA cache_size = 10");
    const before = await contents(db);
    const used = opfs.used();
    let failures = 0;
    for (let room = 0; ; room += 60_000) {
      opfs.quota = used + room;
      const err = await restore(db).then(
        () => null,
        (reason) => reason,
      );
      if (!err) break;
      failures += 1;
      expect(describeFailedImport(err)).toContain(FULL);
      expect(await contents(db)).toEqual(before);
      expect(await reopened(opfs)).toBe("1");
    }
    expect(failures).toBeGreaterThan(5);
    expect(await db.getAllAsync("SELECT literal FROM user_kanji_notes")).toHaveLength(200);
    // The restore is told by the screen that asked for it.
    expect(page.alerts).toEqual([]);
    expect(isInUse(page)).toBe(true);
  }, 60_000);

  it("refuses a save, tells the user once, and goes on when there is room", async () => {
    const opfs = new Opfs();
    const { page, db } = await openApp(opfs);
    await fill(db);
    opfs.quota = opfs.used();
    const study = () => db.runAsync("UPDATE srs_cards SET reps = 2");
    await expect(study()).rejects.toThrow("full");
    await expect(study()).rejects.toThrow("full");
    expect(page.alerts).toHaveLength(1);
    expect(await reopened(opfs)).toBe("1");
    expect(isInUse(page)).toBe(true);

    // Refused as it is committed, SQLite has undone it, and a clean-up has nothing to do.
    opfs.quota = opfs.used() + 80_000;
    await db.runAsync("BEGIN");
    await db.runAsync(
      "INSERT INTO books (id, title, raw_content, created_at, updated_at) VALUES ('b', 'b', ?, ?, ?)",
      ["x".repeat(200_000), T, T],
    );
    await expect(db.runAsync("COMMIT")).rejects.toThrow("full");
    await db.runAsync("ROLLBACK");
    expect(await reopened(opfs)).toBe("1");
    expect(isInUse(page)).toBe(true);

    // A screen that does not wait for its save, as when a card is rated.
    const err = Object.assign(new Error("Error code 13: database or disk is full"), {
      stack: "at workerMessageHandler",
    });
    page.reportUnhandled(err);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(page.alerts).toHaveLength(1);
    expect(isInUse(page)).toBe(true);

    opfs.quota = Infinity;
    await study();
    expect(await reopened(opfs)).toBe("2");
  }, 60_000);

  it("still opens", async () => {
    const opfs = new Opfs();
    const first = await openApp(opfs);
    await fill(first.db);
    const full = opfs.copy();
    full.quota = full.used();
    const { page, db } = await openApp(full);
    expect(await db.getAllAsync("SELECT id FROM srs_cards")).toHaveLength(CARDS);
    expect(isInUse(page)).toBe(true);
  }, 60_000);
});

it("takes two of the six files of the pool", async () => {
  const opfs = new Opfs();
  const { db } = await openApp(opfs);
  await fill(db);
  let most: string[] = [];
  opfs.onChange = () => {
    if (opfs.names().length > most.length) most = opfs.names();
  };
  await db.runAsync("PRAGMA cache_size = 10");
  await db.alone((own) =>
    importBackup(
      own,
      JSON.stringify({ version: 1, tables: { lists: [{ id: "m", name: "m", created_at: T }] } }),
    ),
  );
  await db.runAsync("UPDATE srs_cards SET reps = 2");
  await db.runAsync("DELETE FROM lists");
  expect(most.sort()).toEqual(["/user.db", "/user.db-journal"]);
  expect(opfs.files.size).toBe(6);
}, 60_000);
