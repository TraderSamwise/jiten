/**
 * The three queries that fill a simple-SRS session, in one place.
 *
 * They live here rather than inline in the study screen because the screen is
 * covered by no test then: review proved that `newCap = UNLIMITED`, deleting the
 * learning `LIMIT`, and deleting `simple_run` from the persistence UPDATE each
 * left the whole suite green — the 8,000-card queue and the graduation fix both
 * fully revertable without a single failure. `db/simple-queue.test.ts` runs
 * THESE functions, so the SQL a session uses is the SQL a test gates.
 *
 * That gates the SQL and not the screen calling it, which an earlier commit
 * message claimed and review disproved: the same one-line reverts still passed
 * once the queries had moved. `lib/study-wiring.test.ts` reads the screen's
 * source for exactly those edits, and `test/study-session.test.tsx` renders it.
 */

import { countNewWords } from "./missing-cards";
import { SRS_CARD_SELECT } from "./srs-card-columns";
import type { SrsCardRow } from "./types";
import type { WrappedUserDb } from "./user-db";
import { cardsIn, singleList } from "@/lib/list-scope";
import { isEphemeralListId } from "@/lib/smart-review";
import {
  dateToSrsEpochDays,
  getEndOfLogicalDay,
  getSimpleDueDate,
  learningCapFor,
  resolveNewPerSession,
  UNLIMITED,
} from "@/stores/simple-srs";

/** Runs a parameterised query, the shape both `WrappedUserDb` and a test give. */
export type SimpleQueueQuerier = (sql: string, args: unknown[]) => Promise<SrsCardRow[]>;

/** The part of a `ListScope` these queries need. */
export interface SimpleQueueScope {
  clause: string;
  args: readonly unknown[];
}

export interface SimpleQueueRequest {
  query: SimpleQueueQuerier;
  scope: SimpleQueueScope;
  /** The hour a study day begins at. */
  dayResetHour: number;
  /**
   * The list's `new_per_session`, or `UNLIMITED`. The learning slice is sized
   * from THIS, never from the allowance below: a session that has already
   * introduced its new cards has no allowance left, and keying the learning
   * slice off it emptied the whole queue and sent the session to the done
   * screen with cards still owed.
   */
  newCap: number;
  /**
   * Unseen cards this session may still introduce — the cap less the ones it
   * has already answered. Defaults to `newCap`.
   */
  newAllowance?: number;
  /** Cards the session cannot show, which must not take a place in it. */
  excludeIds?: ReadonlySet<string>;
}

export interface SimpleQueuePools {
  /** Cards in learning first, then graduated cards due today. */
  dueRows: SrsCardRow[];
  newRows: SrsCardRow[];
}

/**
 * Graduated and at the end of their interval by tonight, those answered today
 * too: `getSimpleDueDate` tells them. Never capped — this is the real review load.
 *
 * `= 1` because the engine writes 0 and 1 and nothing else, which
 * `stores/simple-srs.test.ts` pins. Every other consumer agrees —
 * `DueCardsSection`, the lists index, `stores/lists.ts`, `lib/practice-stats.ts`
 * — and `!= 0` here would have served a stage this split cannot otherwise reach
 * while those four counted it in no bucket at all.
 */
export const graduatedDueSql = (scopeClause: string) =>
  `${SRS_CARD_SELECT} FROM srs_cards
     WHERE ${scopeClause} AND simple_stage = 1 AND simple_n <= ? AND deleted_at IS NULL
     ORDER BY simple_n ASC`;

/**
 * Still in learning, capped. A deck left by the uncapped session has thousands
 * of these, every one due, which is the queue that came back unchanged every
 * day. Most recently answered first, so the cards already in hand get finished
 * before the backlog is reached.
 */
export const learningDueSql = (scopeClause: string) =>
  `${SRS_CARD_SELECT} FROM srs_cards
     WHERE ${scopeClause} AND simple_stage = 0 AND simple_n <= ? AND deleted_at IS NULL
     ORDER BY updated_at DESC, rowid ASC
     LIMIT ?`;

/** Never seen, capped at the list's `new_per_session`. */
export const unseenSql = (scopeClause: string) =>
  `${SRS_CARD_SELECT} FROM srs_cards
     WHERE ${scopeClause} AND simple_stage IS NULL AND deleted_at IS NULL
     ORDER BY created_at ASC, rowid ASC
     LIMIT ?`;

/**
 * A capped query cannot simply drop the excluded rows afterwards — the LIMIT
 * would have already spent its slots on them — so it asks for enough extra to
 * cover every exclusion and trims after filtering.
 */
function limitWith(cap: number, excluded: number): number {
  return cap === UNLIMITED ? UNLIMITED : cap + excluded;
}

function withoutExcluded(
  rows: SrsCardRow[],
  excludeIds: ReadonlySet<string> | undefined,
  cap: number,
): SrsCardRow[] {
  const kept = excludeIds?.size ? rows.filter((row) => !excludeIds.has(row.id)) : rows;
  return cap === UNLIMITED ? kept : kept.slice(0, cap);
}

/** Load the pools a simple-SRS session studies from. */
export async function loadSimpleQueuePools({
  query,
  scope,
  dayResetHour,
  newCap,
  newAllowance = newCap,
  excludeIds,
}: SimpleQueueRequest): Promise<SimpleQueuePools> {
  const excluded = excludeIds?.size ?? 0;
  const learningCap = learningCapFor(newCap);
  const dayEnd = getEndOfLogicalDay(dayResetHour);
  const dueCutoffDays = dateToSrsEpochDays(dayEnd);

  const ending = await query(graduatedDueSql(scope.clause), [...scope.args, dueCutoffDays]);
  const graduated = ending.filter((row) => getSimpleDueDate(row, dayResetHour)! < dayEnd);
  const learning = await query(learningDueSql(scope.clause), [
    ...scope.args,
    dueCutoffDays,
    limitWith(learningCap, excluded),
  ]);
  const unseen = await query(unseenSql(scope.clause), [
    ...scope.args,
    limitWith(newAllowance, excluded),
  ]);

  return {
    // Learning leads: a graduated load bigger than the learner's stamina would
    // otherwise mean nothing in learning or new ever advances.
    dueRows: [
      ...withoutExcluded(learning, excludeIds, learningCap),
      ...withoutExcluded(graduated, excludeIds, UNLIMITED),
    ],
    newRows: withoutExcluded(unseen, excludeIds, newAllowance),
  };
}

/** How many cards are `which`, but for those that the session cannot show. */
export async function countCards(
  userDb: WrappedUserDb,
  { clause, args }: SimpleQueueScope,
  which: string,
  excludeIds: ReadonlySet<string>,
): Promise<number> {
  const row = await userDb.getFirstAsync<{ count: number }>(
    `SELECT COUNT(*) AS count FROM srs_cards WHERE ${clause} AND ${which} AND deleted_at IS NULL
       AND id NOT IN (SELECT value FROM json_each(?))`,
    [...args, JSON.stringify([...excludeIds])],
  );
  return row?.count ?? 0;
}

/**
 * What a session of a list begins with: its due cards, by the session's own queries, and how
 * many of the words not seen yet it adds to them.
 */
export async function countSimpleCards(
  userDb: WrappedUserDb,
  listId: string,
  dayResetHour: number,
): Promise<{ due: number; unseen: number; left: number }> {
  const list = await userDb.getFirstAsync<{ new_per_session: number | null }>(
    "SELECT new_per_session FROM lists WHERE id = ?",
    [listId],
  );
  const newCap = isEphemeralListId(listId)
    ? UNLIMITED
    : resolveNewPerSession(list?.new_per_session);
  const { dueRows } = await loadSimpleQueuePools({
    query: (sql, args) =>
      userDb.getAllAsync(`SELECT simpleN, simpleInterval FROM (${sql})`, args as string[]),
    scope: cardsIn(singleList(listId)),
    dayResetHour,
    newCap,
  });
  const unseen = await countNewWords(userDb, listId, "simple_srs");
  return {
    due: dueRows.length,
    unseen,
    left: newCap === UNLIMITED ? unseen : Math.min(unseen, newCap),
  };
}
