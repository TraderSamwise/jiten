import type { UserDrizzle } from "@/db/drizzle";
import { logSessionSummary, type PracticeMode } from "./practice-logger";

/** The answers of one game so far, for its line under the recent sessions. */
export interface GameSession {
  id: string;
  startedAt: number;
  correct: number;
  wrong: number;
  /** Right after help, which is practice but says nothing of what the player knows. */
  helped: number;
}

export const beginGameSession = (): GameSession => ({
  id: Date.now().toString(36) + Math.random().toString(36).substring(2, 9),
  startedAt: Date.now(),
  ...{ correct: 0, wrong: 0, helped: 0 },
});

/** With -1 an answer is taken back. */
export function countAnswer(
  session: GameSession,
  { correct, assisted = false }: { correct: boolean; assisted?: boolean },
  by: 1 | -1 = 1,
) {
  session[!correct ? "wrong" : assisted ? "helped" : "correct"] += by;
}

/** Stores a game that was ended or left, if it has an answer. Says whether it did. */
export async function storeGameSession(
  db: UserDrizzle,
  { id, startedAt, correct, wrong, helped }: GameSession,
  {
    playedMs = Date.now() - startedAt,
    ...game
  }: { listId: string; practiceMode: PracticeMode; playedMs?: number },
): Promise<boolean> {
  if (correct + wrong + helped === 0) return false;
  await logSessionSummary(db, {
    ...game,
    sessionId: id,
    // Less the pauses, so that the two give when it ended, by which the sync finds it.
    startedAt: new Date(Date.now() - playedMs).toISOString(),
    durationMs: playedMs,
    totalItems: correct + wrong,
    correctCount: correct,
  });
  return true;
}
