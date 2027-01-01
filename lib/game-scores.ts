import { and, desc, eq, gt, gte, lt, max, or } from "drizzle-orm";
import { gameScores } from "@/db/schema";
import { generateId } from "@/db/helpers";
import type { UserDrizzle } from "@/db/drizzle";
import { TIMED_DURATIONS, type GameMode, type TimedDuration } from "@/lib/connect-game/types";

export interface GameScoreRecord {
  listId: string;
  gameType: string; // "connect" | "typing" etc.
  gameMode: string; // scoredMode()
  speedPreset: string; // "easy" | "normal" | "hard"
  score: number;
  matchesMade: number;
  triplesMade: number;
  maxCombo: number;
  accuracy: number; // 0-100
  durationMs: number;
}

export async function saveGameScore(db: UserDrizzle, record: GameScoreRecord): Promise<void> {
  await db
    .insert(gameScores)
    .values({
      id: generateId(),
      listId: record.listId,
      gameType: record.gameType,
      gameMode: record.gameMode,
      speedPreset: record.speedPreset,
      score: record.score,
      matchesMade: record.matchesMade,
      triplesMade: record.triplesMade,
      maxCombo: record.maxCombo,
      accuracy: record.accuracy,
      durationMs: Math.max(0, record.durationMs),
      playedAt: new Date().toISOString(),
    })
    .onConflictDoNothing();
}

/** As what a game is stored: one of 60 seconds is no match for one of 120. */
export const scoredMode = (mode: GameMode, duration: TimedDuration) =>
  mode === "timed" ? `timed-${duration}` : mode;

/**
 * Until January 2027 a timed game was stored without its duration. It was stored only if it was
 * played to the end, so the time it took tells which it was.
 */
function isMode(gameMode: string) {
  const duration = TIMED_DURATIONS.find((seconds) => gameMode === `timed-${seconds}`);
  if (!duration) return eq(gameScores.gameMode, gameMode);
  const next = TIMED_DURATIONS[TIMED_DURATIONS.indexOf(duration) + 1] ?? Infinity;
  const isOld = and(
    eq(gameScores.gameMode, "timed"),
    gte(gameScores.durationMs, duration * 1000),
    next === Infinity ? undefined : lt(gameScores.durationMs, next * 1000),
  );
  return or(eq(gameScores.gameMode, gameMode), isOld);
}

/** Null without a game that had points. */
export async function getHighScore(
  db: UserDrizzle,
  listId: string,
  gameType: string,
  gameMode: string,
  speedPreset: string,
): Promise<number | null> {
  const result = await db
    .select({ maxScore: max(gameScores.score) })
    .from(gameScores)
    .where(
      and(
        eq(gameScores.listId, listId),
        eq(gameScores.gameType, gameType),
        isMode(gameMode),
        eq(gameScores.speedPreset, speedPreset),
        gt(gameScores.score, 0),
      ),
    );
  return result[0]?.maxScore ?? null;
}

export async function getRecentScores(
  db: UserDrizzle,
  listId: string,
  gameType: string,
  limit = 10,
): Promise<GameScoreRecord[]> {
  const rows = await db
    .select({
      listId: gameScores.listId,
      gameType: gameScores.gameType,
      gameMode: gameScores.gameMode,
      speedPreset: gameScores.speedPreset,
      score: gameScores.score,
      matchesMade: gameScores.matchesMade,
      triplesMade: gameScores.triplesMade,
      maxCombo: gameScores.maxCombo,
      accuracy: gameScores.accuracy,
      durationMs: gameScores.durationMs,
    })
    .from(gameScores)
    .where(and(eq(gameScores.listId, listId), eq(gameScores.gameType, gameType)))
    .orderBy(desc(gameScores.playedAt))
    .limit(limit);
  return rows;
}
