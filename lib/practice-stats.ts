import { cardsIn, isWordIn, singleList } from "./list-scope";
import type { WrappedUserDb } from "@/db/user-db";
import type { FlashcardMode } from "@/db/types";
import { getDayLabel, getDayStartISO, getLogicalToday, shiftDay, sqlDayExpr } from "./day-boundary";

/**
 * One answer counts as this much practice at most: nobody was studying while a
 * card lay turned over for hours. See "Practice statistics" in docs/ARCHITECTURE.md.
 */
export const ANSWER_LIMIT_MS = 60_000;
const ANSWER_MS = `MIN(response_ms, ${ANSWER_LIMIT_MS})`;
/** Of a session, whose stored duration says how long its screen was open. */
const SESSION_MS = `MIN(duration_ms, total_items * ${ANSWER_LIMIT_MS})`;

/** An answer's event is stored right after its review, and no card returns sooner than in a minute. */
const EVENT_FOLLOWS_WITHIN = "+30 seconds";

/** A condition on the time of an answer, given the column that has it. */
interface Period {
  sql: (column: string) => string;
  args: unknown[];
}

const onDay = (day: string, resetHour: number): Period => ({
  // The range spares SQLite the time zone of all others. No zone is two days off.
  sql: (column) =>
    `${column} BETWEEN date(?, '-2 days') AND date(?, '+3 days') AND ${sqlDayExpr(column, resetHour)} = ?`,
  args: [day, day, day],
});

type AnswerColumns = Partial<Record<"list_id" | "entry_id" | "kanji_literal", unknown>>;

/** What to look for, as every answer of all lists counts if there is none. */
const ofList = (listId?: string | null): AnswerColumns => (listId ? { list_id: listId } : {});

/**
 * SQL for every answer, once each, that has these values. An FSRS answer is stored as a review
 * and as an event, but some have only the review: those from before March 2026, those to kanji
 * from before 29 December 2026, and those that came with an imported list.
 * With `removedToo` those to cards that were deleted since are among them.
 */
function answersWith(
  match: AnswerColumns,
  { period, removedToo = false }: { period?: Period; removedToo?: boolean } = {},
) {
  const where = Object.keys(match).map((column) => `${column} IS ?`);
  const ofEvent = [...where, ...(period ? [period.sql("reviewed_at")] : [])];
  const ofReview = [
    ...where.map((is) => `card.${is}`),
    ...(period ? [period.sql("review.reviewed_at")] : []),
    ...(removedToo ? [] : ["card.deleted_at IS NULL"]),
  ];
  // In another list the same answer may have its event, and so may a copy of the review.
  const sameList = "list_id" in match ? "AND +event.list_id IS card.list_id" : "";
  // The "+" keeps SQLite off the other indexes: by the time there are only a few to look at.
  const sql = `
    SELECT entry_id, kanji_literal, correct, reviewed_at, practice_mode, session_id, response_ms,
      typed_answer, assisted
    FROM practice_events WHERE ${ofEvent.join(" AND ") || "TRUE"}
    UNION ALL
    SELECT card.entry_id, card.kanji_literal, MAX(review.rating > 1), review.reviewed_at,
      'flashcard', NULL, NULL, NULL, 0
    FROM srs_cards card JOIN review_logs review ON review.card_id = card.id
    WHERE ${[...ofReview, "TRUE"].join(" AND ")}
      AND NOT EXISTS (
        SELECT 1 FROM practice_events event
        WHERE +event.entry_id = card.entry_id AND +event.kanji_literal IS card.kanji_literal
          ${sameList}
          AND event.reviewed_at BETWEEN review.reviewed_at
            AND strftime('%Y-%m-%dT%H:%M:%fZ', review.reviewed_at, '${EVENT_FOLLOWS_WITHIN}'))
    GROUP BY card.entry_id, card.kanji_literal, review.reviewed_at`;
  const args = [...Object.values(match), ...(period?.args ?? [])];
  return { sql, args: [...args, ...args] };
}

export interface LeechCard {
  entryId: number;
  kanjiLiteral: string | null;
  totalAttempts: number;
  correctCount: number;
  accuracy: number;
}

export async function getLeechCards(
  userDb: WrappedUserDb,
  listId: string,
  minAttempts: number = 10,
  maxAccuracy: number = 0.5,
): Promise<LeechCard[]> {
  const answers = answersWith({ list_id: listId });
  return userDb.getAllAsync<LeechCard>(
    `SELECT entry_id as entryId, kanji_literal as kanjiLiteral,
            COUNT(*) as totalAttempts,
            SUM(correct) as correctCount,
            CAST(SUM(correct) AS REAL) / COUNT(*) as accuracy
     FROM (${answers.sql})
     WHERE ${isWordIn()}
     GROUP BY entry_id, kanji_literal
     HAVING totalAttempts >= ? AND accuracy < ?
     ORDER BY accuracy ASC`,
    [...answers.args, listId, minAttempts, maxAccuracy],
  );
}

export async function getLapseBasedLeeches(
  userDb: WrappedUserDb,
  listId: string,
  minLapses: number = 8,
) {
  const inList = cardsIn(singleList(listId));
  return userDb.getAllAsync<{ entryId: number; kanjiLiteral: string | null; lapses: number }>(
    `SELECT entry_id as entryId, kanji_literal as kanjiLiteral, lapses
     FROM srs_cards WHERE ${inList.clause} AND lapses >= ? AND deleted_at IS NULL
     ORDER BY lapses DESC`,
    [...inList.args, minLapses],
  );
}

/** Of a word, or of a kanji, which has the entry id 0. */
export async function getEntryPracticeStats(
  userDb: WrappedUserDb,
  entryId: number,
  kanjiLiteral: string | null = null,
) {
  const answers = answersWith({ entry_id: entryId, kanji_literal: kanjiLiteral });
  const row = await userDb.getFirstAsync<{
    total: number;
    correct: number;
    accuracy: number;
    lastPracticed: string | null;
  }>(
    `SELECT COUNT(*) as total,
            SUM(correct) as correct,
            CASE WHEN COUNT(*) > 0 THEN CAST(SUM(correct) AS REAL) / COUNT(*) ELSE 0 END as accuracy,
            MAX(reviewed_at) as lastPracticed
     FROM (${answers.sql})`,
    answers.args,
  );
  return row ?? { total: 0, correct: 0, accuracy: 0, lastPracticed: null };
}

// ─── Daily Activity (for heatmap) ───

export interface DailyActivity {
  day: string;
  reviews: number;
  correct: number;
  timeMs: number;
}

export async function getDailyActivity(
  userDb: WrappedUserDb,
  listId?: string | null,
  days: number = 90,
  resetHour: number = 0,
): Promise<DailyActivity[]> {
  const first = shiftDay(getLogicalToday(resetHour), -days);
  const answers = answersWith(ofList(listId), {
    period: { sql: (column) => `${column} >= ?`, args: [getDayStartISO(first, resetHour)] },
    removedToo: true,
  });
  return userDb.getAllAsync<DailyActivity>(
    `SELECT ${sqlDayExpr("reviewed_at", resetHour)} as day, COUNT(*) as reviews,
            SUM(correct) as correct, COALESCE(SUM(${ANSWER_MS}), 0) as timeMs
     FROM (${answers.sql})
     GROUP BY day ORDER BY day`,
    answers.args,
  );
}

// ─── Recent Sessions ───

export interface SessionSummary {
  sessionId: string;
  listId: string | null;
  practiceMode: string;
  startedAt: string;
  durationMs: number;
  totalItems: number;
  correctCount: number;
}

export async function getRecentSessions(
  userDb: WrappedUserDb,
  listId?: string | null,
  limit: number = 20,
  _resetHour: number = 0,
): Promise<SessionSummary[]> {
  if (listId) {
    return userDb.getAllAsync<SessionSummary>(
      `SELECT session_id as sessionId, list_id as listId, practice_mode as practiceMode,
              started_at as startedAt, ${SESSION_MS} as durationMs, total_items as totalItems,
              correct_count as correctCount
       FROM practice_sessions WHERE list_id = ? ORDER BY started_at DESC LIMIT ?`,
      [listId, limit],
    );
  }
  return userDb.getAllAsync<SessionSummary>(
    `SELECT session_id as sessionId, list_id as listId, practice_mode as practiceMode,
            started_at as startedAt, ${SESSION_MS} as durationMs, total_items as totalItems,
            correct_count as correctCount
     FROM practice_sessions ORDER BY started_at DESC LIMIT ?`,
    [limit],
  );
}

// ─── Top Confusion Pairs ───

export interface ConfusionPairResult {
  entryIdA: number;
  entryIdB: number;
  kanjiLiteralA: string | null;
  kanjiLiteralB: string | null;
  confusionType: string;
  confusionCount: number;
  lastConfusedAt: string;
}

export async function getTopConfusionPairs(
  userDb: WrappedUserDb,
  listId?: string | null,
  limit: number = 10,
): Promise<ConfusionPairResult[]> {
  if (listId) {
    return userDb.getAllAsync<ConfusionPairResult>(
      `SELECT cp.entry_id_a as entryIdA, cp.entry_id_b as entryIdB,
              cp.kanji_literal_a as kanjiLiteralA, cp.kanji_literal_b as kanjiLiteralB,
              cp.confusion_type as confusionType, cp.confusion_count as confusionCount,
              cp.last_confused_at as lastConfusedAt
       FROM confusion_pairs cp
       WHERE cp.deleted_at IS NULL AND (${isWordIn("cp.entry_id_a", "cp.kanji_literal_a")}
          OR ${isWordIn("cp.entry_id_b", "cp.kanji_literal_b")})
       ORDER BY cp.confusion_count DESC LIMIT ?`,
      [listId, listId, limit],
    );
  }
  return userDb.getAllAsync<ConfusionPairResult>(
    `SELECT entry_id_a as entryIdA, entry_id_b as entryIdB,
            kanji_literal_a as kanjiLiteralA, kanji_literal_b as kanjiLiteralB,
            confusion_type as confusionType, confusion_count as confusionCount,
            last_confused_at as lastConfusedAt
     FROM confusion_pairs WHERE deleted_at IS NULL ORDER BY confusion_count DESC LIMIT ?`,
    [limit],
  );
}

// ─── Card State Distribution ───

export interface CardDistribution {
  newCount: number;
  learning: number;
  review: number;
  relearning: number;
  total: number;
}

export async function getCardStateDistribution(
  userDb: WrappedUserDb,
  listId: string,
  flashcardMode: FlashcardMode = "srs",
): Promise<CardDistribution> {
  const totalEntries = await userDb.getFirstAsync<{ cnt: number }>(
    `SELECT COUNT(*) as cnt FROM list_entries WHERE list_id = ? AND deleted_at IS NULL`,
    [listId],
  );
  const total = totalEntries?.cnt ?? 0;

  if (flashcardMode === "add_order") {
    const listRow = await userDb.getFirstAsync<{ studyPosition: number }>(
      `SELECT study_position as studyPosition FROM lists WHERE id = ? AND deleted_at IS NULL`,
      [listId],
    );
    const learned = Math.min(Math.max(listRow?.studyPosition ?? 0, 0), total);
    return {
      newCount: Math.max(0, total - learned),
      learning: 0,
      review: learned,
      relearning: 0,
      total,
    };
  }

  const inList = cardsIn(singleList(listId));
  if (flashcardMode === "simple_srs") {
    const rows = await userDb.getAllAsync<{ simpleStage: number | null; cnt: number }>(
      `SELECT simple_stage as simpleStage, COUNT(*) as cnt
       FROM srs_cards
       WHERE ${inList.clause} AND deleted_at IS NULL AND simple_stage IS NOT NULL
       GROUP BY simple_stage`,
      inList.args,
    );
    const stageMap = new Map(rows.map((r) => [r.simpleStage ?? -1, r.cnt]));
    const stagedTotal = rows.reduce((sum, r) => sum + r.cnt, 0);
    return {
      newCount: Math.max(0, total - stagedTotal),
      learning: stageMap.get(0) ?? 0,
      review: stageMap.get(1) ?? 0,
      relearning: 0,
      total,
    };
  }

  // FSRS srs_cards.state: 0=new, 1=learning, 2=review, 3=relearning
  const rows = await userDb.getAllAsync<{ state: number; cnt: number }>(
    `SELECT state, COUNT(*) as cnt FROM srs_cards WHERE ${inList.clause} AND deleted_at IS NULL GROUP BY state`,
    inList.args,
  );
  const stateMap = new Map(rows.map((r) => [r.state, r.cnt]));
  // Opening a session gives every word a card, so one in state 0 is as new as a word without.
  const begun = rows.reduce((sum, r) => sum + (r.state === 0 ? 0 : r.cnt), 0);
  return {
    newCount: Math.max(0, total - begun),
    learning: stateMap.get(1) ?? 0,
    review: stateMap.get(2) ?? 0,
    relearning: stateMap.get(3) ?? 0,
    total,
  };
}

// ─── Today's Summary ───

export interface TodaySummary {
  reviews: number;
  correct: number;
  accuracy: number;
  timeMs: number;
  sessions: number;
}

export async function getTodaySummary(
  userDb: WrappedUserDb,
  listId?: string | null,
  resetHour: number = 0,
): Promise<TodaySummary> {
  const listFilter = listId ? "AND list_id = ?" : "";
  const today = getLogicalToday(resetHour);
  const answers = answersWith(ofList(listId), {
    period: onDay(today, resetHour),
    removedToo: true,
  });
  const dayExprStarted = sqlDayExpr("started_at", resetHour);
  const params = listId ? [today, listId] : [today];

  const events = await userDb.getFirstAsync<{ reviews: number; correct: number; timeMs: number }>(
    `SELECT COUNT(*) as reviews, COALESCE(SUM(correct), 0) as correct,
            COALESCE(SUM(${ANSWER_MS}), 0) as timeMs
     FROM (${answers.sql})`,
    answers.args,
  );

  const sess = await userDb.getFirstAsync<{ sessions: number }>(
    `SELECT COUNT(*) as sessions FROM practice_sessions
     WHERE ${dayExprStarted} = ? ${listFilter}`,
    params,
  );

  const reviews = events?.reviews ?? 0;
  const correct = events?.correct ?? 0;
  return {
    reviews,
    correct,
    accuracy: reviews > 0 ? correct / reviews : 0,
    timeMs: events?.timeMs ?? 0,
    sessions: sess?.sessions ?? 0,
  };
}

// ─── Streak ───

export interface StreakInfo {
  current: number;
  longest: number;
}

export async function getCurrentStreak(
  userDb: WrappedUserDb,
  listId?: string | null,
  resetHour: number = 0,
): Promise<StreakInfo> {
  const day = sqlDayExpr("reviewed_at", resetHour);
  // Many answers have both, which is of no matter here. Those with only a review are in
  // `answersWith`.
  const days = await userDb.getAllAsync<{ day: string }>(
    `SELECT ${day} as day FROM practice_events ${listId ? "WHERE list_id = ?" : ""}
     UNION SELECT ${day} FROM review_logs
       WHERE card_id IN (SELECT id FROM srs_cards ${listId ? "WHERE list_id = ?" : ""})
     ORDER BY day DESC`,
    listId ? [listId, listId] : [],
  );

  if (days.length === 0) return { current: 0, longest: 0 };

  const todayStr = getLogicalToday(resetHour);
  const yesterdayStr = shiftDay(todayStr, -1);

  // If neither today nor yesterday has activity, current streak is 0
  const firstDay = days[0]?.day;
  const hasRecentActivity = firstDay === todayStr || firstDay === yesterdayStr;

  // Walk all days to find streaks — compare YYYY-MM-DD strings directly
  let current = 0;
  let longest = 0;
  let streak = 1;
  for (let i = 1; i < days.length; i++) {
    if (shiftDay(days[i - 1].day, -1) === days[i].day) {
      streak++;
    } else {
      if (current === 0 && hasRecentActivity) current = streak;
      longest = Math.max(longest, streak);
      streak = 1;
    }
  }
  if (current === 0 && hasRecentActivity) current = streak;
  longest = Math.max(longest, streak);

  if (!hasRecentActivity) current = 0;
  return { current, longest };
}

// ─── Day Review Events ───

export interface DayReviewEvent {
  entryId: number;
  kanjiLiteral: string | null;
  sessionId: string | null;
  practiceMode: string;
  correct: number;
  assisted: number;
  responseMs: number | null;
  typedAnswer: string | null;
  reviewedAt: string;
}

export async function getDayReviewEvents(
  userDb: WrappedUserDb,
  day: string,
  listId?: string | null,
  resetHour: number = 0,
): Promise<DayReviewEvent[]> {
  const answers = answersWith(ofList(listId), {
    period: onDay(day, resetHour),
    removedToo: true,
  });
  return userDb.getAllAsync<DayReviewEvent>(
    `SELECT entry_id as entryId, kanji_literal as kanjiLiteral,
            session_id as sessionId, practice_mode as practiceMode,
            correct, COALESCE(assisted, 0) as assisted,
            ${ANSWER_MS} as responseMs, typed_answer as typedAnswer,
            reviewed_at as reviewedAt
     FROM (${answers.sql})
     ORDER BY reviewed_at ASC`,
    answers.args,
  );
}

// ─── Day Sessions With Grouped Entries ───

export interface DayEntryResult {
  entryId: number;
  kanjiLiteral: string | null;
  attempts: number;
  correctCount: number;
  assisted: boolean;
  avgResponseMs: number | null;
  lastTypedAnswer: string | null;
  correct: boolean;
}

export interface DaySessionDetail {
  sessionId: string | null;
  practiceMode: string;
  startedAt: string | null;
  durationMs: number | null;
  totalItems: number;
  correctCount: number;
  entries: DayEntryResult[];
}

export async function getDaySessionsWithEvents(
  userDb: WrappedUserDb,
  day: string,
  listId?: string | null,
  resetHour: number = 0,
): Promise<DaySessionDetail[]> {
  const events = await getDayReviewEvents(userDb, day, listId, resetHour);
  if (events.length === 0) return [];

  // Not by day: a session begun before the reset hour has answers on two of them.
  const listFilter = listId ? "AND list_id = ?" : "";
  const ofThese = `session_id IN (SELECT value FROM json_each(?)) ${listFilter}`;
  const args = [
    JSON.stringify([...new Set(events.map((e) => e.sessionId).filter((id) => id != null))]),
    ...(listId ? [listId] : []),
  ];
  const sessionRows = await userDb.getAllAsync<SessionSummary>(
    `SELECT session_id as sessionId, list_id as listId, practice_mode as practiceMode,
            started_at as startedAt, ${SESSION_MS} as durationMs, total_items as totalItems,
            correct_count as correctCount
     FROM practice_sessions WHERE ${ofThese} ORDER BY started_at ASC`,
    args,
  );
  const answerCounts = await userDb.getAllAsync<{ sessionId: string; answers: number }>(
    `SELECT session_id as sessionId, COUNT(*) as answers
     FROM practice_events WHERE ${ofThese} GROUP BY session_id`,
    args,
  );
  const sessionMap = new Map(sessionRows.map((s) => [s.sessionId, s]));
  const answersIn = new Map(answerCounts.map((row) => [row.sessionId, row.answers]));

  // Group events by session_id
  const eventsBySession = new Map<string, DayReviewEvent[]>();
  for (const ev of events) {
    const key = ev.sessionId ?? "__ungrouped__";
    if (!eventsBySession.has(key)) eventsBySession.set(key, []);
    eventsBySession.get(key)!.push(ev);
  }

  const results: DaySessionDetail[] = [];

  for (const [sessKey, sessEvents] of eventsBySession) {
    const sessInfo = sessKey !== "__ungrouped__" ? sessionMap.get(sessKey) : undefined;

    // Aggregate per-entry
    const entryMap = new Map<string, { events: DayReviewEvent[] }>();
    for (const ev of sessEvents) {
      const eKey = ev.kanjiLiteral ? `k:${ev.kanjiLiteral}` : `e:${ev.entryId}`;
      if (!entryMap.has(eKey)) entryMap.set(eKey, { events: [] });
      entryMap.get(eKey)!.events.push(ev);
    }

    const entries: DayEntryResult[] = [];
    for (const { events: evs } of entryMap.values()) {
      const first = evs[0];
      const attempts = evs.length;
      const correctCount = evs.filter((e) => e.correct).length;
      const responseTimes = evs.map((e) => e.responseMs).filter((ms): ms is number => ms != null);
      const avgResponseMs =
        responseTimes.length > 0
          ? Math.round(responseTimes.reduce((a, b) => a + b, 0) / responseTimes.length)
          : null;
      const failedEvs = evs.filter((e) => !e.correct && e.typedAnswer);
      const lastTypedAnswer =
        failedEvs.length > 0 ? failedEvs[failedEvs.length - 1].typedAnswer : null;

      const wasAssisted = evs.some((e) => e.assisted);

      entries.push({
        entryId: first.entryId,
        kanjiLiteral: first.kanjiLiteral,
        attempts,
        correctCount,
        assisted: wasAssisted,
        avgResponseMs,
        lastTypedAnswer,
        correct: correctCount === attempts,
      });
    }

    const totalCorrect = sessEvents.filter((e) => e.correct).length;
    const isBegunHere = sessInfo && getDayLabel(new Date(sessInfo.startedAt), resetHour) === day;
    /** How much of the session's time falls on this day, by its answers. */
    const share = sessEvents.length / (answersIn.get(sessKey) ?? sessEvents.length);

    results.push({
      sessionId: sessKey === "__ungrouped__" ? null : sessKey,
      practiceMode: sessInfo?.practiceMode ?? sessEvents[0]?.practiceMode ?? "flashcard",
      startedAt: isBegunHere ? sessInfo.startedAt : sessEvents[0].reviewedAt,
      durationMs: sessInfo ? Math.round(sessInfo.durationMs * share) : null,
      totalItems: sessEvents.length,
      correctCount: totalCorrect,
      entries,
    });
  }

  // Sort by startedAt descending (most recent first)
  results.sort((a, b) => {
    if (!a.startedAt) return 1;
    if (!b.startedAt) return -1;
    return b.startedAt.localeCompare(a.startedAt);
  });

  return results;
}

// ─── Temporal Confusion Events ───

export interface ConfusionEventResult {
  entryIdA: number;
  kanjiLiteralA: string | null;
  entryIdB: number;
  kanjiLiteralB: string | null;
  confusionType: string;
  listId: string | null;
  practiceMode: string | null;
  confusedAt: string;
}

export async function getConfusionEventsForDay(
  userDb: WrappedUserDb,
  day: string,
  listId?: string | null,
  resetHour: number = 0,
): Promise<ConfusionEventResult[]> {
  const dayExpr = sqlDayExpr("confused_at", resetHour);
  const listFilter = listId ? "AND list_id = ?" : "";
  const params: any[] = [day, ...(listId ? [listId] : [])];
  return userDb.getAllAsync<ConfusionEventResult>(
    `SELECT entry_id_a as entryIdA, kanji_literal_a as kanjiLiteralA,
            entry_id_b as entryIdB, kanji_literal_b as kanjiLiteralB,
            confusion_type as confusionType, list_id as listId,
            practice_mode as practiceMode, confused_at as confusedAt
     FROM confusion_events
     WHERE ${dayExpr} = ? ${listFilter}
     ORDER BY confused_at ASC`,
    params,
  );
}

export async function buildDayConfusionClusters(
  userDb: WrappedUserDb,
  day: string,
  listId?: string | null,
  resetHour: number = 0,
): Promise<ConfusionCluster[]> {
  const events = await getConfusionEventsForDay(userDb, day, listId, resetHour);
  if (events.length === 0) return [];

  // Deduplicate events into pair-like structures for buildConfusionClusters
  const pairMap = new Map<string, ConfusionPairResult>();
  for (const ev of events) {
    const key = `${ev.entryIdA}:${ev.kanjiLiteralA}:${ev.entryIdB}:${ev.kanjiLiteralB}:${ev.confusionType}`;
    const existing = pairMap.get(key);
    if (existing) {
      existing.confusionCount++;
      existing.lastConfusedAt = ev.confusedAt;
    } else {
      pairMap.set(key, {
        entryIdA: ev.entryIdA,
        entryIdB: ev.entryIdB,
        kanjiLiteralA: ev.kanjiLiteralA,
        kanjiLiteralB: ev.kanjiLiteralB,
        confusionType: ev.confusionType,
        confusionCount: 1,
        lastConfusedAt: ev.confusedAt,
      });
    }
  }

  return buildConfusionClusters([...pairMap.values()]);
}

// ─── Confusion Clusters (Union-Find) ───

export interface ConfusionCluster {
  entries: { entryId: number; kanjiLiteral: string | null }[];
  pairs: ConfusionPairResult[];
  totalConfusions: number;
  dominantType: string;
}

export function buildConfusionClusters(pairs: ConfusionPairResult[]): ConfusionCluster[] {
  if (pairs.length === 0) return [];

  const parent = new Map<string, string>();

  function key(entryId: number, kanjiLiteral: string | null): string {
    return kanjiLiteral ? `k:${kanjiLiteral}` : `e:${entryId}`;
  }

  function find(x: string): string {
    if (!parent.has(x)) parent.set(x, x);
    if (parent.get(x) !== x) parent.set(x, find(parent.get(x)!));
    return parent.get(x)!;
  }

  function union(a: string, b: string) {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(ra, rb);
  }

  function parseKey(k: string): { entryId: number; kanjiLiteral: string | null } {
    if (k.startsWith("k:")) return { entryId: 0, kanjiLiteral: k.slice(2) };
    return { entryId: parseInt(k.slice(2), 10), kanjiLiteral: null };
  }

  // Build unions
  for (const pair of pairs) {
    const ka = key(pair.entryIdA, pair.kanjiLiteralA);
    const kb = key(pair.entryIdB, pair.kanjiLiteralB);
    union(ka, kb);
  }

  // Group by root
  const clusterMap = new Map<
    string,
    {
      entries: Set<string>;
      pairs: ConfusionPairResult[];
      total: number;
      types: Map<string, number>;
    }
  >();

  for (const pair of pairs) {
    const ka = key(pair.entryIdA, pair.kanjiLiteralA);
    const kb = key(pair.entryIdB, pair.kanjiLiteralB);
    const root = find(ka);
    if (!clusterMap.has(root)) {
      clusterMap.set(root, { entries: new Set(), pairs: [], total: 0, types: new Map() });
    }
    const cluster = clusterMap.get(root)!;
    cluster.entries.add(ka);
    cluster.entries.add(kb);
    cluster.pairs.push(pair);
    cluster.total += pair.confusionCount;
    cluster.types.set(
      pair.confusionType,
      (cluster.types.get(pair.confusionType) ?? 0) + pair.confusionCount,
    );
  }

  // Convert and sort
  return [...clusterMap.values()]
    .map((c) => {
      // Find dominant type
      let maxCount = 0;
      let dominantType = "visual_kanji";
      for (const [type, count] of c.types) {
        if (count > maxCount) {
          maxCount = count;
          dominantType = type;
        }
      }
      return {
        entries: [...c.entries].map(parseKey),
        pairs: c.pairs.sort((a, b) => b.confusionCount - a.confusionCount),
        totalConfusions: c.total,
        dominantType,
      };
    })
    .sort((a, b) => b.totalConfusions - a.totalConfusions);
}

/**
 * Short name for a practice mode, for the chips in the stats and day-review
 * screens. Lives here rather than beside the PracticeMode union, which sits in a
 * module that value-imports drizzle — a label has no business pulling the DB
 * layer into a component's bundle.
 */
export function practiceModeLabel(mode: string): string {
  switch (mode) {
    case "typing_game":
      return "Typing";
    case "context_game":
      return "In Context";
    case "fill_blank_game":
      return "Fill Blank";
    case "flashcard":
      return "Flashcard";
    case "typing_flashcard":
      return "Type Flash";
    case "voice":
      return "Voice";
    case "rtk_recognise":
      return "RTK Recognise";
    case "rtk_identify":
      return "RTK Identify";
    case "rtk_assemble":
      return "RTK Assemble";
    case "rtk_write":
      return "RTK Write";
    case "rtk_cloze":
      return "RTK Cloze";
    default:
      return mode;
  }
}
