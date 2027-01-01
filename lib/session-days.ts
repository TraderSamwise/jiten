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
 * Old answers have no clock, and so no day: of those it has each hour, as a day begins with one.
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
    GROUP BY day_shift, CASE WHEN day_shift IS NULL
      THEN strftime('%Y-%m-%dT%H', reviewed_at, 'localtime')
      ELSE DATE(reviewed_at, day_shift || ' minutes') END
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

/** SQL for the JSON of `days`, which a file changed by hand can have spoilt. */
const readable = (days: string, otherwise: string) =>
  `CASE WHEN json_valid(${days}) THEN ${days} ELSE ${otherwise} END`;
/** SQL for one of the values of a day that `json_each` finds, by its place. */
const valueAt = (days: string, place: number) =>
  `json_extract(${days}, day.fullkey || '[${place}]')`;
const numberAt = (place: number) =>
  `MAX(0, COALESCE(CAST(${valueAt("days", place)} AS INTEGER), 0))`;

/** SQL for when the last answer was that a summary knows of, in seconds. */
export const lastKnownOf = (summary: string) => `(
  SELECT MAX(${valueAt(readable(`${summary}.days`, "'[]'"), 2)})
  FROM json_each(${readable(`${summary}.days`, "'[]'")}) AS day)`;

/** The last second with a date of four digits. */
const LAST_SECOND = 253402300799;
const isTime = (value: string) =>
  `typeof(${value}) = 'integer' AND ${value} BETWEEN 0 AND ${LAST_SECOND}`;

/**
 * SQL for the days of the sessions whose answers are not on this device. Where they are, they
 * count, so that none counts twice. Also once a backup brings them later. `where` chooses among
 * the sessions.
 * The LIMIT has SQLite work out `days` once for each session, and not for every value of it.
 */
const daysElsewhere = (where = "1") => `
  SELECT * FROM (
    SELECT session_id, list_id, practice_mode,
      CASE WHEN typeof(${valueAt("days", 0)}) = 'integer' THEN ${valueAt("days", 0)} END AS shift,
      ${valueAt("days", 1)} AS first, ${valueAt("days", 2)} AS last, ${numberAt(3)} AS answers,
      ${numberAt(4)} AS correct, ${numberAt(5)} AS helped, ${numberAt(6)} AS ms
    FROM (
      SELECT session_id, list_id, practice_mode, ${readable("days", DAYS_BY_START)} AS days
      FROM practice_sessions
      WHERE ${where} AND NOT ${isReplaced()} AND NOT EXISTS (
        SELECT 1 FROM practice_events
        WHERE practice_events.session_id = practice_sessions.session_id)
      LIMIT -1), json_each(days) AS day)
  WHERE ${isTime("first")} AND ${isTime("last")}`;

/** What the days of a session add up to. Null if its summary has none. */
export function sumOfDays(days: string | null) {
  try {
    const all = JSON.parse(days ?? "null") as unknown;
    if (!Array.isArray(all) || all.length === 0) return null;
    const sum = (place: number) =>
      all.reduce<number>((n, day) => n + Math.max(0, Number(day?.[place]) || 0), 0);
    return { answers: sum(3), correct: sum(4), helped: sum(5) };
  } catch {
    return null;
  }
}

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

/**
 * For how long a session can go on, as on a phone that is put aside meanwhile. A game paused for
 * days has a start that is later than its first answers, as that is its end less the time played.
 */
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
  const before = until === "9999" ? until : shiftDay(until, MOST_DAYS);
  const rows = await db.getAllAsync<
    Omit<DayElsewhere, "day"> & { shift: number | null; first: number }
  >(
    `SELECT session_id AS sessionId, list_id AS listId, practice_mode AS practiceMode, shift,
       first * 1000 AS first, answers, correct, helped, ms AS timeMs
     FROM (${daysElsewhere("started_at >= ? AND started_at < ?")})
     WHERE ${scope.clause} ORDER BY first`,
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
     FROM (${daysElsewhere()})
     WHERE first < ? AND ${scope.clause}
     GROUP BY shift, DATE(first, 'unixepoch', COALESCE(shift || ' minutes', 'localtime'))`,
    [Date.parse(before) / 1000, ...scope.args],
  );
}
