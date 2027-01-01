import { and, eq, inArray, sql } from "drizzle-orm";
import { practiceEvents, practiceSessions, confusionPairs, confusionEvents } from "@/db/schema";
import { generateId } from "@/db/helpers";
import type { UserDrizzle } from "@/db/drizzle";
import { getDayShift } from "./day-boundary";
import { daysOfSession } from "./session-days";

export type PracticeMode =
  | "flashcard"
  | "typing_game"
  | "typing_flashcard"
  | "voice"
  | "context_game"
  | "fill_blank_game"
  | "connect_game"
  // The RTK course's drills (app/(tabs)/learn): one mode per exercise, so the
  // practice history separates recognising a frame from producing it.
  | "rtk_recognise"
  | "rtk_identify"
  | "rtk_assemble"
  | "rtk_write"
  | "rtk_cloze";

interface PracticeEvent {
  /** Given by a caller that may have to take the answer back. */
  id?: string;
  entryId: number;
  kanjiLiteral?: string | null;
  listId?: string | null;
  practiceMode: PracticeMode;
  /** The day reset hour of the settings, by which the answer gets its study day. */
  resetHour: number;
  correct: boolean;
  assisted?: boolean;
  responseMs?: number | null;
  typedAnswer?: string | null;
  sessionId?: string | null;
}

export async function logPracticeEvent(db: UserDrizzle, event: PracticeEvent): Promise<void> {
  const now = new Date();
  await db
    .insert(practiceEvents)
    .values({
      id: event.id ?? generateId(),
      entryId: event.entryId,
      kanjiLiteral: event.kanjiLiteral ?? null,
      listId: event.listId ?? null,
      practiceMode: event.practiceMode,
      correct: event.correct ? 1 : 0,
      assisted: event.assisted ? 1 : 0,
      // Below zero the clock was set back meanwhile, and nobody knows.
      responseMs: event.responseMs != null && event.responseMs >= 0 ? event.responseMs : null,
      typedAnswer: event.typedAnswer ?? null,
      reviewedAt: now.toISOString(),
      dayShift: getDayShift(now, event.resetHour),
      sessionId: event.sessionId ?? null,
    })
    .onConflictDoNothing();
}

/** Takes back an answer the user changed, so it is not counted beside the new one. */
export async function deletePracticeEvent(db: UserDrizzle, id: string): Promise<void> {
  await db.delete(practiceEvents).where(eq(practiceEvents.id, id));
}

/** Takes back the session's last answer to a word, which a list can hold twice. */
export async function deleteSessionAnswer(
  db: UserDrizzle,
  sessionId: string,
  entryId: number,
): Promise<void> {
  const last = db
    .select({ id: practiceEvents.id })
    .from(practiceEvents)
    .where(and(eq(practiceEvents.sessionId, sessionId), eq(practiceEvents.entryId, entryId)))
    .orderBy(sql`rowid DESC`)
    .limit(1);
  await db.delete(practiceEvents).where(inArray(practiceEvents.id, last));
}

function daysOf(sessionId: string) {
  const [before, after] = daysOfSession("?").split("?");
  return sql<string>`${sql.raw(before)}${sessionId}${sql.raw(after)}`;
}

export async function logSessionSummary(
  db: UserDrizzle,
  summary: {
    sessionId: string;
    listId: string;
    practiceMode: PracticeMode;
    startedAt: string;
    durationMs: number;
    /** Without those after help, which are in no accuracy. */
    totalItems: number;
    correctCount: number;
  },
): Promise<void> {
  await db
    .insert(practiceSessions)
    .values({
      id: generateId(),
      sessionId: summary.sessionId,
      listId: summary.listId,
      practiceMode: summary.practiceMode,
      startedAt: summary.startedAt,
      durationMs: Math.max(0, summary.durationMs),
      totalItems: summary.totalItems,
      correctCount: summary.correctCount,
      days: daysOf(summary.sessionId),
    })
    .onConflictDoNothing();
}

export type ConfusionType = "visual_kanji" | "reading" | "meaning";

/** What `takeBackConfusion()` needs. */
export interface RecordedConfusion {
  pairId: string;
  /** Null if it was refused. */
  eventId: string | null;
  isPairTakenBack?: boolean;
}

export async function recordConfusion(
  db: UserDrizzle,
  entryA: { entryId: number; kanjiLiteral?: string | null },
  entryB: { entryId: number; kanjiLiteral?: string | null },
  confusionType: ConfusionType,
  resetHour: number,
  listId?: string,
  practiceMode?: PracticeMode,
): Promise<RecordedConfusion> {
  const at = new Date();
  const now = at.toISOString();
  // Order consistently for dedup
  const [a, b] = entryA.entryId <= entryB.entryId ? [entryA, entryB] : [entryB, entryA];

  // Check if pair already exists
  const existing = await db
    .select({ id: confusionPairs.id })
    .from(confusionPairs)
    .where(
      and(
        eq(confusionPairs.entryIdA, a.entryId),
        eq(confusionPairs.entryIdB, b.entryId),
        eq(confusionPairs.confusionType, confusionType),
        a.kanjiLiteral
          ? eq(confusionPairs.kanjiLiteralA, a.kanjiLiteral)
          : sql`${confusionPairs.kanjiLiteralA} IS NULL`,
        b.kanjiLiteral
          ? eq(confusionPairs.kanjiLiteralB, b.kanjiLiteral)
          : sql`${confusionPairs.kanjiLiteralB} IS NULL`,
      ),
    )
    .limit(1);

  const pairId = existing[0]?.id ?? generateId();
  if (existing.length > 0) {
    await db
      .update(confusionPairs)
      .set({
        // One taken back or deleted keeps its row, and starts again.
        confusionCount: sql`CASE WHEN ${confusionPairs.deletedAt} IS NULL
          THEN ${confusionPairs.confusionCount} ELSE 0 END + 1`,
        deletedAt: null,
        lastConfusedAt: now,
        // The table syncs on updated_at; left null the row never pushes.
        updatedAt: now,
      })
      .where(eq(confusionPairs.id, pairId));
  } else {
    await db
      .insert(confusionPairs)
      .values({
        id: pairId,
        entryIdA: a.entryId,
        kanjiLiteralA: a.kanjiLiteral ?? null,
        entryIdB: b.entryId,
        kanjiLiteralB: b.kanjiLiteral ?? null,
        confusionType,
        confusionCount: 1,
        lastConfusedAt: now,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoNothing();
  }

  // The pair is stored, and whoever takes the answer back has to know of it even if
  // the timestamped event is refused.
  const eventId = await logConfusionEvent(
    db,
    a,
    b,
    confusionType,
    { confusedAt: now, dayShift: getDayShift(at, resetHour) },
    listId,
    practiceMode,
  ).catch((err) => {
    console.warn("could not log the confusion:", err);
    return null;
  });
  return { pairId, eventId };
}

/** Undoes `recordConfusion()`, for an answer that is taken back. If refused, call it again. */
export async function takeBackConfusion(db: UserDrizzle, record: RecordedConfusion): Promise<void> {
  if (!record.isPairTakenBack) {
    const now = new Date().toISOString();
    await db
      .update(confusionPairs)
      .set({
        confusionCount: sql`MAX(${confusionPairs.confusionCount} - 1, 0)`,
        deletedAt: sql`CASE WHEN ${confusionPairs.confusionCount} > 1
          THEN ${confusionPairs.deletedAt} ELSE ${now} END`,
        updatedAt: now,
      })
      .where(eq(confusionPairs.id, record.pairId));
    record.isPairTakenBack = true;
  }
  if (record.eventId) {
    await db.delete(confusionEvents).where(eq(confusionEvents.id, record.eventId));
  }
}

async function logConfusionEvent(
  db: UserDrizzle,
  entryA: { entryId: number; kanjiLiteral?: string | null },
  entryB: { entryId: number; kanjiLiteral?: string | null },
  confusionType: ConfusionType,
  when: { confusedAt: string; dayShift: number },
  listId?: string,
  practiceMode?: PracticeMode,
): Promise<string> {
  const id = generateId();
  await db
    .insert(confusionEvents)
    .values({
      id,
      entryIdA: entryA.entryId,
      kanjiLiteralA: entryA.kanjiLiteral ?? null,
      entryIdB: entryB.entryId,
      kanjiLiteralB: entryB.kanjiLiteral ?? null,
      confusionType,
      listId: listId ?? null,
      practiceMode: practiceMode ?? null,
      ...when,
    })
    .onConflictDoNothing();
  return id;
}
