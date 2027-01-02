/**
 * Requests that are never answered, through the app's own client and engine.
 *
 * What a request that was given up does when it arrives after all is in
 * `sync-devices.test.ts`, and what waits for a sync in `test/account-switch.test.tsx`.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type Database from "better-sqlite3";
import { answerOverHttp, createSyncServer } from "@/test/sync-server";
import { createTestDb } from "@/test/test-db";
import { setDataOwner } from "./data-owner";
import { moveCardsInCloud } from "./moved-cards";
import { sync } from "./sync-engine";
import { DATA_CATEGORIES, deleteSelectedData } from "./sync-helpers";
import { CARDS_MOVED_KEY } from "./sync-local";
import { createTursoClient } from "./turso-client";

vi.mock("@/components/GlobalErrorHandler", () => ({ notifyDbError: () => {} }));
vi.mock("@/lib/sentry", () => ({ captureException: () => {} }));
vi.mock("@/lib/env", () => ({ env: {} }));

let server: Database.Database;
let devices: ReturnType<typeof createTestDb>[];
/** Whether the server takes a request and never says a word. */
let isIgnored: (body: string) => boolean;
/** Bytes a millisecond, both ways. */
let speed: number;
let longest: number;

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const reach = async (request: Request, init?: RequestInit): Promise<Response> => {
  const from = Date.now();
  const body = await request.text();
  if (isIgnored(body))
    return new Promise((_, reject) =>
      init?.signal?.addEventListener("abort", () => reject(new DOMException("", "AbortError"))),
    );
  const answer = answerOverHttp(server, body);
  const { byteLength } = await answer.clone().arrayBuffer();
  await wait((new TextEncoder().encode(body).length + byteLength) / speed);
  longest = Math.max(longest, Date.now() - from);
  return answer;
};

async function addDevice() {
  const db = createTestDb();
  await setDataOwner(db, "me");
  devices.push(db);
  const access = { jwt: "token", url: "libsql://me-org.example" };
  const turso = createTursoClient(access, async () => access);
  return { db, turso, sync: () => over(sync(db, turso, { userId: "me" })) };
}

/** Let all the time pass that `work` takes. Fails if nothing is left that could end it. */
async function over<T>(work: Promise<T>): Promise<T> {
  let done = false;
  work.then(
    () => (done = true),
    () => (done = true),
  );
  for (let idle = 0; !done; idle++) {
    await new Promise((resolve) => setImmediate(resolve));
    if (vi.getTimerCount() > 0) {
      vi.advanceTimersToNextTimer();
      idle = 0;
    } else if (idle > 1000) throw new Error("It waits for ever.");
  }
  return work;
}

const NOTE = "INSERT INTO user_kanji_notes (literal, mnemonic, updated_at) VALUES (?, ?, ?)";
const NOTES = "SELECT literal, mnemonic FROM user_kanji_notes ORDER BY literal";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"], now: Date.UTC(2027, 0, 1) });
  for (const level of ["log", "warn", "error"] as const)
    vi.spyOn(console, level).mockImplementation(() => {});
  server = createSyncServer();
  devices = [];
  vi.stubGlobal("fetch", vi.fn(reach));
  isIgnored = () => false;
  speed = Infinity;
  longest = 0;
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const db of devices) db.close();
  server.close();
});

it.each([
  ["at the first read", /push_version'\) AS version/],
  ["while downloading", /SELECT literal, .* FROM user_kanji_notes WHERE/],
  ["while sending", /INSERT OR IGNORE INTO user_kanji_notes/],
])(
  "gives up a request that is not answered %s, and goes on with the next sync",
  async (_, sent) => {
    const [a, b] = [await addDevice(), await addDevice()];
    await a.db.runAsync(NOTE, ["水", "from a", new Date().toISOString()]);
    expect((await a.sync()).error).toBeUndefined();
    await b.db.runAsync(NOTE, ["火", "from b", new Date().toISOString()]);
    isIgnored = (body) => sent.test(body);
    const from = Date.now();
    expect(await b.sync()).toMatchObject({ ok: false, error: "Network request timed out" });
    expect(Date.now() - from).toBeLessThan(150_000);
    isIgnored = () => false;
    for (const device of [b, a]) expect((await device.sync()).error).toBeUndefined();
    for (const db of [a.db, b.db])
      expect(await db.getAllAsync(NOTES)).toEqual([
        { literal: "水", mnemonic: "from a" },
        { literal: "火", mnemonic: "from b" },
      ]);
  },
);

it("gives up an answer that stops half way", async () => {
  const { turso } = await addDevice();
  const body = new ReadableStream({ start: (sent) => sent.enqueue(new TextEncoder().encode("{")) });
  vi.mocked(fetch).mockResolvedValueOnce(new Response(body));
  await expect(over(turso.execute("SELECT 1"))).rejects.toThrow("Network request timed out");
  expect((await over(turso.execute("SELECT 1 AS n"))).rows[0].n).toBe(1);
});

it("waits only once for a cloud that does not answer when data is deleted", async () => {
  const { db, turso } = await addDevice();
  isIgnored = () => true;
  const from = Date.now();
  await over(deleteSelectedData(db, turso, new Set(Object.keys(DATA_CATEGORIES))));
  expect(Date.now() - from).toBeLessThan(150_000);
});

it("does not cut off a slow connection that takes many minutes for a large library", async () => {
  await (await addDevice()).sync();
  server.exec(`INSERT INTO lists (id, name, created_at, updated_at) VALUES ('l', 'l', '2026', '2026');
    INSERT INTO srs_cards (id, entry_id, list_id, due, stability, difficulty, elapsed_days,
      scheduled_days, reps, lapses, state, created_at, updated_at)
    WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 50000)
    SELECT printf('%036d', i), i, 'l', '2026', 1, 1, 0, 0, i, 0, 2, '2026', '2026-01-01T00:00:00.000Z' FROM n`);
  speed = 20;
  const from = Date.now();
  const device = await addDevice();
  expect((await device.sync()).error).toBeUndefined();
  expect(Date.now() - from).toBeGreaterThan(10 * 60_000);
  expect(longest).toBeGreaterThan(100_000);
  expect(await device.db.getFirstAsync("SELECT COUNT(*) AS n FROM srs_cards")).toEqual({
    n: 50000,
  });
}, 60_000);

it("moves any number of cards to the fixed ids of their lists on that connection", async () => {
  const device = await addDevice();
  await device.sync();
  await device.db.runAsync("DELETE FROM sync_meta WHERE key = ?", [CARDS_MOVED_KEY]);
  const lists = { "default-n5": "an old id", "default-n4": "another" };
  const add = (list: string) => `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n
      WHERE i < 15000)
    INSERT INTO srs_cards (id, entry_id, list_id, due, stability, difficulty, elapsed_days,
      scheduled_days, reps, lapses, state, created_at, updated_at)
    SELECT '${list.slice(-2)}' || printf('%034d', i), i, '${list}', '2026', 1, 1, 0, 0, 1, 0, 2,
      '2026', '2026-01-01T00:00:00.000Z' FROM n`;
  server.pragma("foreign_keys = OFF");
  for (const [list, oldId] of Object.entries(lists)) {
    await device.db.runAsync(
      `INSERT INTO lists (id, name, is_default, created_at, updated_at)
       VALUES (?, 'List', 1, '2026', '2026')`,
      [list],
    );
    await device.db.runAsync(add(list));
    server.exec(add(list));
    server.prepare("UPDATE srs_cards SET list_id = ? WHERE list_id = ?").run(oldId, list);
  }
  speed = 20;
  await over(moveCardsInCloud(device.db, device.turso));
  expect(
    server
      .prepare("SELECT substr(id, 1, 2) || ' ' || list_id, COUNT(*) FROM srs_cards GROUP BY 1")
      .raw()
      .all(),
  ).toEqual([
    ["n4 default-n4", 15000],
    ["n5 default-n5", 15000],
  ]);
}, 60_000);

it("sends and takes a book of 9 MB on that connection, and the texts beside it", async () => {
  const [a, b] = [await addDevice(), await addDevice()];
  const add = `INSERT INTO books (id, title, raw_content, created_at, updated_at)
    VALUES (?, 'B', ?, '2026', '2026-01-01T00:00:00.000Z')`;
  // With a character of four bytes, which is two of JavaScript's, around each end of a piece.
  const long = `${"長".repeat(499_999)}𠮟`.repeat(6) + "終";
  const texts = { a: "short", long, nul: `before\0${"after".repeat(200_000)}`, z: "last" };
  for (const [id, text] of Object.entries(texts)) await a.db.runAsync(add, [id, text]);
  await b.db.runAsync(add, ["mine", "from b"]);
  speed = 20;
  for (const device of [a, b, a]) expect((await device.sync()).error).toBeUndefined();
  for (const { db } of [a, b]) {
    const held = await db.getAllAsync<{ id: string; raw_content: string }>("SELECT * FROM books");
    const byId = Object.fromEntries(held.map((book) => [book.id, book.raw_content]));
    // Not in one, as a difference would be printed.
    for (const [id, text] of Object.entries({ ...texts, mine: "from b" }))
      expect([id, byId[id] === text]).toEqual([id, true]);
  }
}, 60_000);

it("puts no text together from two that an older build sent one after the other", async () => {
  const [a, b] = [await addDevice(), await addDevice()];
  await a.db.runAsync(
    `INSERT INTO books (id, title, raw_content, created_at, updated_at)
     VALUES ('b', 'B', ?, '2026', '2026-01-01T00:00:00.000Z')`,
    ["前".repeat(1_200_000)],
  );
  await a.sync();
  let asked = 0;
  isIgnored = (body) => {
    if (/substr\(raw_content/.test(body) && ++asked === 2)
      server.exec("UPDATE books SET raw_content = replace(raw_content, '前', '後後')");
    return false;
  };
  expect((await b.sync()).error).toBeUndefined();
  expect(await b.db.getFirstAsync("SELECT raw_content FROM books")).toEqual({ raw_content: null });
  expect((await b.sync()).error).toBeUndefined();
  const { raw_content } = (await b.db.getFirstAsync<any>("SELECT raw_content FROM books"))!;
  expect(raw_content === "後".repeat(2_400_000)).toBe(true);
}, 60_000);
