import { isHeld, noteRunning } from "./quiet";
import type { WrappedUserDb } from "./user-db";

type Statements = Omit<WrappedUserDb, "alone">;

/**
 * The database as the app sees it: what it asks for while `alone` runs waits for the end.
 * All share one connection, so a save would join the transaction open there and be undone
 * with it, and a read that finds no room can end it. `own` is what that work runs on.
 */
export function withTurns(
  app: Statements,
  own: Statements,
): WrappedUserDb & { noTurn: () => Promise<void> } {
  let turn: Promise<unknown> | null = null;
  const running = new Set<Promise<unknown>>();
  const ownDb: WrappedUserDb = { ...own, alone: (work) => work(ownDb) };

  /** Settles once no `alone` runs, after what had been waiting for it has started. */
  const noTurn = async () => {
    while (turn) await turn;
  };
  const inTurn = async <T>(statement: () => Promise<T>): Promise<T> => {
    // Not `noTurn()`: with no step in between, `alone` sees this as under way at once.
    while (turn ?? isHeld()) await (turn ?? isHeld());
    const result = noteRunning(statement());
    running.add(result);
    try {
      return await result;
    } finally {
      running.delete(result);
    }
  };

  return {
    ...app,
    noTurn,
    getAllAsync: (sql, params) => inTurn(() => app.getAllAsync(sql, params)),
    getFirstAsync: (sql, params) => inTurn(() => app.getFirstAsync(sql, params)),
    runAsync: (sql, params) => inTurn(() => app.runAsync(sql, params)),
    alone: async (work) => {
      while (turn ?? isHeld()) await (turn ?? isHeld());
      // Statements already under way end first: on web one takes several steps.
      const working = Promise.allSettled(running).then(() => work(ownDb));
      const ended = working.then(
        () => {},
        () => {},
      );
      turn = noteRunning(ended);
      try {
        return await working;
      } finally {
        turn = null;
      }
    },
  };
}
