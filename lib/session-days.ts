/**
 * The study days of a practice session, which its summary brings to other devices, as the answers
 * stay on the one where they were given. See "Streak and calendar on another device" in
 * docs/ARCHITECTURE.md.
 */
import type { WrappedUserDb } from "@/db/user-db";
import { dayNumber, getDayLabel, shiftDay } from "./day-boundary";
import { answersOf, EVERY_LIST } from "./list-scope";

/**
 * One answer counts as this much practice at most: nobody was studying while a
 * card lay turned over for hours. See "Practice statistics" in docs/ARCHITECTURE.md.
 */
export const ANSWER_LIMIT_MS = 60_000;
// Earlier builds stored a time below zero if the clock was set back meanwhile.
export const ANSWER_MS = `CASE WHEN response_ms >= 0 THEN MIN(response_ms, ${ANSWER_LIMIT_MS}) END`;
/** Right after help: practice, but in no accuracy, as typing what is shown proves nothing. */
export const IS_HELPED = "(correct = 1 AND COALESCE(assisted, 0) = 1)";

/**
 * SQL for the column `days` of a summary, by the answers that are here. For each day by the clock
 * of its answers: `[day_shift, first, last, answers, correct, helped, ms]`, the times in seconds.
 * NULL if there are none.
 */
export const daysOfSession = (sessionId: string) => `(
  SELECT NULLIF(json_group_array(json_array(shift, first, last, answers, correct, helped, ms)), '[]')
  FROM (
    SELECT day_shift AS shift, CAST(strftime('%s', MIN(reviewed_at)) AS INTEGER) AS first,
      CAST(strftime('%s', MAX(reviewed_at)) AS INTEGER) AS last, COUNT(*) AS answers,
      SUM(correct AND NOT ${IS_HELPED}) AS correct, SUM(${IS_HELPED}) AS helped,
      COALESCE(SUM(${ANSWER_MS}), 0) AS ms
    FROM practice_events WHERE session_id = ${sessionId} AND JULIANDAY(reviewed_at) IS NOT NULL
    GROUP BY day_shift, DATE(reviewed_at, COALESCE(day_shift || ' minutes', 'localtime'))
    ORDER BY first))`;

/** Starts the id of a summary that was made from the answers, as the app ended before it did. */
export const MADE = "made:";

/** SQL for the seconds at which a session ended, going by its time of practice. */
const endOf = (session: string) =>
  `(strftime('%s', ${session}.started_at) + MAX(${session}.duration_ms, 0) / 1000)`;

/**
 * SQL for a summary that another one of the same session replaces: it was made from the answers and
 * the session went on after all, or an answer was changed after its end. Each counts all answers
 * until then. Without `days` each has only its own.
 */
export const isReplaced = (session = "practice_sessions") => `EXISTS (
  SELECT 1 FROM practice_sessions other
  WHERE other.session_id = ${session}.session_id AND other.id <> ${session}.id
    AND other.days IS NOT NULL AND (${session}.days IS NULL
      OR (${endOf("other")}, other.id) > (${endOf(session)}, ${session}.id)))`;

/** From a build that stored no days: by its start, and as long as its answers can have taken. */
const TIME_BY_ITEMS = `MAX(0, MIN(duration_ms, total_items * ${ANSWER_LIMIT_MS}))`;
const STARTED = "CAST(strftime('%s', started_at) AS INTEGER)";
const DAYS_BY_START = `json_array(json_array(NULL, ${STARTED}, ${STARTED} + ${TIME_BY_ITEMS} / 1000,
  total_items, correct_count, 0, ${TIME_BY_ITEMS}))`;

/**
 * SQL for the days of the sessions whose answers are not on this device. Where they are, they
 * count, so that none counts twice. Also once a backup brings them later.
 */
const DAYS_ELSEWHERE = `
  SELECT session_id, list_id, practice_mode,
    json_extract(day.value, '$[0]') AS shift, json_extract(day.value, '$[1]') AS first, json_extract(day.value, '$[2]') AS last,
    json_extract(day.value, '$[3]') AS answers, json_extract(day.value, '$[4]') AS correct, json_extract(day.value, '$[5]') AS helped,
    json_extract(day.value, '$[6]') AS ms
  FROM practice_sessions,
    json_each(CASE WHEN json_valid(days) THEN days ELSE ${DAYS_BY_START} END) AS day
  WHERE NOT EXISTS (
      SELECT 1 FROM practice_events WHERE practice_events.session_id = practice_sessions.session_id)
    AND NOT ${isReplaced()}`;

/** A day of a session that was studied on another device. */
export interface DayElsewhere {
  sessionId: string;
  listId: string | null;
  practiceMode: string;
  /** The logical day, as `YYYY-MM-DD`. */
  day: string;
  /** In ms. */
  first: number;
  answers: number;
  correct: number;
  helped: number;
  timeMs: number;
}

const labelOf = (day: number) => new Date(day * 86_400_000).toISOString().slice(0, 10);

/** For how long a session can go on after it began, as on a phone that is put aside meanwhile. */
const MOST_DAYS = 31;

/** The days of sessions elsewhere that fall on one day, or on any since. */
export async function getDaysElsewhere(
  db: WrappedUserDb,
  listId: string | null | undefined,
  resetHour: number,
  from: string,
  until = "9999",
): Promise<DayElsewhere[]> {
  const scope = answersOf(listId);
  const before = until === "9999" ? until : shiftDay(until, 3);
  const rows = await db.getAllAsync<
    Omit<DayElsewhere, "day"> & { shift: number | null; first: number }
  >(
    `SELECT session_id AS sessionId, list_id AS listId, practice_mode AS practiceMode, shift,
       first * 1000 AS first, answers, correct, helped, ms AS timeMs
     FROM (${DAYS_ELSEWHERE} AND started_at >= ? AND started_at < ?)
     WHERE first IS NOT NULL AND ${scope.clause} ORDER BY first`,
    [shiftDay(from, -MOST_DAYS), before, ...scope.args],
  );
  return rows
    .map(({ shift, ...row }) => ({
      ...row,
      day:
        shift == null
          ? getDayLabel(new Date(row.first), resetHour)
          : labelOf(dayNumber(row.first, shift)),
    }))
    .filter(({ day }) => day >= from && day <= until);
}

/** The first and the last answer of each day that was studied elsewhere, for the streak. */
export function getStreakDaysElsewhere(
  db: WrappedUserDb,
  listId: string | null | undefined,
  before: string,
): Promise<{ shift: number | null; first: string; last: string }[]> {
  // A day with the course was a day of study also while it is off.
  const scope = listId ? answersOf(listId) : EVERY_LIST;
  const iso = (seconds: string) => `strftime('%Y-%m-%dT%H:%M:%fZ', ${seconds}, 'unixepoch')`;
  return db.getAllAsync(
    `SELECT shift, ${iso("MIN(first)")} AS first, ${iso("MAX(last)")} AS last
     FROM (${DAYS_ELSEWHERE})
     WHERE first < ? AND ${scope.clause}
     GROUP BY shift, DATE(first, 'unixepoch', COALESCE(shift || ' minutes', 'localtime'))`,
    [Date.parse(before) / 1000, ...scope.args],
  );
}
