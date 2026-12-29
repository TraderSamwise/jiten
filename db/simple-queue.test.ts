/**
 * The queries that fill a simple-SRS session, run through the shipped
 * `loadSimpleQueuePools` rather than a retyped copy of its SQL.
 *
 * This file exists because review proved the previous version did not gate
 * anything: `lib/new-per-session.test.ts` typed the queries out again inside
 * the test, so deleting the cap from the screen, deleting the learning LIMIT,
 * or flipping its ORDER BY all left the whole suite green.
 */
import Database from "better-sqlite3";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { loadSimpleQueuePools, type SimpleQueueQuerier } from "./simple-queue";
import { USER_DB_MIGRATIONS } from "./user-migrations";
import type { SrsCardRow } from "./types";
import {
  dateToSrsEpochDays,
  DEFAULT_NEW_PER_SESSION,
  simpleGraduate,
  UNLIMITED,
} from "@/stores/simple-srs";
import { REPAIR_RATCHETED_INTERVALS } from "./simple-repair";

const RESET_HOUR = 3;
/** Days since 2001-01-01, the epoch `simple_n` is stored in, of a local time. */
const at = (local: string) => dateToSrsEpochDays(new Date(local));
const NOW = "2026-05-14T09:00:00";
const CUTOFF = at("2026-05-15T03:00:00");

beforeAll(() => {
  vi.useFakeTimers({ now: new Date(NOW), toFake: ["Date"] });
});
afterAll(() => {
  vi.useRealTimers();
});

type Card = {
  id: string;
  stage: number | null;
  n: number | null;
  interval?: number | null;
  /** ISO timestamp; `updated_at` is the learning slice's ordering key. */
  updatedAt?: string;
  /** Deliberately set against rowid order, so the ORDER BY is what sorts. */
  createdAt?: string;
  deleted?: boolean;
};

let db: Database.Database;

const query: SimpleQueueQuerier = async (sql, args) =>
  db.prepare(sql).all(...(args as unknown[])) as SrsCardRow[];

const scope = { clause: "list_id = ?", args: ["l"] };

function insert(c: Card) {
  db.prepare(
    `INSERT INTO srs_cards (id, entry_id, list_id, due, stability, difficulty, elapsed_days,
      scheduled_days, reps, lapses, state, front_mode, back_mode, simple_stage, simple_n,
      simple_interval, created_at, updated_at, deleted_at)
     VALUES (?, 1, 'l', 'x', 0, 0, 0, 0, 3, 1, 0, 'kanji', 'english', ?, ?, ?, ?, ?, ?)`,
  ).run(
    c.id,
    c.stage,
    c.n,
    c.interval === undefined ? 0.3333 : c.interval,
    c.createdAt ?? `created-${c.id}`,
    c.updatedAt ?? "2026-01-01T00:00:00.000Z",
    c.deleted ? "gone" : null,
  );
}

beforeEach(() => {
  db = new Database(":memory:");
  db.pragma("foreign_keys = OFF");
  for (const sql of USER_DB_MIGRATIONS) {
    try {
      db.exec(sql);
    } catch (err) {
      if (!/duplicate column/i.test(String(err))) throw err;
    }
  }
});

/** `newCap` is the list's setting; `allowance` is what the session has left. */
const pools = (newCap: number, excludeIds?: Set<string>, newAllowance?: number) =>
  loadSimpleQueuePools({
    query,
    scope,
    dayResetHour: RESET_HOUR,
    newCap,
    newAllowance,
    excludeIds,
  });

const ids = (rows: SrsCardRow[]) => rows.map((r) => r.id);

describe("the new-card cap", () => {
  it("introduces the allowance, not the list", async () => {
    for (let i = 0; i < 8000; i++) insert({ id: `n${i}`, stage: null, n: null });
    expect((await pools(DEFAULT_NEW_PER_SESSION)).newRows).toHaveLength(10);
  });

  it("introduces the oldest first, whatever order the rows were written in", async () => {
    // created_at runs against rowid here on purpose: with the two agreeing,
    // deleting the ORDER BY entirely still passed.
    for (let i = 0; i < 20; i++) {
      const day = String(20 - i).padStart(2, "0");
      insert({ id: `n${i}`, stage: null, n: null, createdAt: `2026-01-${day}` });
    }
    expect(ids((await pools(3)).newRows)).toEqual(["n19", "n18", "n17"]);
  });

  it("gives an ephemeral session every unseen card", async () => {
    for (let i = 0; i < 45; i++) insert({ id: `n${i}`, stage: null, n: null });
    expect((await pools(UNLIMITED)).newRows).toHaveLength(45);
  });

  it("introduces nothing once the session has spent its allowance", async () => {
    for (let i = 0; i < 50; i++) insert({ id: `n${i}`, stage: null, n: null });
    expect((await pools(10, undefined, 0)).newRows).toHaveLength(0);
  });

  it("keeps serving the cards in learning after the allowance is spent", async () => {
    // The learning slice is sized from the list's cap, never from what is left
    // of it: keying it off the allowance emptied the whole queue once the
    // session had introduced its new cards, and a mid-session settings save —
    // which now rebuilds the queue — sent the session to the done screen with
    // cards still owed.
    for (let i = 0; i < 20; i++) insert({ id: `l${i}`, stage: 0, n: 0 });
    for (let i = 0; i < 20; i++) insert({ id: `n${i}`, stage: null, n: null });
    const { dueRows, newRows } = await pools(10, undefined, 0);
    expect(newRows).toHaveLength(0);
    expect(dueRows).toHaveLength(20);
  });
});

describe("the learning slice", () => {
  it("is bounded at three times the new cap", async () => {
    // A deck the uncapped session left behind: every card in learning, every
    // one due, which is the queue that came back unchanged every day.
    for (let i = 0; i < 8000; i++) insert({ id: `l${i}`, stage: 0, n: 0 });
    expect((await pools(DEFAULT_NEW_PER_SESSION)).dueRows).toHaveLength(30);
  });

  // A guard, not a gate: this passes without the `rowid ASC` tiebreak too,
  // because SQLite happens to return rowid order for equal keys. The tiebreak
  // makes that a promise rather than a coincidence — the backfill stamps every
  // card the same `updated_at` and there is no index on it.
  it("breaks a shared timestamp on rowid, so the slice is the same every build", async () => {
    for (let i = 0; i < 40; i++) insert({ id: `l${i}`, stage: 0, n: 0, updatedAt: "same" });
    // Comparing two calls proves nothing — same function, same rows. What can
    // be said is which cards the slice takes.
    expect(ids((await pools(DEFAULT_NEW_PER_SESSION)).dueRows).slice(0, 3)).toEqual([
      "l0",
      "l1",
      "l2",
    ]);
  });

  it("takes the most recently answered first, so cards in hand get finished", async () => {
    insert({ id: "old", stage: 0, n: 0, updatedAt: "2026-01-01T00:00:00.000Z" });
    insert({ id: "newest", stage: 0, n: 0, updatedAt: "2026-06-01T00:00:00.000Z" });
    insert({ id: "middle", stage: 0, n: 0, updatedAt: "2026-03-01T00:00:00.000Z" });
    const { dueRows } = await pools(1);
    expect(ids(dueRows)).toEqual(["newest", "middle", "old"]);
  });

  it("leads the queue, ahead of the graduated cards due today", async () => {
    insert({ id: "graduated", stage: 1, n: 0 });
    insert({ id: "learning", stage: 0, n: 0 });
    expect(ids((await pools(1)).dueRows)).toEqual(["learning", "graduated"]);
  });

  it("is unbounded for an ephemeral session", async () => {
    for (let i = 0; i < 60; i++) insert({ id: `l${i}`, stage: 0, n: 0 });
    expect((await pools(UNLIMITED)).dueRows).toHaveLength(60);
  });
});

describe("the graduated slice", () => {
  it("is never capped — it is the review load the learner owes", async () => {
    for (let i = 0; i < 500; i++) insert({ id: `g${i}`, stage: 1, n: 0 });
    expect((await pools(DEFAULT_NEW_PER_SESSION)).dueRows).toHaveLength(500);
  });

  it("ends with the study day: a card due as the next one begins is not in it", async () => {
    const minute = 1 / 1440;
    insert({ id: "today", stage: 1, n: CUTOFF - minute, interval: 5 });
    insert({ id: "on-the-cutoff", stage: 1, n: CUTOFF, interval: 5 });
    insert({ id: "tomorrow", stage: 1, n: CUTOFF + minute, interval: 5 });
    expect(ids((await pools(1)).dueRows)).toEqual(["today"]);
  });

  it("leaves out what was answered in this study day, from its first moment on", async () => {
    // The multiplier's own steps, and a card relearned from 1.2 days.
    for (const interval of [1 / 3, 0.6, 0.6333]) {
      for (const [id, local] of [
        ["before", "2026-05-14T02:59:59.999"],
        ["first", "2026-05-14T03:00:00"],
        ["now", NOW],
      ])
        insert({ id: `${id}-${interval}`, stage: 1, n: at(local) + interval, interval });
    }
    expect(ids((await pools(1)).dueRows)).toEqual([
      `before-${1 / 3}`,
      "before-0.6",
      "before-0.6333",
    ]);
  });

  it("leaves out a card as the engine graduates it", async () => {
    const { simpleN, simpleInterval } = simpleGraduate({} as SrsCardRow, false, false);
    insert({ id: "graduated", stage: 1, n: simpleN, interval: simpleInterval });
    expect(simpleN).toBeLessThan(CUTOFF);
    expect((await pools(1)).dueRows).toEqual([]);
    vi.setSystemTime(new Date("2026-05-15T03:00:00"));
    expect(ids((await pools(1)).dueRows)).toEqual(["graduated"]);
    vi.setSystemTime(new Date(NOW));
  });

  it("has a card without an interval by its due date alone, as an old backup may hold", async () => {
    insert({ id: "restored", stage: 1, n: CUTOFF - 0.1, interval: null });
    expect(ids((await pools(1)).dueRows)).toEqual(["restored"]);
  });

  it("has the repaired cards on the days the repair gave them", async () => {
    for (let i = 0; i < 29; i++) insert({ id: `r${i}`, stage: 1, n: 0 });
    // SQLite's own clock is the real one, so the repair is taken as made just now.
    db.exec("UPDATE srs_cards SET reps = 12, lapses = 1");
    db.exec(
      REPAIR_RATCHETED_INTERVALS.replace(
        "julianday('now')",
        `julianday('${new Date().toISOString()}')`,
      ),
    );
    for (let day = 0; day <= 30; day++) {
      vi.setSystemTime(new Date(2026, 4, 14 + day, 9));
      expect((await pools(1)).dueRows).toHaveLength(Math.min(29, Math.max(0, day - 1)));
    }
    vi.setSystemTime(new Date(NOW));
  });

  it("serves only the stages the engine writes", async () => {
    // The engine writes 0 and 1 and nothing else — pinned by
    // `stores/simple-srs.test.ts` — and the statistics, the badge and the lists
    // index all key on `= 1`, so this query does too. A stage nothing can
    // create is in no slice, and in no bucket either; consistent beats clever.
    insert({ id: "odd", stage: 2, n: 0 });
    insert({ id: "graduated", stage: 1, n: 0 });
    expect(ids((await pools(1)).dueRows)).toEqual(["graduated"]);
  });

  it("comes back in due order, oldest first", async () => {
    insert({ id: "later", stage: 1, n: CUTOFF - 1 });
    insert({ id: "earlier", stage: 1, n: CUTOFF - 5 });
    expect(ids((await pools(1)).dueRows)).toEqual(["earlier", "later"]);
  });
});

describe("cards the session cannot show", () => {
  it("are held back", async () => {
    insert({ id: "unknown", stage: 1, n: CUTOFF - 1 });
    insert({ id: "still-due", stage: 1, n: CUTOFF - 1 });
    const { dueRows } = await pools(1, new Set(["unknown"]));
    expect(ids(dueRows)).toEqual(["still-due"]);
  });

  it("do not eat the cap they are excluded from", async () => {
    // The LIMIT would otherwise spend its slots on the excluded rows and hand
    // back a short batch.
    for (let i = 0; i < 40; i++) insert({ id: `n${i}`, stage: null, n: null });
    const spent = new Set(Array.from({ length: 10 }, (_, i) => `n${i}`));
    const { newRows } = await pools(DEFAULT_NEW_PER_SESSION, spent);
    expect(newRows).toHaveLength(10);
    expect(ids(newRows)[0]).toBe("n10");
  });

  it("do not eat the learning slice either", async () => {
    for (let i = 0; i < 60; i++) {
      insert({
        id: `l${i}`,
        stage: 0,
        n: 0,
        updatedAt: `2026-01-${String(i + 1).padStart(2, "0")}`,
      });
    }
    const spent = new Set(["l59", "l58", "l57"]);
    const { dueRows } = await pools(DEFAULT_NEW_PER_SESSION, spent);
    expect(dueRows).toHaveLength(30);
    expect(ids(dueRows)).not.toContain("l59");
  });
});

describe("rows no session may see", () => {
  it("skips a soft-deleted card in every slice", async () => {
    insert({ id: "g", stage: 1, n: 0, deleted: true });
    insert({ id: "l", stage: 0, n: 0, deleted: true });
    insert({ id: "n", stage: null, n: null, deleted: true });
    const { dueRows, newRows } = await pools(DEFAULT_NEW_PER_SESSION);
    expect(dueRows).toHaveLength(0);
    expect(newRows).toHaveLength(0);
  });

  it("keeps the three slices disjoint", async () => {
    insert({ id: "g", stage: 1, n: 0 });
    insert({ id: "l", stage: 0, n: 0 });
    insert({ id: "n", stage: null, n: null });
    const { dueRows, newRows } = await pools(DEFAULT_NEW_PER_SESSION);
    expect(ids(dueRows).sort()).toEqual(["g", "l"]);
    expect(ids(newRows)).toEqual(["n"]);
  });
});
