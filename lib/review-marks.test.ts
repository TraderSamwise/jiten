import { describe, test, expect, beforeEach, afterEach, afterAll, vi } from "vitest";
import { createTestDb } from "@/test/test-db";
import { getUserDrizzle } from "@/db/drizzle";
import type { UserDrizzle } from "@/db/drizzle";
import {
  markForReview,
  removeMark,
  unmarkForReview,
  isMarkedToday,
  getMarkedInWindows,
  getMarkedByDay,
  getMarkedByWeek,
  getMarkedByMonth,
  getMarkedEntryIds,
  cleanupOldMarks,
} from "./review-marks";
import type { WrappedUserDb } from "@/db/user-db";

// The times below are written in UTC, and a study day goes by the local clock.
vi.stubEnv("TZ", "UTC");

let rawDb: WrappedUserDb & { close: () => void };
let db: UserDrizzle;

beforeEach(() => {
  if (rawDb) rawDb.close();
  rawDb = createTestDb();
  db = getUserDrizzle(rawDb);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-06-17T15:00:00Z"));
});

afterEach(() => {
  vi.useRealTimers();
});

afterAll(() => {
  if (rawDb) rawDb.close();
});

// ─── markForReview ───

describe("markForReview", () => {
  test("inserts a mark and returns its id", async () => {
    const result = await markForReview(db, 1001, null, "list-1", 3);
    const rows = await rawDb.getAllAsync("SELECT id, entry_id FROM review_marks");
    expect(rows).toEqual([{ id: result, entry_id: 1001 }]);
  });

  test("deduplicates same entry on same logical day", async () => {
    await markForReview(db, 1001, null, "list-1", 3);
    const second = await markForReview(db, 1001, null, "list-1", 3);
    expect(second).toBeNull();

    const rows = await rawDb.getAllAsync("SELECT * FROM review_marks");
    expect(rows).toHaveLength(1);
  });

  test("allows same entry on different logical days", async () => {
    // Insert a mark from 2 days ago (UTC) to ensure different logical day
    const yesterday = new Date();
    yesterday.setUTCDate(yesterday.getUTCDate() - 2);
    yesterday.setUTCHours(12, 0, 0, 0);
    await rawDb.runAsync(
      "INSERT INTO review_marks (id, entry_id, kanji_literal, list_id, marked_at) VALUES (?, ?, ?, ?, ?)",
      ["old-1", 1001, null, "list-1", yesterday.toISOString()],
    );

    // Today's mark should succeed
    expect(await markForReview(db, 1001, null, "list-1", 3)).not.toBeNull();

    const rows = await rawDb.getAllAsync("SELECT * FROM review_marks");
    expect(rows).toHaveLength(2);
  });

  test("keeps one mark a day for each list", async () => {
    for (const listId of ["list-1", "list-2", null, "list-2", null])
      await markForReview(db, 1001, null, listId, 3);
    expect(await rawDb.getAllAsync("SELECT list_id FROM review_marks ORDER BY rowid")).toEqual([
      { list_id: "list-1" },
      { list_id: "list-2" },
      { list_id: null },
    ]);
  });

  test("marks kanji entries separately from word entries", async () => {
    await markForReview(db, 0, "火", "list-1", 3);
    await markForReview(db, 1001, null, "list-1", 3);

    const rows = await rawDb.getAllAsync("SELECT * FROM review_marks");
    expect(rows).toHaveLength(2);
  });

  test("deduplicates kanji marks on same day", async () => {
    await markForReview(db, 0, "火", "list-1", 3);
    const second = await markForReview(db, 0, "火", "list-1", 3);
    expect(second).toBeNull();
  });
});

describe("changes made at once", () => {
  const stored = async () => (await rawDb.getAllAsync("SELECT id FROM review_marks")).length;

  test("end as the last one says", async () => {
    void markForReview(db, 1001, null, "list-1", 3);
    await unmarkForReview(db, 1001, null, "list-1", 3);
    expect(await stored()).toBe(0);
    void markForReview(db, 1001, null, "list-1", 3);
    void unmarkForReview(db, 1001, null, "list-1", 3);
    await markForReview(db, 1001, null, "list-1", 3);
    expect(await stored()).toBe(1);
  });

  test("go on after one that failed, which its caller hears of", async () => {
    await rawDb.runAsync("ALTER TABLE review_marks RENAME TO away");
    const failed = markForReview(db, 1001, null, "list-1", 3);
    await expect(failed).rejects.toThrow();
    await rawDb.runAsync("ALTER TABLE away RENAME TO review_marks");
    await markForReview(db, 1001, null, "list-1", 3);
    expect(await stored()).toBe(1);
  });
});

// ─── unmarkForReview ───

describe("removeMark", () => {
  test("removes only that mark, and says whether it was there", async () => {
    const id = await markForReview(db, 1001, null, "list-1", 3);
    await markForReview(db, 1002, null, "list-1", 3);
    expect(await removeMark(db, id!)).toBe(new Date().toISOString());
    expect(await removeMark(db, id!)).toBeNull();
    expect(await isMarkedToday(db, 1002, null, "list-1", 3)).toBe(true);
  });
});

describe("unmarkForReview", () => {
  test("removes today's mark and returns true", async () => {
    await markForReview(db, 1001, null, "list-1", 3);
    const result = await unmarkForReview(db, 1001, null, "list-1", 3);
    expect(result).toBe(true);
    expect(await isMarkedToday(db, 1001, null, "list-1", 3)).toBe(false);
  });

  test("returns false when no mark exists", async () => {
    const result = await unmarkForReview(db, 1001, null, "list-1", 3);
    expect(result).toBe(false);
  });

  test("only removes today's mark, not older ones", async () => {
    // Insert old mark (UTC)
    const old = new Date();
    old.setUTCDate(old.getUTCDate() - 2);
    old.setUTCHours(12, 0, 0, 0);
    await rawDb.runAsync(
      "INSERT INTO review_marks (id, entry_id, kanji_literal, list_id, marked_at) VALUES (?, ?, ?, ?, ?)",
      ["old-1", 1001, null, "list-1", old.toISOString()],
    );
    // Insert today's mark
    await markForReview(db, 1001, null, "list-1", 3);

    await unmarkForReview(db, 1001, null, "list-1", 3);

    const rows = await rawDb.getAllAsync("SELECT * FROM review_marks");
    expect(rows).toHaveLength(1); // old mark remains
  });

  test("removes the mark of an earlier day it is told of, and none before that", async () => {
    for (const day of ["15", "16", "17"]) {
      vi.setSystemTime(new Date(`2026-06-${day}T15:00:00Z`));
      await markForReview(db, 1001, null, "list-1", 3);
    }
    await unmarkForReview(db, 1001, null, "list-1", 3, new Date("2026-06-16T20:00:00Z"));
    expect(await rawDb.getAllAsync("SELECT marked_at FROM review_marks")).toEqual([
      { marked_at: "2026-06-15T15:00:00.000Z" },
    ]);
  });

  test("leaves the marks of other lists", async () => {
    for (const listId of ["list-1", "list-2", null]) await markForReview(db, 0, "火", listId, 3);
    await unmarkForReview(db, 0, "火", "list-2", 3);
    await unmarkForReview(db, 0, "火", null, 3);
    expect(await rawDb.getAllAsync("SELECT list_id FROM review_marks")).toEqual([
      { list_id: "list-1" },
    ]);
  });

  test("handles kanji entries", async () => {
    await markForReview(db, 0, "火", "list-1", 3);
    const result = await unmarkForReview(db, 0, "火", "list-1", 3);
    expect(result).toBe(true);
    expect(await isMarkedToday(db, 0, "火", "list-1", 3)).toBe(false);
  });
});

// ─── isMarkedToday ───

describe("isMarkedToday", () => {
  test("returns false when no marks exist", async () => {
    expect(await isMarkedToday(db, 1001, null, "list-1", 3)).toBe(false);
  });

  test("returns true after marking", async () => {
    await markForReview(db, 1001, null, "list-1", 3);
    expect(await isMarkedToday(db, 1001, null, "list-1", 3)).toBe(true);
  });

  test("returns false for different entry", async () => {
    await markForReview(db, 1001, null, "list-1", 3);
    expect(await isMarkedToday(db, 2002, null, "list-1", 3)).toBe(false);
  });

  test("distinguishes kanji vs word entries", async () => {
    await markForReview(db, 0, "火", "list-1", 3);
    expect(await isMarkedToday(db, 0, "火", "list-1", 3)).toBe(true);
    expect(await isMarkedToday(db, 0, "水", "list-1", 3)).toBe(false);
    expect(await isMarkedToday(db, 0, null, "list-1", 3)).toBe(false);
  });
});

// ─── getMarkedByDay ───

describe("getMarkedInWindows", () => {
  async function markDaysAgo(id: string, entryId: number, daysAgo: number, listId = "list-1") {
    const at = new Date();
    at.setUTCHours(12, 0, 0, 0);
    at.setUTCDate(at.getUTCDate() - daysAgo);
    await rawDb.runAsync(
      "INSERT INTO review_marks (id, entry_id, kanji_literal, list_id, marked_at) VALUES (?, ?, ?, ?, ?)",
      [id, entryId, null, listId, at.toISOString()],
    );
  }

  test("a week is today and the six days before it, across day bins", async () => {
    await markDaysAgo("m0", 1, 0);
    await markDaysAgo("m6", 2, 6);
    await markDaysAgo("m7", 3, 7);
    await markDaysAgo("m40", 4, 40);

    const result = await getMarkedInWindows(db, 0);
    expect(result.map((w) => [w.displayLabel, w.marks.map((m) => m.entryId)])).toEqual([
      ["Last 7 days", [1, 2]],
      ["Last 30 days", [1, 2, 3]],
      ["All flagged", [1, 2, 3, 4]],
    ]);
  });

  test("filters by list and leaves out empty windows", async () => {
    await markDaysAgo("m1", 1, 20, "list-1");
    await markDaysAgo("m2", 2, 0, "list-2");

    const result = await getMarkedInWindows(db, 0, "list-1");
    expect(result.map((w) => w.windowLabel)).toEqual(["30d", "all"]);
    expect(result[0].marks.map((m) => m.entryId)).toEqual([1]);
  });
});

describe("getMarkedByDay", () => {
  test("returns empty array when no marks", async () => {
    const result = await getMarkedByDay(db, 3);
    expect(result).toEqual([]);
  });

  test("groups marks into separate day bins", async () => {
    const now = new Date();
    now.setUTCHours(12, 0, 0, 0);

    const twoDaysAgo = new Date(now);
    twoDaysAgo.setUTCDate(twoDaysAgo.getUTCDate() - 2);

    await rawDb.runAsync(
      "INSERT INTO review_marks (id, entry_id, kanji_literal, list_id, marked_at) VALUES (?, ?, ?, ?, ?)",
      ["m1", 1001, null, "list-1", now.toISOString()],
    );
    await rawDb.runAsync(
      "INSERT INTO review_marks (id, entry_id, kanji_literal, list_id, marked_at) VALUES (?, ?, ?, ?, ?)",
      ["m2", 1002, null, "list-1", now.toISOString()],
    );
    await rawDb.runAsync(
      "INSERT INTO review_marks (id, entry_id, kanji_literal, list_id, marked_at) VALUES (?, ?, ?, ?, ?)",
      ["m3", 2001, null, "list-1", twoDaysAgo.toISOString()],
    );

    const result = await getMarkedByDay(db, 0);
    expect(result).toHaveLength(2);
    // Most recent bin first (today's 2 marks)
    expect(result[0].marks).toHaveLength(2);
    // Older bin second
    expect(result[1].marks).toHaveLength(1);
    // Day labels should be different
    expect(result[0].dayLabel).not.toBe(result[1].dayLabel);
  });

  test("filters by listId when provided", async () => {
    const now = new Date().toISOString();
    await rawDb.runAsync(
      "INSERT INTO review_marks (id, entry_id, kanji_literal, list_id, marked_at) VALUES (?, ?, ?, ?, ?)",
      ["m1", 1001, null, "list-1", now],
    );
    await rawDb.runAsync(
      "INSERT INTO review_marks (id, entry_id, kanji_literal, list_id, marked_at) VALUES (?, ?, ?, ?, ?)",
      ["m2", 2001, null, "list-2", now],
    );

    const all = await getMarkedByDay(db, 3);
    expect(all[0].marks).toHaveLength(2);

    const filtered = await getMarkedByDay(db, 3, "list-1");
    expect(filtered[0].marks).toHaveLength(1);
    expect(filtered[0].marks[0].entryId).toBe(1001);
  });
});

// ─── getMarkedByWeek ───

describe("getMarkedByWeek", () => {
  test("returns empty array when no marks", async () => {
    const result = await getMarkedByWeek(db, 3);
    expect(result).toEqual([]);
  });

  async function markAt(id: string, markedAt: string) {
    await rawDb.runAsync(
      "INSERT INTO review_marks (id, entry_id, kanji_literal, list_id, marked_at) VALUES (?, ?, ?, ?, ?)",
      [id, 1001, null, "list-1", markedAt],
    );
  }

  /** `[weekLabel, displayLabel, number of marks]` per bin, as seen at `now` with reset hour 3. */
  async function weeksAt(now: string) {
    vi.setSystemTime(new Date(now));
    const result = await getMarkedByWeek(db, 3);
    return result.map((w) => [w.weekLabel, w.displayLabel, w.marks.length]);
  }

  test("starts a new week at the reset hour on Monday, not at midnight", async () => {
    await markAt("sunday", "2026-06-14T12:00:00.000Z");
    await markAt("monday-early", "2026-06-15T02:59:00.000Z");
    expect(await weeksAt("2026-06-15T02:59:30Z")).toEqual([["2026-06-08", "This Week", 2]]);

    await markAt("monday", "2026-06-15T03:00:00.000Z");
    expect(await weeksAt("2026-06-15T03:00:30Z")).toEqual([
      ["2026-06-15", "This Week", 1],
      ["2026-06-08", "Week 23 (2026)", 2],
    ]);
  });

  test("keeps the week containing New Year in one bin", async () => {
    await markAt("before", "2026-12-28T12:00:00.000Z");
    await markAt("after", "2027-01-01T12:00:00.000Z");
    expect(await weeksAt("2027-01-03T12:00:00Z")).toEqual([["2026-12-28", "This Week", 2]]);
    expect(await weeksAt("2027-01-04T12:00:00Z")).toEqual([["2026-12-28", "Week 52 (2026)", 2]]);
  });

  test("labels weeks in a year that starts on a Monday", async () => {
    await markAt("old-year", "2028-12-31T12:00:00.000Z");
    await markAt("first", "2029-01-01T12:00:00.000Z");
    expect(await weeksAt("2029-01-07T12:00:00Z")).toEqual([
      ["2029-01-01", "This Week", 1],
      ["2028-12-25", "Week 52 (2028)", 1],
    ]);
    expect((await weeksAt("2029-01-08T12:00:00Z"))[0]).toEqual(["2029-01-01", "Week 1 (2029)", 1]);
  });

  test("labels weeks in a year that starts on a Sunday", async () => {
    await markAt("old-year", "2022-12-31T12:00:00.000Z");
    await markAt("sunday", "2023-01-01T12:00:00.000Z");
    expect(await weeksAt("2023-01-01T13:00:00Z")).toEqual([["2022-12-26", "This Week", 2]]);

    await markAt("monday", "2023-01-02T12:00:00.000Z");
    expect(await weeksAt("2023-01-02T13:00:00Z")).toEqual([
      ["2023-01-02", "This Week", 1],
      ["2022-12-26", "Week 52 (2022)", 2],
    ]);
  });
});

// ─── getMarkedByMonth ───

describe("getMarkedByMonth", () => {
  test("returns empty array when no marks", async () => {
    const result = await getMarkedByMonth(db, 3);
    expect(result).toEqual([]);
  });

  test("groups marks into months with readable labels", async () => {
    const now = new Date();
    now.setUTCHours(12, 0, 0, 0);
    await rawDb.runAsync(
      "INSERT INTO review_marks (id, entry_id, kanji_literal, list_id, marked_at) VALUES (?, ?, ?, ?, ?)",
      ["m1", 1001, null, "list-1", now.toISOString()],
    );

    const result = await getMarkedByMonth(db, 3);
    expect(result.map((m) => [m.monthLabel, m.displayLabel])).toEqual([["2026-06", "June"]]);
  });
});

// ─── Cutoffs ───

describe("oldest day shown", () => {
  test.each([
    ["days", getMarkedByDay, "2026-06-10", "2026-06-09"],
    ["weeks", getMarkedByWeek, "2026-05-20", "2026-05-19"],
    ["months", getMarkedByMonth, "2026-03-16", "2026-03-15"],
  ])("%s", async (_name, getMarked, oldestShown, tooOld) => {
    for (const [entryId, day] of [
      [1, oldestShown],
      [2, tooOld],
    ]) {
      await rawDb.runAsync(
        "INSERT INTO review_marks (id, entry_id, kanji_literal, list_id, marked_at) VALUES (?, ?, ?, ?, ?)",
        [day, entryId, null, "list-1", `${day}T12:00:00.000Z`],
      );
    }

    // Before the reset hour, so the logical day is still 17 June.
    vi.setSystemTime(new Date("2026-06-18T02:00:00Z"));
    const bins = await getMarked(db, 3);
    expect(bins.flatMap((b) => b.marks.map((m) => m.entryId))).toEqual([1]);
  });
});

// ─── getMarkedEntryIds ───

describe("getMarkedEntryIds", () => {
  test("returns unique entry IDs within date range", async () => {
    const now = new Date();
    now.setUTCHours(12, 0, 0, 0);
    const start = new Date(now);
    start.setUTCHours(0, 0, 0, 0);
    const end = new Date(now);
    end.setUTCDate(end.getUTCDate() + 1);

    await rawDb.runAsync(
      "INSERT INTO review_marks (id, entry_id, kanji_literal, list_id, marked_at) VALUES (?, ?, ?, ?, ?)",
      ["m1", 1001, null, "list-1", now.toISOString()],
    );
    await rawDb.runAsync(
      "INSERT INTO review_marks (id, entry_id, kanji_literal, list_id, marked_at) VALUES (?, ?, ?, ?, ?)",
      ["m2", 1002, null, "list-1", now.toISOString()],
    );

    const result = await getMarkedEntryIds(db, start.toISOString(), end.toISOString());
    expect(result).toHaveLength(2);
    expect(result.map((r) => r.entryId).sort()).toEqual([1001, 1002]);
  });

  test("filters by listId", async () => {
    const now = new Date().toISOString();
    await rawDb.runAsync(
      "INSERT INTO review_marks (id, entry_id, kanji_literal, list_id, marked_at) VALUES (?, ?, ?, ?, ?)",
      ["m1", 1001, null, "list-1", now],
    );
    await rawDb.runAsync(
      "INSERT INTO review_marks (id, entry_id, kanji_literal, list_id, marked_at) VALUES (?, ?, ?, ?, ?)",
      ["m2", 2001, null, "list-2", now],
    );

    const result = await getMarkedEntryIds(
      db,
      "2020-01-01T00:00:00.000Z",
      "2030-01-01T00:00:00.000Z",
      "list-1",
    );
    expect(result).toHaveLength(1);
    expect(result[0].entryId).toBe(1001);
  });
});

// ─── cleanupOldMarks ───

describe("cleanupOldMarks", () => {
  // The cutoff is SQLite's own clock, which fake timers do not reach.
  beforeEach(() => {
    vi.useRealTimers();
  });

  test("deletes marks older than keepDays", async () => {
    const old = new Date();
    old.setUTCDate(old.getUTCDate() - 100);
    const recent = new Date();

    await rawDb.runAsync(
      "INSERT INTO review_marks (id, entry_id, kanji_literal, list_id, marked_at) VALUES (?, ?, ?, ?, ?)",
      ["old-1", 1001, null, "list-1", old.toISOString()],
    );
    await rawDb.runAsync(
      "INSERT INTO review_marks (id, entry_id, kanji_literal, list_id, marked_at) VALUES (?, ?, ?, ?, ?)",
      ["new-1", 2001, null, "list-1", recent.toISOString()],
    );

    await cleanupOldMarks(db, 90);

    const rows = await rawDb.getAllAsync<{ id: string }>("SELECT id FROM review_marks");
    expect(rows).toHaveLength(1);
    expect(rows[0].id).toBe("new-1");
  });

  test("keeps marks within retention window", async () => {
    const recent = new Date();
    await rawDb.runAsync(
      "INSERT INTO review_marks (id, entry_id, kanji_literal, list_id, marked_at) VALUES (?, ?, ?, ?, ?)",
      ["m1", 1001, null, "list-1", recent.toISOString()],
    );

    await cleanupOldMarks(db, 90);

    const rows = await rawDb.getAllAsync("SELECT * FROM review_marks");
    expect(rows).toHaveLength(1);
  });
});
