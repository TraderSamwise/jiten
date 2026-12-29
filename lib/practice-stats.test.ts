import { describe, test, expect, beforeEach, afterAll, afterEach, vi } from "vitest";
import { createTestDb } from "@/test/test-db";
import {
  getEntryPracticeStats,
  getLeechCards,
  getDailyActivity,
  getRecentSessions,
  getTopConfusionPairs,
  getCardStateDistribution,
  getTodaySummary,
  getCurrentStreak,
  getDayReviewEvents,
  getDaySessionsWithEvents,
  buildConfusionClusters,
} from "./practice-stats";
import type { WrappedUserDb } from "@/db/user-db";
import { getLogicalToday } from "./day-boundary";

let db: WrappedUserDb & { close: () => void };

beforeEach(() => {
  if (db) db.close();
  db = createTestDb();
});

afterAll(() => {
  if (db) db.close();
});

// ─── Helpers ───

function generateId(): string {
  return Date.now().toString(36) + Math.random().toString(36).substring(2, 9);
}

async function createList(id: string, name: string) {
  const now = new Date().toISOString();
  await db.runAsync(
    "INSERT INTO lists (id, name, is_default, created_at, updated_at) VALUES (?, ?, 0, ?, ?)",
    [id, name, now, now],
  );
}

async function addListEntry(listId: string, entryId: number, kanjiLiteral: string | null = null) {
  const now = new Date().toISOString();
  await db.runAsync(
    "INSERT INTO list_entries (id, list_id, entry_id, kanji_literal, added_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
    [generateId(), listId, entryId, kanjiLiteral, now, now],
  );
}

async function addCard(
  listId: string,
  entryId: number,
  opts: { state?: number; kanjiLiteral?: string } = {},
) {
  const id = generateId();
  const now = new Date().toISOString();
  await db.runAsync(
    `INSERT INTO srs_cards (id, list_id, entry_id, kanji_literal, state, due, stability, difficulty,
       elapsed_days, scheduled_days, reps, lapses, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 0, 0, 0, 0, 0, 0, ?, ?)`,
    [id, listId, entryId, opts.kanjiLiteral ?? null, opts.state ?? 2, now, now, now],
  );
  return id;
}

async function insertReviewLog(cardId: string, rating: number, reviewedAt: string) {
  await db.runAsync(
    `INSERT INTO review_logs (id, card_id, rating, state, due, stability, difficulty, elapsed_days, scheduled_days, reviewed_at)
     VALUES (?, ?, ?, 2, ?, 0, 0, 0, 0, ?)`,
    [generateId(), cardId, rating, reviewedAt, reviewedAt],
  );
}

/** As the study screen stores an FSRS answer: its review first, and its event a moment later. */
async function answerFsrs(
  cardId: string,
  listId: string,
  entryId: number,
  correct: boolean,
  at: string,
) {
  await insertReviewLog(cardId, correct ? 3 : 1, at);
  await insertPracticeEvent(entryId, correct, new Date(Date.parse(at) + 40).toISOString(), {
    listId,
  });
}

const onDay = (day: number) => new Date(Date.UTC(2026, 4, day, 12)).toISOString();

async function insertPracticeEvent(
  entryId: number,
  correct: boolean,
  reviewedAt: string,
  opts: {
    listId?: string;
    practiceMode?: string;
    responseMs?: number;
    sessionId?: string;
    kanjiLiteral?: string;
  } = {},
) {
  await db.runAsync(
    `INSERT INTO practice_events (id, entry_id, kanji_literal, list_id, practice_mode, correct, assisted, response_ms, typed_answer, reviewed_at, session_id)
     VALUES (?, ?, ?, ?, ?, ?, 0, ?, NULL, ?, ?)`,
    [
      generateId(),
      entryId,
      opts.kanjiLiteral ?? null,
      opts.listId ?? null,
      opts.practiceMode ?? "flashcard",
      correct ? 1 : 0,
      opts.responseMs ?? null,
      reviewedAt,
      opts.sessionId ?? null,
    ],
  );
}

async function insertSession(
  sessionId: string,
  listId: string,
  startedAt: string,
  opts: { durationMs?: number; totalItems?: number; correctCount?: number } = {},
) {
  await db.runAsync(
    `INSERT INTO practice_sessions (id, session_id, list_id, practice_mode, started_at, duration_ms, total_items, correct_count)
     VALUES (?, ?, ?, 'flashcard', ?, ?, ?, ?)`,
    [
      generateId(),
      sessionId,
      listId,
      startedAt,
      opts.durationMs ?? 60000,
      opts.totalItems ?? 20,
      opts.correctCount ?? 15,
    ],
  );
}

// ─── getEntryPracticeStats ───

describe("getEntryPracticeStats", () => {
  test("returns zero stats when no events exist", async () => {
    const stats = await getEntryPracticeStats(db, 1001);
    expect(stats.total).toBe(0);
    expect(stats.accuracy).toBe(0);
    expect(stats.lastPracticed).toBeNull();
  });

  test("calculates accuracy from practice events", async () => {
    const now = new Date().toISOString();
    await insertPracticeEvent(1001, true, now);
    await insertPracticeEvent(1001, true, now);
    await insertPracticeEvent(1001, false, now);

    const stats = await getEntryPracticeStats(db, 1001);
    expect(stats.total).toBe(3);
    expect(stats.correct).toBe(2);
    expect(stats.accuracy).toBeCloseTo(2 / 3, 5);
  });

  test("only counts events for the specified entry", async () => {
    const now = new Date().toISOString();
    await insertPracticeEvent(1001, true, now);
    await insertPracticeEvent(1002, false, now);

    const stats = await getEntryPracticeStats(db, 1001);
    expect(stats.total).toBe(1);
    expect(stats.correct).toBe(1);
  });

  test("counts an FSRS answer once, though its review is stored too", async () => {
    await createList("list-1", "List");
    const card = await addCard("list-1", 1001);
    await answerFsrs(card, "list-1", 1001, true, onDay(1));
    await answerFsrs(card, "list-1", 1001, false, onDay(2));
    expect(await getEntryPracticeStats(db, 1001)).toMatchObject({ total: 2, correct: 1 });
  });

  test("counts an answer of which only the review is left, and an imported copy of it not again", async () => {
    await createList("list-1", "List");
    await createList("copy", "List (imported)");
    const card = await addCard("list-1", 1001);
    const copy = await addCard("copy", 1001);
    await insertReviewLog(card, 1, onDay(1));
    await insertReviewLog(copy, 1, onDay(1));
    await answerFsrs(card, "list-1", 1001, true, onDay(2));
    await insertReviewLog(copy, 3, onDay(2));
    expect(await getEntryPracticeStats(db, 1001)).toMatchObject({ total: 2, correct: 1 });
  });

  test("tells kanji apart, which all have the entry id 0", async () => {
    await insertPracticeEvent(0, true, onDay(1), { kanjiLiteral: "海" });
    await insertPracticeEvent(0, false, onDay(1), { kanjiLiteral: "山" });
    expect(await getEntryPracticeStats(db, 0, "海")).toMatchObject({ total: 1, correct: 1 });
  });
});

// ─── getLeechCards ───

describe("getLeechCards", () => {
  test("returns empty when no practice events", async () => {
    const leeches = await getLeechCards(db, "list-1");
    expect(leeches).toEqual([]);
  });

  test("identifies entries with low accuracy and enough attempts", async () => {
    const now = new Date().toISOString();
    await createList("list-1", "List");
    await addListEntry("list-1", 1001);
    // 12 attempts, 3 correct = 25% accuracy
    for (let i = 0; i < 12; i++) {
      await insertPracticeEvent(1001, i < 3, now, { listId: "list-1" });
    }

    const leeches = await getLeechCards(db, "list-1", 10, 0.5);
    expect(leeches).toHaveLength(1);
    expect(leeches[0].entryId).toBe(1001);
    expect(leeches[0].accuracy).toBeCloseTo(0.25, 2);
  });

  test("excludes entries below min attempts threshold", async () => {
    const now = new Date().toISOString();
    await createList("list-1", "List");
    await addListEntry("list-1", 1001);
    // Only 5 attempts (below default minAttempts=10)
    for (let i = 0; i < 5; i++) {
      await insertPracticeEvent(1001, false, now, { listId: "list-1" });
    }

    const leeches = await getLeechCards(db, "list-1");
    expect(leeches).toEqual([]);
  });

  test("counts each FSRS answer once", async () => {
    await createList("list-1", "List");
    await addListEntry("list-1", 1001);
    const card = await addCard("list-1", 1001);
    for (let day = 1; day <= 4; day++) await answerFsrs(card, "list-1", 1001, day > 2, onDay(day));
    expect(await getLeechCards(db, "list-1", 5, 0.6)).toEqual([]);
    expect(await getLeechCards(db, "list-1", 4, 0.6)).toMatchObject([
      { entryId: 1001, totalAttempts: 4, correctCount: 2 },
    ]);
  });

  test("keeps answers of which only the review is stored", async () => {
    await createList("list-1", "List");
    await addListEntry("list-1", 1001);
    await addListEntry("list-1", 0, "海");
    const word = await addCard("list-1", 1001);
    const kanji = await addCard("list-1", 0, { kanjiLiteral: "海" });
    // From before there were events, or for a kanji before those had any.
    for (let day = 1; day <= 3; day++) {
      await insertReviewLog(word, 1, onDay(day));
      await insertReviewLog(kanji, 1, onDay(day));
    }
    await answerFsrs(word, "list-1", 1001, false, onDay(4));
    // The event of another word a moment later says nothing about this one.
    await insertPracticeEvent(0, true, onDay(1), { listId: "list-1", kanjiLiteral: "山" });
    expect(
      (await getLeechCards(db, "list-1", 3, 0.6)).map((l) => [l.kanjiLiteral, l.totalAttempts]),
    ).toEqual(
      expect.arrayContaining([
        [null, 4],
        ["海", 3],
      ]),
    );
  });

  test("counts for an imported list the reviews that came with it", async () => {
    await createList("list-1", "List");
    await createList("copy", "List (imported)");
    await addListEntry("copy", 1001);
    const card = await addCard("list-1", 1001);
    const copy = await addCard("copy", 1001);
    for (let day = 1; day <= 4; day++) {
      await answerFsrs(card, "list-1", 1001, false, onDay(day));
      await insertReviewLog(copy, 1, onDay(day));
    }
    expect(await getLeechCards(db, "copy", 4, 0.6)).toMatchObject([{ totalAttempts: 4 }]);
  });

  test("leaves out a word that is no longer in the list", async () => {
    await createList("list-1", "List");
    await addListEntry("list-1", 1001);
    await addListEntry("list-1", 0, "海");
    for (let day = 1; day <= 8; day++) {
      await insertPracticeEvent(1001, false, onDay(day), { listId: "list-1" });
      await insertPracticeEvent(0, false, onDay(day), { listId: "list-1", kanjiLiteral: "海" });
      await insertPracticeEvent(0, false, onDay(day), { listId: "list-1", kanjiLiteral: "山" });
    }
    await db.runAsync("UPDATE list_entries SET deleted_at = ? WHERE entry_id = 1001", [onDay(9)]);
    expect((await getLeechCards(db, "list-1", 8, 0.6)).map((l) => l.kanjiLiteral)).toEqual(["海"]);
  });
});

// ─── getTopConfusionPairs ───

describe("getTopConfusionPairs", () => {
  const confuse = (a: [number, string | null], b: [number, string | null]) =>
    db.runAsync(
      `INSERT INTO confusion_pairs (id, entry_id_a, kanji_literal_a, entry_id_b, kanji_literal_b,
         confusion_type, confusion_count, last_confused_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'visual_kanji', 1, ?, ?, ?)`,
      [generateId(), ...a, ...b, onDay(1), onDay(1), onDay(1)],
    );

  test("gives a list only the pairs with one of its own words or kanji", async () => {
    await createList("list-1", "List");
    await addListEntry("list-1", 0, "木");
    await addListEntry("list-1", 1001);
    await confuse([0, "土"], [0, "士"]);
    await confuse([0, "本"], [0, "木"]);
    await confuse([1001, null], [1002, null]);
    await confuse([1003, null], [1004, null]);
    const pairs = await getTopConfusionPairs(db, "list-1");
    expect(pairs.map((p) => p.kanjiLiteralB ?? p.entryIdB).sort()).toEqual([1002, "木"]);
    expect(await getTopConfusionPairs(db)).toHaveLength(4);
  });
});

// ─── getDailyActivity ───

describe("getDailyActivity", () => {
  test("returns empty when no events", async () => {
    const activity = await getDailyActivity(db);
    expect(activity).toEqual([]);
  });

  test("groups events by day", async () => {
    // Use today and yesterday so they fall within the date('now', ...) window
    const today = new Date();
    today.setUTCHours(12, 0, 0, 0);
    const yesterday = new Date(today);
    yesterday.setUTCDate(yesterday.getUTCDate() - 1);

    await insertPracticeEvent(1001, true, today.toISOString(), { responseMs: 1000 });
    await insertPracticeEvent(1002, false, today.toISOString(), { responseMs: 2000 });
    await insertPracticeEvent(1003, true, yesterday.toISOString(), { responseMs: 500 });

    const activity = await getDailyActivity(db, null, 90);
    expect(activity).toHaveLength(2);

    const todayStr = today.toISOString().slice(0, 10);
    const todayActivity = activity.find((d) => d.day === todayStr);
    expect(todayActivity).toBeTruthy();
    expect(todayActivity!.reviews).toBe(2);
    expect(todayActivity!.correct).toBe(1);
    expect(todayActivity!.timeMs).toBe(3000);
  });

  test("filters by listId", async () => {
    const now = new Date().toISOString();
    await insertPracticeEvent(1001, true, now, { listId: "list-1" });
    await insertPracticeEvent(1002, true, now, { listId: "list-2" });

    const activity = await getDailyActivity(db, "list-1", 90);
    expect(activity).toHaveLength(1);
    expect(activity[0].reviews).toBe(1);
  });
});

// ─── getRecentSessions ───

describe("getRecentSessions", () => {
  test("returns empty when no sessions", async () => {
    const sessions = await getRecentSessions(db);
    expect(sessions).toEqual([]);
  });

  test("returns sessions ordered by started_at DESC", async () => {
    await insertSession("s1", "list-1", "2025-01-01T10:00:00Z");
    await insertSession("s2", "list-1", "2025-01-02T10:00:00Z");

    const sessions = await getRecentSessions(db);
    expect(sessions).toHaveLength(2);
    expect(sessions[0].sessionId).toBe("s2");
    expect(sessions[1].sessionId).toBe("s1");
  });

  test("filters by listId", async () => {
    await insertSession("s1", "list-1", "2025-01-01T10:00:00Z");
    await insertSession("s2", "list-2", "2025-01-02T10:00:00Z");

    const sessions = await getRecentSessions(db, "list-1");
    expect(sessions).toHaveLength(1);
    expect(sessions[0].sessionId).toBe("s1");
  });

  test("respects limit", async () => {
    for (let i = 0; i < 5; i++) {
      await insertSession(`s${i}`, "list-1", `2025-01-0${i + 1}T10:00:00Z`);
    }

    const sessions = await getRecentSessions(db, null, 3);
    expect(sessions).toHaveLength(3);
  });
});

// ─── getTopConfusionPairs ───

describe("getTopConfusionPairs", () => {
  test("returns empty when no confusion pairs", async () => {
    const pairs = await getTopConfusionPairs(db);
    expect(pairs).toEqual([]);
  });

  test("returns confusion pairs ordered by count DESC", async () => {
    const now = new Date().toISOString();
    await db.runAsync(
      `INSERT INTO confusion_pairs (id, entry_id_a, entry_id_b, confusion_type, confusion_count, last_confused_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ["cp1", 1001, 1002, "reading", 5, now, now],
    );
    await db.runAsync(
      `INSERT INTO confusion_pairs (id, entry_id_a, entry_id_b, confusion_type, confusion_count, last_confused_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ["cp2", 1003, 1004, "meaning", 10, now, now],
    );

    const pairs = await getTopConfusionPairs(db);
    expect(pairs).toHaveLength(2);
    expect(pairs[0].confusionCount).toBe(10);
    expect(pairs[1].confusionCount).toBe(5);
  });

  test("excludes soft-deleted pairs", async () => {
    const now = new Date().toISOString();
    await db.runAsync(
      `INSERT INTO confusion_pairs (id, entry_id_a, entry_id_b, confusion_type, confusion_count, last_confused_at, created_at, deleted_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ["cp1", 1001, 1002, "reading", 5, now, now, now],
    );

    const pairs = await getTopConfusionPairs(db);
    expect(pairs).toEqual([]);
  });
});

// ─── getCardStateDistribution ───

describe("getCardStateDistribution", () => {
  test("counts a word whose card was never answered as new", async () => {
    await createList("list-1", "Test List");
    for (let id = 1; id <= 20; id++) {
      await addListEntry("list-1", id);
      await addCard("list-1", id, { state: id <= 5 ? 2 : 0 });
    }
    expect(await getCardStateDistribution(db, "list-1")).toMatchObject({
      newCount: 15,
      review: 5,
      total: 20,
    });
  });

  test("returns all zeros for empty list", async () => {
    await createList("list-1", "Test List");

    const dist = await getCardStateDistribution(db, "list-1");
    expect(dist).toMatchObject({
      newCount: 0,
      learning: 0,
      review: 0,
      relearning: 0,
      total: 0,
    });
  });

  test("calculates distribution correctly", async () => {
    await createList("list-1", "Test List");
    // Add 5 list entries
    for (let i = 1; i <= 5; i++) {
      await addListEntry("list-1", i);
    }
    // Add SRS cards for 3 of them (include all NOT NULL columns)
    const now = new Date().toISOString();
    const srsInsert =
      "INSERT INTO srs_cards (id, list_id, entry_id, state, due, stability, difficulty, elapsed_days, scheduled_days, reps, lapses, front_mode, back_mode, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'kanji', 'english', ?, ?)";
    await db.runAsync(srsInsert, [
      generateId(),
      "list-1",
      1,
      1,
      now,
      1.0,
      5.0,
      0,
      1,
      1,
      0,
      now,
      now,
    ]); // learning
    await db.runAsync(srsInsert, [
      generateId(),
      "list-1",
      2,
      2,
      now,
      10.0,
      5.0,
      5,
      10,
      5,
      0,
      now,
      now,
    ]); // review
    await db.runAsync(srsInsert, [
      generateId(),
      "list-1",
      3,
      2,
      now,
      10.0,
      5.0,
      5,
      10,
      5,
      0,
      now,
      now,
    ]); // review

    const dist = await getCardStateDistribution(db, "list-1");
    expect(dist.total).toBe(5);
    expect(dist.newCount).toBe(2); // 5 entries - 3 with SRS cards
    expect(dist.learning).toBe(1);
    expect(dist.review).toBe(2);
    expect(dist.relearning).toBe(0);
  });

  test("uses simple stage counts for simple srs lists", async () => {
    await createList("list-1", "Test List");
    for (let i = 1; i <= 5; i++) {
      await addListEntry("list-1", i);
    }

    const now = new Date().toISOString();
    const srsInsert =
      "INSERT INTO srs_cards (id, list_id, entry_id, state, simple_stage, simple_n, simple_interval, due, stability, difficulty, elapsed_days, scheduled_days, reps, lapses, front_mode, back_mode, created_at, updated_at) VALUES (?, ?, ?, 0, ?, ?, ?, ?, 0, 0, 0, 0, 0, 0, 'kanji', 'english', ?, ?)";
    await db.runAsync(srsInsert, [generateId(), "list-1", 1, 0, 0, 1, now, now, now]);
    await db.runAsync(srsInsert, [generateId(), "list-1", 2, 0, 0, 1, now, now, now]);
    await db.runAsync(srsInsert, [generateId(), "list-1", 3, 1, 4, 6, now, now, now]);

    const dist = await getCardStateDistribution(db, "list-1", "simple_srs");
    expect(dist.total).toBe(5);
    expect(dist.newCount).toBe(2);
    expect(dist.learning).toBe(2);
    expect(dist.review).toBe(1);
    expect(dist.relearning).toBe(0);
  });

  test("uses study position for add-order lists", async () => {
    await createList("list-1", "Test List");
    for (let i = 1; i <= 5; i++) {
      await addListEntry("list-1", i);
    }
    await db.runAsync("UPDATE lists SET study_position = 3 WHERE id = ?", ["list-1"]);

    const dist = await getCardStateDistribution(db, "list-1", "add_order");
    expect(dist.total).toBe(5);
    expect(dist.newCount).toBe(2);
    expect(dist.learning).toBe(0);
    expect(dist.review).toBe(3);
    expect(dist.relearning).toBe(0);
  });
});

// ─── getTodaySummary ───

describe("getTodaySummary", () => {
  test("returns zero stats when no events today", async () => {
    const summary = await getTodaySummary(db);
    expect(summary).toMatchObject({
      reviews: 0,
      correct: 0,
      accuracy: 0,
      timeMs: 0,
      sessions: 0,
    });
  });

  test("counts today's events", async () => {
    const now = new Date().toISOString();
    await insertPracticeEvent(1001, true, now, { responseMs: 1000 });
    await insertPracticeEvent(1002, false, now, { responseMs: 2000 });

    const summary = await getTodaySummary(db, null, 0);
    expect(summary.reviews).toBe(2);
    expect(summary.correct).toBe(1);
    expect(summary.accuracy).toBeCloseTo(0.5, 5);
    expect(summary.timeMs).toBe(3000);
  });
});

// ─── getCurrentStreak ───

describe("an answer that took hours", () => {
  const HOUR = 3_600_000;

  test("counts as one minute at most, wherever time is shown", async () => {
    const now = new Date().toISOString();
    await insertPracticeEvent(1, true, now, { responseMs: 8 * HOUR, sessionId: "s", listId: "l" });
    await insertPracticeEvent(2, true, now, { responseMs: 5000, sessionId: "s", listId: "l" });
    await insertPracticeEvent(3, true, now, { sessionId: "s", listId: "l" });
    await insertSession("s", "l", now, { durationMs: 8 * HOUR, totalItems: 3, correctCount: 3 });

    expect((await getTodaySummary(db)).timeMs).toBe(65_000);
    expect(await getDailyActivity(db)).toMatchObject([{ timeMs: 65_000 }]);
    expect(await getRecentSessions(db)).toMatchObject([{ durationMs: 180_000 }]);
    expect(await getRecentSessions(db, "l")).toMatchObject([{ durationMs: 180_000 }]);
    const [session] = await getDaySessionsWithEvents(db, getLogicalToday(0));
    expect(session.durationMs).toBe(180_000);
    expect(session.entries.map((entry) => entry.avgResponseMs)).toEqual([60_000, 5000, null]);
  });
});

describe("getCurrentStreak", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  test("returns zero streak when no events", async () => {
    const streak = await getCurrentStreak(db);
    expect(streak).toMatchObject({ current: 0, longest: 0 });
  });

  test("single day of practice gives streak of 1", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2025-06-15T12:00:00Z"));

    await insertPracticeEvent(1001, true, "2025-06-15T10:00:00Z");

    const streak = await getCurrentStreak(db, null, 0);
    expect(streak.current).toBe(1);
    expect(streak.longest).toBe(1);
  });

  test("counts consecutive days including today", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2025-06-15T12:00:00Z"));

    await insertPracticeEvent(1001, true, "2025-06-13T12:00:00Z");
    await insertPracticeEvent(1001, true, "2025-06-14T12:00:00Z");
    await insertPracticeEvent(1001, true, "2025-06-15T12:00:00Z");

    const streak = await getCurrentStreak(db, null, 0);
    expect(streak.current).toBe(3);
    expect(streak.longest).toBe(3);
  });

  test("streak breaks on gap day", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2025-06-15T12:00:00Z"));

    await insertPracticeEvent(1001, true, "2025-06-11T12:00:00Z"); // 4 days ago
    await insertPracticeEvent(1001, true, "2025-06-12T12:00:00Z"); // 3 days ago
    // gap on 2025-06-13
    await insertPracticeEvent(1001, true, "2025-06-14T12:00:00Z"); // yesterday
    await insertPracticeEvent(1001, true, "2025-06-15T12:00:00Z"); // today

    const streak = await getCurrentStreak(db, null, 0);
    expect(streak.current).toBe(2);
    expect(streak.longest).toBe(2);
  });

  test("current streak is 0 when last activity was days ago", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2025-06-15T12:00:00Z"));

    await insertPracticeEvent(1001, true, "2025-06-01T12:00:00Z");
    await insertPracticeEvent(1001, true, "2025-06-02T12:00:00Z");
    await insertPracticeEvent(1001, true, "2025-06-03T12:00:00Z");

    const streak = await getCurrentStreak(db, null, 0);
    expect(streak.current).toBe(0);
    expect(streak.longest).toBe(3);
  });
});

// ─── getDayReviewEvents ───

describe("getDayReviewEvents", () => {
  test("returns events for a specific day", async () => {
    await insertPracticeEvent(1001, true, "2025-01-15T10:00:00Z", { practiceMode: "flashcard" });
    await insertPracticeEvent(1002, false, "2025-01-15T14:00:00Z", { practiceMode: "typing_game" });
    await insertPracticeEvent(1003, true, "2025-01-16T10:00:00Z");

    const events = await getDayReviewEvents(db, "2025-01-15");
    expect(events).toHaveLength(2);
    expect(events[0].entryId).toBe(1001);
    expect(events[1].entryId).toBe(1002);
  });

  test("returns empty for day with no events", async () => {
    const events = await getDayReviewEvents(db, "2025-01-15");
    expect(events).toEqual([]);
  });
});

// ─── buildConfusionClusters (pure function) ───

describe("a session over the reset hour", () => {
  const local = (day: number, hour: number, minute: number) =>
    new Date(2026, 4, day, hour, minute).toISOString();

  test("divides its time among the days by their answers", async () => {
    await insertSession("s", "list-1", local(10, 2, 50), { durationMs: 80_000, totalItems: 4 });
    await insertPracticeEvent(1, true, local(10, 2, 58), { listId: "list-1", sessionId: "s" });
    for (const minute of [1, 2, 3])
      await insertPracticeEvent(1, true, local(10, 3, minute), {
        listId: "list-1",
        sessionId: "s",
      });
    for (const listId of ["list-1", null]) {
      expect(await getDaySessionsWithEvents(db, "2026-05-09", listId, 3)).toMatchObject([
        { startedAt: local(10, 2, 50), durationMs: 20_000, totalItems: 1 },
      ]);
      // On this day it began with the first answer.
      expect(await getDaySessionsWithEvents(db, "2026-05-10", listId, 3)).toMatchObject([
        { startedAt: local(10, 3, 1), durationMs: 60_000, totalItems: 3 },
      ]);
    }
  });

  test("changes nothing for one within a day, also if some answers were not logged", async () => {
    await insertSession("s", "list-1", local(10, 12, 0), { durationMs: 80_000, totalItems: 4 });
    await insertPracticeEvent(1, true, local(10, 12, 1), { listId: "list-1", sessionId: "s" });
    expect(await getDaySessionsWithEvents(db, "2026-05-10", "list-1", 3)).toMatchObject([
      { startedAt: local(10, 12, 0), durationMs: 80_000 },
    ]);
  });
});

describe("buildConfusionClusters", () => {
  test("returns empty for no pairs", () => {
    const clusters = buildConfusionClusters([]);
    expect(clusters).toEqual([]);
  });

  test("groups connected pairs into clusters", () => {
    const clusters = buildConfusionClusters([
      {
        entryIdA: 1,
        entryIdB: 2,
        kanjiLiteralA: null,
        kanjiLiteralB: null,
        confusionType: "reading",
        confusionCount: 3,
        lastConfusedAt: "2025-01-01",
      },
      {
        entryIdA: 2,
        entryIdB: 3,
        kanjiLiteralA: null,
        kanjiLiteralB: null,
        confusionType: "reading",
        confusionCount: 2,
        lastConfusedAt: "2025-01-01",
      },
      {
        entryIdA: 10,
        entryIdB: 11,
        kanjiLiteralA: null,
        kanjiLiteralB: null,
        confusionType: "meaning",
        confusionCount: 1,
        lastConfusedAt: "2025-01-01",
      },
    ]);

    expect(clusters).toHaveLength(2);
    // Cluster with entries 1,2,3 has total 5
    const bigCluster = clusters.find((c) => c.totalConfusions === 5);
    expect(bigCluster).toBeTruthy();
    expect(bigCluster!.entries).toHaveLength(3);
    expect(bigCluster!.dominantType).toBe("reading");
  });

  test("sorts clusters by total confusions descending", () => {
    const clusters = buildConfusionClusters([
      {
        entryIdA: 1,
        entryIdB: 2,
        kanjiLiteralA: null,
        kanjiLiteralB: null,
        confusionType: "reading",
        confusionCount: 1,
        lastConfusedAt: "2025-01-01",
      },
      {
        entryIdA: 10,
        entryIdB: 11,
        kanjiLiteralA: null,
        kanjiLiteralB: null,
        confusionType: "meaning",
        confusionCount: 10,
        lastConfusedAt: "2025-01-01",
      },
    ]);

    expect(clusters[0].totalConfusions).toBe(10);
    expect(clusters[1].totalConfusions).toBe(1);
  });
});

describe("days that are known only from reviews", () => {
  const RESET_HOUR = 3;
  /** At this time by the device's clock. */
  const local = (time: string) => new Date(time).toISOString();
  beforeEach(async () => {
    vi.useFakeTimers({ now: new Date("2026-05-14T13:30:00"), toFake: ["Date"] });
    await createList("l", "L");
    await createList("other", "Other");
  });
  afterEach(() => void vi.useRealTimers());

  /** What each part of the statistics screen says of the days. */
  async function days(listId: string | null) {
    const activity = await getDailyActivity(db, listId, 90, RESET_HOUR);
    const { reviews, correct } = await getTodaySummary(db, listId, RESET_HOUR);
    const opened: [string, number][] = [];
    for (const { day } of activity) {
      const sessions = await getDaySessionsWithEvents(db, day, listId, RESET_HOUR);
      opened.push([day, sessions.reduce((sum, session) => sum + session.totalItems, 0)]);
    }
    expect(opened).toEqual(activity.map(({ day, reviews }) => [day, reviews]));
    expect(await getDaySessionsWithEvents(db, "2026-05-01", listId, RESET_HOUR)).toEqual([]);
    return {
      streak: await getCurrentStreak(db, listId, RESET_HOUR),
      days: activity.map((day) => `${day.day.slice(5)} ${day.correct}/${day.reviews}`),
      today: `${correct}/${reviews}`,
    };
  }

  test("count in the streak, the calendar and the day itself, from the reset hour on", async () => {
    const card = await addCard("l", 1);
    await insertPracticeEvent(1, true, local("2026-05-11T12:00:00"), { listId: "l" });
    await insertReviewLog(card, 1, local("2026-05-13T01:00:00")); // still the 12th
    await insertReviewLog(card, 3, local("2026-05-13T23:00:00"));
    await insertReviewLog(card, 4, local("2026-05-14T02:59:00")); // still the 13th
    await insertReviewLog(card, 3, local("2026-05-14T03:00:00"));
    const all = {
      streak: { current: 4, longest: 4 },
      days: ["05-11 1/1", "05-12 0/1", "05-13 2/2", "05-14 1/1"],
      today: "1/1",
    };
    expect(await days(null)).toEqual(all);
    expect(await days("l")).toEqual(all);
    expect(await days("other")).toEqual({
      streak: { current: 0, longest: 0 },
      days: [],
      today: "0/0",
    });
    const [session] = await getDaySessionsWithEvents(db, "2026-05-13", null, RESET_HOUR);
    expect(session).toMatchObject({ practiceMode: "flashcard", durationMs: null, correctCount: 2 });
    expect(session.entries).toMatchObject([{ entryId: 1, attempts: 2 }]);
  });

  test("count an answer once that is stored as a review and as an event", async () => {
    const card = await addCard("l", 1);
    const kanji = await addCard("l", 0, { kanjiLiteral: "水" });
    await answerFsrs(card, "l", 1, true, local("2026-05-14T10:00:00"));
    await answerFsrs(card, "l", 1, false, local("2026-05-13T10:00:00"));
    await insertReviewLog(kanji, 3, local("2026-05-14T10:00:00"));
    const all = {
      streak: { current: 2, longest: 2 },
      days: ["05-13 0/1", "05-14 2/2"],
      today: "2/2",
    };
    expect(await days(null)).toEqual(all);
    expect(await days("l")).toEqual(all);
  });

  test("stay when the list is deleted, as answers with an event do", async () => {
    const card = await addCard("l", 1);
    await insertReviewLog(card, 3, local("2026-05-13T10:00:00"));
    await insertPracticeEvent(2, true, local("2026-05-14T10:00:00"), { listId: "l" });
    const before = await days(null);
    expect(before.streak).toEqual({ current: 2, longest: 2 });
    expect(before.days).toEqual(["05-13 1/1", "05-14 1/1"]);
    for (const table of ["lists", "srs_cards"])
      await db.runAsync(`UPDATE ${table} SET deleted_at = '2026-05-14', updated_at = '2026-05-14'`);
    expect(await days(null)).toEqual(before);
  });
});
