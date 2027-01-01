import { answersOf, cardsIn, EVERY_LIST, isWordIn, singleList } from "./list-scope";
import { readOrderProgress } from "./study-place";
import { getUserDrizzle } from "@/db/drizzle";
import type { WrappedUserDb } from "@/db/user-db";
import type { FlashcardMode } from "@/db/types";
import {
  aroundDay,
  dayNumber,
  getDayShift,
  getDayStartISO,
  getLogicalToday,
  shiftDay,
  sqlAnswerDay,
  sqlDayExpr,
} from "./day-boundary";
import {
  ANSWER_LIMIT_MS,
  ANSWER_MS,
  type DayElsewhere,
  getDaysElsewhere,
  getStreakDaysElsewhere,
  IS_HELPED,
  isReplaced,
  sumOfDays,
} from "./session-days";
import { measureStreakWithOld, type StreakInfo } from "./streak";

export type { StreakInfo };

export { ANSWER_LIMIT_MS };
/**
 * Of a session, whose stored duration says how long its screen was open. `answers` are those on this
 * device. Without them nothing tells how many there were if all were after help.
 */
function timeOf({ durationMs, totalItems }: SessionSummary, answers = 0): number {
  const given = Math.max(totalItems, answers);
  return Math.max(0, given > 0 ? Math.min(durationMs, given * ANSWER_LIMIT_MS) : durationMs);
}

/** Of the answers that say what the learner knows. Null without any. */
export function accuracyOf({
  answers,
  helped,
  correct,
}: {
  answers: number;
  helped: number;
  correct: number;
}): number | null {
  return answers > helped ? correct / (answers - helped) : null;
}

/** An answer's event is stored right after its review, and no card returns sooner than in a minute. */
const EVENT_FOLLOWS_WITHIN = "+30 seconds";

/**
 * SQL for every answer, once each, that has these values. An FSRS answer is stored as a review
 * and as an event, but some have only the review: those from before March 2026, those to kanji
 * from before 29 December 2026, and those that came with an imported list.
 *
 * `words` narrows them to those a query finds, as entry_id and kanji_literal or ''. Much quicker
 * than to choose among all answers afterwards.
 */
export function answersWith(
  match: { list_id: string } | { entry_id: number; kanji_literal: string | null },
  words?: { sql: string; args: unknown[] },
) {
  const ofList = "list_id" in match ? answersOf(match.list_id) : null;
  const where = ofList ? [ofList.clause] : Object.keys(match).map((column) => `${column} IS ?`);
  // In another list the same answer may have its event, and so may a copy of the review.
  const sameList = ofList ? "AND +event.list_id IS card.list_id" : "";
  const among = (table: string) =>
    words ? `AND (${table}.entry_id, COALESCE(${table}.kanji_literal, '')) IN (${words.sql})` : "";
  // The "+" keeps SQLite off the other indexes: by the time there are only a few to look at.
  const sql = `
    SELECT entry_id, kanji_literal, correct, ${IS_HELPED} AS helped, reviewed_at
    FROM practice_events
    WHERE ${where.join(" AND ")} ${among("practice_events")}
    UNION ALL
    SELECT card.entry_id, card.kanji_literal, MAX(review.rating > 1), 0, review.reviewed_at
    FROM srs_cards card JOIN review_logs review ON review.card_id = card.id
    WHERE card.deleted_at IS NULL AND ${where.map((is) => `card.${is}`).join(" AND ")}
      ${among("card")}
      AND NOT EXISTS (
        SELECT 1 FROM practice_events event
        WHERE +event.entry_id = card.entry_id AND +event.kanji_literal IS card.kanji_literal
          ${sameList}
          AND event.reviewed_at BETWEEN review.reviewed_at
            AND strftime('%Y-%m-%dT%H:%M:%fZ', review.reviewed_at, '${EVENT_FOLLOWS_WITHIN}'))
    GROUP BY card.entry_id, card.kanji_literal, review.reviewed_at`;
  const values = [...(ofList?.args ?? Object.values(match)), ...(words?.args ?? [])];
  return { sql, args: [...values, ...values] };
}

export interface LeechCard {
  entryId: number;
  kanjiLiteral: string | null;
  totalAttempts: number;
  correctCount: number;
  accuracy: number;
}

/**
 * The few words of a list that were wrong often enough to be leeches, as JSON. An answer counts
 * here as a review and as an event, so some are among them that are none, but none is missing.
 */
async function findMaybeLeeches(
  userDb: WrappedUserDb,
  listId: string,
  minAttempts: number,
  maxAccuracy: number,
): Promise<string> {
  const { clause, args } = answersOf(listId);
  const rows = await userDb.getAllAsync<{ entry_id: number; kanji_literal: string | null }>(
    `SELECT entry_id, kanji_literal FROM (
       SELECT entry_id, kanji_literal, COUNT(*) AS given, SUM(correct = 0) AS wrong
       FROM practice_events WHERE ${clause} AND NOT ${IS_HELPED} GROUP BY 1, 2
       UNION ALL
       SELECT card.entry_id, card.kanji_literal, 0, SUM(review.rating <= 1)
       FROM srs_cards card JOIN review_logs review ON review.card_id = card.id
       WHERE card.deleted_at IS NULL AND card.${clause} GROUP BY card.id)
     GROUP BY entry_id, kanji_literal HAVING SUM(wrong) >= ? * MAX(?, SUM(given))`,
    [...args, ...args, 1 - maxAccuracy, minAttempts],
  );
  return JSON.stringify(rows.map((word) => [word.entry_id, word.kanji_literal ?? ""]));
}

export async function getLeechCards(
  userDb: WrappedUserDb,
  listId: string,
  minAttempts: number = 10,
  maxAccuracy: number = 0.5,
): Promise<LeechCard[]> {
  const words = await findMaybeLeeches(userDb, listId, minAttempts, maxAccuracy);
  // To find out which answers are there twice takes long, so only for these.
  const answers = answersWith(
    { list_id: listId },
    {
      sql: "SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]') FROM json_each(?)",
      args: [words],
    },
  );
  return userDb.getAllAsync<LeechCard>(
    `SELECT entry_id as entryId, kanji_literal as kanjiLiteral,
            COUNT(*) as totalAttempts,
            SUM(correct) as correctCount,
            CAST(SUM(correct) AS REAL) / COUNT(*) as accuracy
     FROM (${answers.sql})
     WHERE ${isWordIn()} AND NOT helped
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
            SUM(correct AND NOT helped) as correct,
            COALESCE(CAST(SUM(correct AND NOT helped) AS REAL) / NULLIF(SUM(NOT helped), 0), 0) as accuracy,
            MAX(reviewed_at) as lastPracticed
     FROM (${answers.sql})`,
    [...answers.args],
  );
  return row ?? { total: 0, correct: 0, accuracy: 0, lastPracticed: null };
}

// ─── Daily Activity (for heatmap) ───

export interface DailyActivity {
  day: string;
  reviews: number;
  /** Without help. */
  correct: number;
  /** Right after help. */
  helped: number;
  timeMs: number;
}

export async function getDailyActivity(
  userDb: WrappedUserDb,
  listId?: string | null,
  days: number = 90,
  resetHour: number = 0,
): Promise<DailyActivity[]> {
  const dayExpr = sqlAnswerDay("reviewed_at", resetHour);
  const answers = answersOf(listId);
  const here = await userDb.getAllAsync<DailyActivity>(
    `SELECT ${dayExpr} as day, COUNT(*) as reviews,
            SUM(correct AND NOT ${IS_HELPED}) as correct, SUM(${IS_HELPED}) as helped,
            COALESCE(SUM(${ANSWER_MS}), 0) as timeMs
     FROM practice_events
     WHERE reviewed_at >= date('now', '-${resetHour} hours', '-' || ? || ' days') AND ${answers.clause}
     GROUP BY day ORDER BY day`,
    [days, ...answers.args],
  );
  const since = shiftDay(getLogicalToday(resetHour), -days);
  const elsewhere = await getDaysElsewhere(userDb, listId, resetHour, since);
  return addUp([...here, ...elsewhere.filter(({ answers }) => answers > 0).map(asActivity)]);
}

const asActivity = ({ day, answers, correct, helped, timeMs }: DayElsewhere): DailyActivity => ({
  ...{ day, reviews: answers, correct, helped, timeMs },
});

/** One for each day, in their order. */
function addUp(parts: DailyActivity[]): DailyActivity[] {
  const byDay = new Map<string, DailyActivity>();
  for (const part of parts) {
    const sum = byDay.get(part.day);
    if (!sum) byDay.set(part.day, { ...part });
    else
      for (const key of ["reviews", "correct", "helped", "timeMs"] as const) sum[key] += part[key];
  }
  return [...byDay.values()].sort((a, b) => a.day.localeCompare(b.day));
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
  const answers = answersOf(listId);
  const sessions = await userDb.getAllAsync<SessionSummary & { days: string | null }>(
    `SELECT session_id as sessionId, list_id as listId, practice_mode as practiceMode,
            started_at as startedAt, duration_ms as durationMs, total_items as totalItems,
            correct_count as correctCount, days
     FROM practice_sessions WHERE ${answers.clause} AND NOT ${isReplaced()}
     ORDER BY started_at DESC LIMIT ?`,
    [...answers.args, limit],
  );
  if (sessions.length === 0) return sessions;

  // Until January 2027 a summary counted answers after help as if they had been wrong.
  const rows = await userDb.getAllAsync<Omit<DailyActivity, "day"> & { sessionId: string }>(
    `SELECT session_id as sessionId, COUNT(*) as reviews,
            SUM(correct AND NOT ${IS_HELPED}) as correct, SUM(${IS_HELPED}) as helped
     FROM practice_events WHERE session_id IN (SELECT value FROM json_each(?))
     GROUP BY session_id`,
    [JSON.stringify(sessions.map((s) => s.sessionId))],
  );
  const answersIn = new Map(rows.map((row) => [row.sessionId, row]));
  const none = { reviews: 0, correct: 0, helped: 0 };
  return sessions.map(({ days, ...session }) => {
    const { reviews, correct, helped } = answersIn.get(session.sessionId) ?? none;
    // One that went on after its summary has another, whose own numbers are only of the rest.
    const all = sumOfDays(days);
    if (all) {
      const counted = {
        ...session,
        totalItems: all.answers - all.helped,
        correctCount: all.correct,
      };
      return { ...counted, durationMs: timeOf(counted, all.answers) };
    }
    return {
      ...session,
      ...(helped > 0 && { totalItems: reviews - helped, correctCount: correct }),
      durationMs: timeOf(session, reviews),
    };
  });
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
  // A pair does not say where it was mixed up, but each time does. Its count can be another
  // device's, so it is at least that of the times here.
  return userDb.getAllAsync<ConfusionPairResult>(
    `SELECT entry_id_a as entryIdA, entry_id_b as entryIdB,
            kanji_literal_a as kanjiLiteralA, kanji_literal_b as kanjiLiteralB,
            confusion_type as confusionType,
            CASE WHEN left_out > 0 THEN MAX(confusion_count - left_out, counted)
              ELSE confusion_count END as confusionCount,
            last_confused_at as lastConfusedAt
     FROM confusion_pairs LEFT JOIN (
       SELECT entry_id_a as a, entry_id_b as b, kanji_literal_a as kanji_a,
              kanji_literal_b as kanji_b, confusion_type as type,
              SUM(${answersOf().clause}) as counted, SUM(NOT (${answersOf().clause})) as left_out
       FROM confusion_events GROUP BY 1, 2, 3, 4, 5
     ) ON a = entry_id_a AND b = entry_id_b AND type = confusion_type
       AND kanji_a IS kanji_literal_a AND kanji_b IS kanji_literal_b
     WHERE deleted_at IS NULL AND confusionCount > 0 ORDER BY confusionCount DESC LIMIT ?`,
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
  if (flashcardMode === "add_order") {
    // Both of one look: a word can be added between two.
    const { total, left } = await readOrderProgress(getUserDrizzle(userDb), listId);
    return { newCount: left, learning: 0, review: total - left, relearning: 0, total };
  }

  const totalEntries = await userDb.getFirstAsync<{ cnt: number }>(
    `SELECT COUNT(*) as cnt FROM list_entries WHERE list_id = ? AND deleted_at IS NULL`,
    [listId],
  );
  const total = totalEntries?.cnt ?? 0;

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
  /** Null without an answer that says what the learner knows. */
  accuracy: number | null;
  timeMs: number;
  sessions: number;
}

export async function getTodaySummary(
  userDb: WrappedUserDb,
  listId?: string | null,
  resetHour: number = 0,
): Promise<TodaySummary> {
  const answers = answersOf(listId);
  const today = getLogicalToday(resetHour);
  const dayExpr = sqlAnswerDay("reviewed_at", resetHour);
  // By the device's clock, as only the number of sessions is asked for.
  const dayExprStarted = sqlDayExpr("started_at", resetHour);
  const params = [...aroundDay("reviewed_at", today).args, today, ...answers.args];

  const events = await userDb.getFirstAsync<Omit<DailyActivity, "day">>(
    `SELECT COUNT(*) as reviews, COALESCE(SUM(correct AND NOT ${IS_HELPED}), 0) as correct,
            COALESCE(SUM(${IS_HELPED}), 0) as helped,
            COALESCE(SUM(${ANSWER_MS}), 0) as timeMs
     FROM practice_events
     WHERE ${aroundDay("reviewed_at", today).clause} AND ${dayExpr} = ? AND ${answers.clause}`,
    params,
  );

  const sess = await userDb.getFirstAsync<{ sessions: number }>(
    `SELECT COUNT(*) as sessions FROM practice_sessions
     WHERE ${aroundDay("started_at", today).clause} AND ${dayExprStarted} = ?
       AND ${answers.clause} AND NOT ${isReplaced()}`,
    params,
  );

  const here = { day: today, ...{ reviews: 0, correct: 0, helped: 0, timeMs: 0 }, ...events };
  const elsewhere = await getDaysElsewhere(userDb, listId, resetHour, today, today);
  const [{ reviews, correct, helped, timeMs }] = addUp([here, ...elsewhere.map(asActivity)]);
  return {
    ...{ reviews, correct, timeMs },
    accuracy: accuracyOf({ answers: reviews, helped, correct }),
    sessions: sess?.sessions ?? 0,
  };
}

// ─── Streak ───

/** The first and the last answer of a logical day, by one clock. */
interface StudyDay {
  shift: number | null;
  first: string;
  last: string;
}

/** Every clock that answers were given by, from one to the next, and last NULL for those without. */
const CLOCKS = `clocks(shift) AS (
       SELECT MIN(day_shift) FROM practice_events
       UNION ALL
       SELECT (SELECT MIN(day_shift) FROM practice_events WHERE day_shift > shift)
       FROM clocks WHERE shift IS NOT NULL)`;

/**
 * The days with an answer in any list, before a time. For each clock that the learner had, it goes
 * from the first answer of a day to the first after that day, which `idx_practice_events_clock`
 * finds at once. So it takes as long as there are days, and not as long as there are answers.
 */
function readStudyDays(userDb: WrappedUserDb, before: string, resetHour: number) {
  const midnight = "'%Y-%m-%dT%H:%M:%fZ'";
  // At least the next time there can be. A date that cannot be read has no end, and where clocks
  // go forward at the reset hour, SQLite gives one that is an hour too early.
  const endOfDay = `MAX(first || ' ', COALESCE(CASE WHEN shift IS NULL
      THEN strftime(${midnight}, ${sqlDayExpr("first", resetHour)}, '+1 day', '+${resetHour} hours', 'utc')
      ELSE strftime(${midnight}, DATE(first, shift || ' minutes'), '+1 day', -shift || ' minutes')
    END, ''))`;
  const answersFrom = "FROM practice_events WHERE day_shift IS shift AND reviewed_at >=";
  return userDb.getAllAsync<StudyDay>(
    `WITH RECURSIVE ${CLOCKS},
     days(shift, first) AS (
       SELECT shift, (SELECT MIN(reviewed_at) ${answersFrom} '') FROM clocks
       UNION ALL
       SELECT shift, (SELECT MIN(reviewed_at) ${answersFrom} ${endOfDay})
       FROM days WHERE first < ?)
     SELECT shift, first,
       (SELECT reviewed_at ${answersFrom} first AND reviewed_at < MIN(?, ${endOfDay})
          AND JULIANDAY(reviewed_at) IS NOT NULL ORDER BY reviewed_at DESC LIMIT 1) AS last
     FROM days WHERE first < ? AND JULIANDAY(first) IS NOT NULL`,
    [before, before, before],
  );
}

export async function getCurrentStreak(
  userDb: WrappedUserDb,
  listId?: string | null,
  resetHour: number = 0,
): Promise<StreakInfo> {
  // A day with the course was a day of study also while it is off.
  const answers = listId ? answersOf(listId) : EVERY_LIST;
  // A clock that was ahead dated some after today: they count once their day is there.
  const tomorrow = getDayStartISO(shiftDay(getLogicalToday(resetHour), 1), resetHour);
  const here = await (listId
    ? userDb.getAllAsync<StudyDay>(
        `SELECT day_shift as shift, MIN(reviewed_at) as first, MAX(reviewed_at) as last
         FROM practice_events WHERE reviewed_at < ? AND ${answers.clause}
         GROUP BY day_shift, ${sqlAnswerDay("reviewed_at", resetHour)}
         HAVING JULIANDAY(MIN(reviewed_at)) IS NOT NULL`,
        [tomorrow, ...answers.args],
      )
    : readStudyDays(userDb, tomorrow, resetHour));
  const elsewhere = await getStreakDaysElsewhere(userDb, listId, tomorrow);
  const days = [...here, ...elsewhere];

  // Of every list: a clock that the learner had is one for all their answers.
  const clocks = days.some(({ shift }) => shift == null)
    ? await userDb.getAllAsync<{ shift: number }>(
        `WITH RECURSIVE ${CLOCKS} SELECT shift FROM clocks WHERE shift IS NOT NULL`,
      )
    : [];
  const clockHere = (time: number) => getDayShift(new Date(time), resetHour);
  const now = Date.now();
  return measureStreakWithOld(
    days.flatMap(({ shift, first, last }) =>
      [first, last].map((at) => ({ time: Date.parse(at), shift })),
    ),
    { time: now, shift: clockHere(now) },
    clockHere,
    [...new Set([...clocks, ...elsewhere].flatMap(({ shift }) => shift ?? []))],
  );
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
  dayShift: number | null;
}

export async function getDayReviewEvents(
  userDb: WrappedUserDb,
  day: string,
  listId?: string | null,
  resetHour: number = 0,
): Promise<DayReviewEvent[]> {
  const dayExpr = sqlAnswerDay("reviewed_at", resetHour);
  const answers = answersOf(listId);
  const near = aroundDay("reviewed_at", day);
  return userDb.getAllAsync<DayReviewEvent>(
    `SELECT entry_id as entryId, kanji_literal as kanjiLiteral,
            session_id as sessionId, practice_mode as practiceMode,
            correct, COALESCE(assisted, 0) as assisted,
            ${ANSWER_MS} as responseMs, typed_answer as typedAnswer,
            reviewed_at as reviewedAt, day_shift as dayShift
     FROM practice_events
     WHERE ${near.clause} AND ${dayExpr} = ? AND ${answers.clause}
     ORDER BY reviewed_at ASC`,
    [...near.args, day, ...answers.args],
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
  /** Without help. */
  correctCount: number;
  /** Right after help. */
  helpedCount: number;
  entries: DayEntryResult[];
  /** Studied on another device, where its words are. */
  isElsewhere?: boolean;
}

export async function getDaySessionsWithEvents(
  userDb: WrappedUserDb,
  day: string,
  listId?: string | null,
  resetHour: number = 0,
): Promise<DaySessionDetail[]> {
  const [events, elsewhere] = [
    await getDayReviewEvents(userDb, day, listId, resetHour),
    await getDaysElsewhere(userDb, listId, resetHour, day, day),
  ];
  if (events.length + elsewhere.length === 0) return [];

  // Not by day: a session begun before the reset hour has answers on two of them.
  const answers = answersOf(listId);
  const ofThese = `session_id IN (SELECT value FROM json_each(?)) AND ${answers.clause}`;
  const args = [
    JSON.stringify([...new Set(events.map((e) => e.sessionId).filter((id) => id != null))]),
    ...answers.args,
  ];
  const sessionRows = await userDb.getAllAsync<SessionSummary>(
    `SELECT session_id as sessionId, list_id as listId, practice_mode as practiceMode,
            started_at as startedAt, duration_ms as durationMs, total_items as totalItems,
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

  const results: DaySessionDetail[] = elsewhere
    .filter(({ answers }) => answers > 0)
    .map(({ first, answers: totalItems, correct, helped, timeMs, ...session }) => ({
      ...{ sessionId: session.sessionId, practiceMode: session.practiceMode, totalItems },
      ...{ startedAt: new Date(first).toISOString(), durationMs: timeMs },
      ...{ correctCount: correct, helpedCount: helped, entries: [], isElsewhere: true },
    }));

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

    const right = sessEvents.filter((e) => e.correct);
    const helpedCount = right.filter((e) => e.assisted).length;
    // It goes by the clock of its answers.
    const [first] = sessEvents;
    const dayOf = (at: string) =>
      dayNumber(Date.parse(at), first.dayShift ?? getDayShift(new Date(at), resetHour));
    const isBegunHere = sessInfo && dayOf(sessInfo.startedAt) === dayOf(first.reviewedAt);
    /** How much of the session's time falls on this day, by its answers. */
    const share = sessEvents.length / (answersIn.get(sessKey) ?? sessEvents.length);

    results.push({
      sessionId: sessKey === "__ungrouped__" ? null : sessKey,
      practiceMode: sessInfo?.practiceMode ?? sessEvents[0]?.practiceMode ?? "flashcard",
      startedAt: isBegunHere ? sessInfo.startedAt : sessEvents[0].reviewedAt,
      durationMs: sessInfo ? Math.round(timeOf(sessInfo, answersIn.get(sessKey)) * share) : null,
      totalItems: sessEvents.length,
      correctCount: right.length - helpedCount,
      helpedCount,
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
  const dayExpr = sqlAnswerDay("confused_at", resetHour);
  const answers = answersOf(listId);
  const near = aroundDay("confused_at", day);
  return userDb.getAllAsync<ConfusionEventResult>(
    `SELECT entry_id_a as entryIdA, kanji_literal_a as kanjiLiteralA,
            entry_id_b as entryIdB, kanji_literal_b as kanjiLiteralB,
            confusion_type as confusionType, list_id as listId,
            practice_mode as practiceMode, confused_at as confusedAt
     FROM confusion_events
     WHERE ${near.clause} AND ${dayExpr} = ? AND ${answers.clause}
     ORDER BY confused_at ASC`,
    [...near.args, day, ...answers.args],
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
    case "connect_game":
      return "Connect";
    case "flashcard":
      return "Flashcard";
    case "typing_flashcard":
      return "Type Flash";
    case "voice":
      return "Voice";
    case "rtk_recognise":
      return "Course: Meaning";
    case "rtk_identify":
      return "Course: Kanji";
    case "rtk_assemble":
      return "Course: Parts";
    case "rtk_write":
      return "Course: Writing";
    case "rtk_cloze":
      return "Cloze";
    default:
      return mode;
  }
}
