import { eq, and, sql } from "drizzle-orm";
import { reviewMarks } from "@/db/schema";
import type { UserDrizzle } from "@/db/drizzle";
import { startsEdit } from "@/db/web-lock";
import { getDayLabel, getLogicalToday, getWeekday, shiftDay, sqlDayExpr } from "./day-boundary";

// ─── Types ───

export interface MarkEntry {
  entryId: number;
  kanjiLiteral: string | null;
  listId: string | null;
  markedAt: string;
}

export interface MarkedDay {
  dayLabel: string;
  displayLabel: string;
  marks: MarkEntry[];
}

export interface MarkedWeek {
  /** `YYYY-MM-DD` of the week's Monday. */
  weekLabel: string;
  displayLabel: string;
  marks: MarkEntry[];
}

export interface MarkedWindow {
  windowLabel: string;
  displayLabel: string;
  marks: MarkEntry[];
}

export interface MarkedMonth {
  monthLabel: string;
  displayLabel: string;
  marks: MarkEntry[];
}

// ─── Helpers for db.all() raw array mapping ───

/** Maps raw array rows from db.all() to objects using column names. */
function mapRows<T extends Record<string, any>>(rows: unknown[][], columns: (keyof T)[]): T[] {
  return rows.map((row) => {
    const obj: any = {};
    for (let i = 0; i < columns.length; i++) {
      obj[columns[i]] = row[i];
    }
    return obj as T;
  });
}

// ─── Mark / Query ───

const lastChange = new WeakMap<UserDrizzle, Promise<unknown>>();

/** One change after the other: a flag tapped twice at once has to be stored to be taken off. */
const inTurn =
  <Args extends unknown[], Result>(change: (db: UserDrizzle, ...args: Args) => Promise<Result>) =>
  (db: UserDrizzle, ...args: Args): Promise<Result> => {
    const result = (lastChange.get(db) ?? Promise.resolve()).then(() => change(db, ...args));
    lastChange.set(
      db,
      result.catch(() => {}),
    );
    return result;
  };

/**
 * Mark an entry for review. Deduplicates per entry per logical day.
 * Returns the id of the new mark, or null if there was one.
 */
async function mark(
  db: UserDrizzle,
  entryId: number,
  kanjiLiteral: string | null,
  listId: string | null,
  resetHour: number,
): Promise<string | null> {
  const already = await startsEdit(isMarkedToday(db, entryId, kanjiLiteral, resetHour));
  if (already) return null;

  const id = `${entryId}-${kanjiLiteral ?? ""}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const now = new Date().toISOString();
  await db
    .insert(reviewMarks)
    .values({
      id,
      entryId,
      kanjiLiteral,
      listId,
      markedAt: now,
    })
    .onConflictDoNothing();
  return id;
}
export const markForReview = inTurn(mark);

/** Removes one mark. Returns when it was made, or null if it was gone already. */
export async function removeMark(db: UserDrizzle, id: string): Promise<string | null> {
  const [mark] = await startsEdit(
    db.select({ markedAt: reviewMarks.markedAt }).from(reviewMarks).where(eq(reviewMarks.id, id)),
  );
  if (!mark) return null;
  await db.delete(reviewMarks).where(eq(reviewMarks.id, id));
  return mark.markedAt;
}

/**
 * Remove an entry's marks from the study day of `since` on, which is today if not given.
 * Returns true if a row was deleted.
 */
async function unmark(
  db: UserDrizzle,
  entryId: number,
  kanjiLiteral: string | null,
  resetHour: number,
  since: Date = new Date(),
): Promise<boolean> {
  const firstDay = getDayLabel(since, resetHour);
  const dayExpr = sqlDayExpr("marked_at", resetHour);

  const kanjiFilter =
    kanjiLiteral != null
      ? sql`${reviewMarks.kanjiLiteral} = ${kanjiLiteral}`
      : sql`${reviewMarks.kanjiLiteral} IS NULL`;

  const existing = await startsEdit(
    db
      .select({ id: reviewMarks.id })
      .from(reviewMarks)
      .where(
        and(
          eq(reviewMarks.entryId, entryId),
          sql`${kanjiFilter}`,
          sql`${sql.raw(dayExpr)} >= ${firstDay}`,
        ),
      ),
  );

  if (existing.length === 0) return false;

  for (const row of existing) {
    await db.delete(reviewMarks).where(eq(reviewMarks.id, row.id));
  }
  return true;
}
export const unmarkForReview = inTurn(unmark);

/** Check if an entry is already marked for the current logical day. */
export async function isMarkedToday(
  db: UserDrizzle,
  entryId: number,
  kanjiLiteral: string | null,
  resetHour: number,
): Promise<boolean> {
  const today = getLogicalToday(resetHour);
  const dayExpr = sqlDayExpr("marked_at", resetHour);

  const kanjiFilter =
    kanjiLiteral != null
      ? sql`${reviewMarks.kanjiLiteral} = ${kanjiLiteral}`
      : sql`${reviewMarks.kanjiLiteral} IS NULL`;

  const rows = await db
    .select({ id: reviewMarks.id })
    .from(reviewMarks)
    .where(
      and(
        eq(reviewMarks.entryId, entryId),
        sql`${kanjiFilter}`,
        sql`${sql.raw(dayExpr)} = ${today}`,
      ),
    )
    .limit(1);

  return rows.length > 0;
}

/** Get marks grouped by logical day. */
export async function getMarkedByDay(
  db: UserDrizzle,
  resetHour: number,
  listId?: string | null,
  days: number = 7,
): Promise<MarkedDay[]> {
  const dayExpr = sqlDayExpr("marked_at", resetHour);
  const listFilter = listId ? sql` AND list_id = ${listId}` : sql``;
  const firstDay = shiftDay(getLogicalToday(resetHour), -days);

  const rawRows = (await db.all(
    sql`SELECT ${sql.raw(dayExpr)} as dayLabel, entry_id, kanji_literal,
            list_id, marked_at
     FROM review_marks
     WHERE ${sql.raw(dayExpr)} >= ${firstDay}
     ${listFilter}
     ORDER BY marked_at DESC`,
  )) as unknown[][];

  type Row = {
    dayLabel: string;
    entryId: number;
    kanjiLiteral: string | null;
    listId: string | null;
    markedAt: string;
  };
  const rows = mapRows<Row>(rawRows, ["dayLabel", "entryId", "kanjiLiteral", "listId", "markedAt"]);

  return groupByKey(rows, "dayLabel", (dayLabel, marks) => ({
    dayLabel,
    displayLabel: formatDayDisplay(dayLabel, resetHour),
    marks,
  }));
}

/**
 * Get every mark in rolling windows ending today: "Last 7 days" is today and
 * the previous six logical days, unlike the calendar bins below. `null` takes
 * every retained mark. Windows with no marks are left out.
 */
export async function getMarkedInWindows(
  db: UserDrizzle,
  resetHour: number,
  listId?: string | null,
  windows: (number | null)[] = [7, 30, null],
): Promise<MarkedWindow[]> {
  const dayExpr = sqlDayExpr("marked_at", resetHour);
  const listFilter = listId ? sql` WHERE list_id = ${listId}` : sql``;

  const rawRows = (await db.all(
    sql`SELECT ${sql.raw(dayExpr)} as dayLabel, entry_id, kanji_literal, list_id, marked_at
     FROM review_marks
     ${listFilter}
     ORDER BY marked_at DESC`,
  )) as unknown[][];

  type Row = MarkEntry & { dayLabel: string };
  const rows = mapRows<Row>(rawRows, ["dayLabel", "entryId", "kanjiLiteral", "listId", "markedAt"]);

  const today = getLogicalToday(resetHour);
  const result: MarkedWindow[] = [];
  for (const days of windows) {
    const start = days == null ? "" : shiftDay(today, -(days - 1));
    const marks = rows
      .filter((r) => r.dayLabel >= start)
      .map(({ entryId, kanjiLiteral, listId, markedAt }) => ({
        entryId,
        kanjiLiteral,
        listId,
        markedAt,
      }));
    if (marks.length === 0) continue;
    result.push({
      windowLabel: days == null ? "all" : `${days}d`,
      displayLabel: days == null ? "All flagged" : `Last ${days} days`,
      marks,
    });
  }
  return result;
}

/** Get marks grouped by week, Monday to Sunday. */
export async function getMarkedByWeek(
  db: UserDrizzle,
  resetHour: number,
  listId?: string | null,
  weeks: number = 4,
): Promise<MarkedWeek[]> {
  const dayExpr = sqlDayExpr("marked_at", resetHour);
  const listFilter = listId ? sql` AND list_id = ${listId}` : sql``;
  const today = getLogicalToday(resetHour);
  const firstDay = shiftDay(today, -weeks * 7);

  const rawRows = (await db.all(
    sql`SELECT ${sql.raw(dayExpr)} as dayLabel, entry_id, kanji_literal,
            list_id, marked_at
     FROM review_marks
     WHERE ${sql.raw(dayExpr)} >= ${firstDay}
     ${listFilter}
     ORDER BY marked_at DESC`,
  )) as unknown[][];

  type Row = MarkEntry & { dayLabel: string };
  const rows = mapRows<Row>(rawRows, [
    "dayLabel",
    "entryId",
    "kanjiLiteral",
    "listId",
    "markedAt",
  ]).map((row) => ({ ...row, weekLabel: getWeekStart(row.dayLabel) }));

  const thisWeek = getWeekStart(today);

  return groupByKey(rows, "weekLabel", (weekLabel, marks) => ({
    weekLabel,
    displayLabel: weekLabel === thisWeek ? "This Week" : formatWeekDisplay(weekLabel),
    marks,
  }));
}

/** Get marks grouped by month. */
export async function getMarkedByMonth(
  db: UserDrizzle,
  resetHour: number,
  listId?: string | null,
  months: number = 3,
): Promise<MarkedMonth[]> {
  const dayExpr = sqlDayExpr("marked_at", resetHour);
  const listFilter = listId ? sql` AND list_id = ${listId}` : sql``;
  const firstDay = shiftDay(getLogicalToday(resetHour), -months * 31);

  const rawRows = (await db.all(
    sql`SELECT strftime('%Y-%m', ${sql.raw(dayExpr)}) as monthLabel,
            entry_id, kanji_literal,
            list_id, marked_at
     FROM review_marks
     WHERE ${sql.raw(dayExpr)} >= ${firstDay}
     ${listFilter}
     ORDER BY marked_at DESC`,
  )) as unknown[][];

  type Row = {
    monthLabel: string;
    entryId: number;
    kanjiLiteral: string | null;
    listId: string | null;
    markedAt: string;
  };
  const rows = mapRows<Row>(rawRows, [
    "monthLabel",
    "entryId",
    "kanjiLiteral",
    "listId",
    "markedAt",
  ]);

  const monthNames = [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
  ];

  return groupByKey(rows, "monthLabel", (monthLabel, marks) => ({
    monthLabel,
    displayLabel: monthNames[parseInt(monthLabel.slice(5), 10) - 1] ?? monthLabel,
    marks,
  }));
}

/** Get marked entry IDs within a date range (for building study queues). */
export async function getMarkedEntryIds(
  db: UserDrizzle,
  startDate: string,
  endDate: string,
  listId?: string | null,
): Promise<{ entryId: number; kanjiLiteral: string | null }[]> {
  const listFilter = listId ? sql` AND list_id = ${listId}` : sql``;

  const rawRows = (await db.all(
    sql`SELECT DISTINCT entry_id, kanji_literal
     FROM review_marks
     WHERE marked_at >= ${startDate} AND marked_at < ${endDate}
     ${listFilter}`,
  )) as unknown[][];

  return mapRows<{ entryId: number; kanjiLiteral: string | null }>(rawRows, [
    "entryId",
    "kanjiLiteral",
  ]);
}

/** Delete marks older than keepDays. Fire-and-forget on app init. */
export async function cleanupOldMarks(db: UserDrizzle, keepDays: number = 90): Promise<void> {
  await db.run(
    sql`DELETE FROM review_marks WHERE marked_at < datetime('now', '-' || ${keepDays} || ' days')`,
  );
}

// ─── Helpers ───

function groupByKey<TRow extends Record<string, any>, TResult>(
  rows: TRow[],
  keyField: string,
  mapper: (key: string, marks: MarkEntry[]) => TResult,
): TResult[] {
  const map = new Map<string, MarkEntry[]>();
  const order: string[] = [];
  for (const row of rows) {
    const key = row[keyField] as string;
    if (!map.has(key)) {
      map.set(key, []);
      order.push(key);
    }
    map.get(key)!.push({
      entryId: row.entryId,
      kanjiLiteral: row.kanjiLiteral,
      listId: row.listId,
      markedAt: row.markedAt,
    });
  }
  return order.map((key) => mapper(key, map.get(key)!));
}

function formatDayDisplay(dayLabel: string, resetHour: number): string {
  const today = getLogicalToday(resetHour);
  if (dayLabel === today) return "Today";

  const todayDate = new Date(today + "T00:00:00Z");
  const yesterdayDate = new Date(todayDate);
  yesterdayDate.setUTCDate(yesterdayDate.getUTCDate() - 1);
  if (dayLabel === yesterdayDate.toISOString().slice(0, 10)) return "Yesterday";

  return getWeekday(dayLabel) ?? dayLabel;
}

/** The Monday of a day's week. SQLite's `%W` week number would split the week containing New Year. */
function getWeekStart(day: string): string {
  const daysSinceMonday = (new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7;
  return shiftDay(day, -daysSinceMonday);
}

/** Numbers a week by its Monday: "Week 1" starts on the first Monday of the year. */
function formatWeekDisplay(monday: string): string {
  const year = monday.slice(0, 4);
  const daysSinceJan1 = (Date.parse(monday) - Date.parse(`${year}-01-01`)) / 86400000;
  return `Week ${Math.floor(daysSinceJan1 / 7) + 1} (${year})`;
}
