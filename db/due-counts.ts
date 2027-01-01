import type { WrappedUserDb } from "./user-db";
import { getDayStartISO, getLogicalToday } from "@/lib/day-boundary";
import { cardsIn, SCHEDULED_LISTS } from "@/lib/list-scope";
import {
  dateToSrsEpochDays,
  endOfLogicalDayEpochDays,
  endOfLogicalDayISO,
  learningCapFor,
  resolveNewPerSession,
} from "@/stores/simple-srs";

/**
 * How many cards are due in each list with any, in the mode of the list: the number that its
 * session would show at its top, if the installed dictionary has all their words. One query for
 * all lists, as the Lists page counts at each visit.
 *
 * `simple_n - simple_interval` is the time of the last answer, as in `getSimpleDueDate()`, which
 * the session asks: `db/due-counts.test.ts` holds the two together.
 */
export async function countDueByList(
  userDb: WrappedUserDb,
  dayResetHour: number,
): Promise<Map<string, number>> {
  const dayStart = new Date(getDayStartISO(getLogicalToday(dayResetHour), dayResetHour));
  const rows = await userDb.getAllAsync<{
    listId: string;
    newPerSession: number | null;
    due: number;
    learning: number;
  }>(
    `SELECT c.list_id AS listId, l.new_per_session AS newPerSession, COUNT(*) AS due,
       SUM(l.flashcard_mode = 'simple_srs' AND c.simple_stage = 0) AS learning
     FROM srs_cards c JOIN lists l ON l.id = c.list_id
     WHERE ${cardsIn(SCHEDULED_LISTS).clause} AND c.deleted_at IS NULL AND CASE l.flashcard_mode
         WHEN 'srs' THEN c.state IN (1, 2, 3) AND c.due < ?
         WHEN 'simple_srs' THEN c.simple_n < ? AND (c.simple_stage = 0 OR c.simple_stage = 1
           AND (c.simple_interval IS NULL OR c.simple_n - c.simple_interval < ?))
         END
     GROUP BY c.list_id`,
    [
      endOfLogicalDayISO(dayResetHour),
      endOfLogicalDayEpochDays(dayResetHour),
      dateToSrsEpochDays(dayStart),
    ],
  );
  return new Map(
    rows.map(({ listId, newPerSession, due, learning }) => {
      const left = Math.max(0, learning - learningCapFor(resolveNewPerSession(newPerSession)));
      return [listId, due - left];
    }),
  );
}
