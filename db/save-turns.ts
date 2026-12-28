import type { WrappedUserDb } from "./user-db";

type Statements = Omit<WrappedUserDb, "alone">;

/**
 * The database as the app sees it: a save made while `alone` runs waits for its end.
 * All saves share one connection, so it would become part of whatever transaction is
 * open there, and be undone with it. `own` is what that work itself runs on.
 */
export function withTurns(app: Statements, own: Statements): WrappedUserDb {
  let turn: Promise<unknown> | null = null;
  const ownDb: WrappedUserDb = { ...own, alone: (work) => work(ownDb) };
  return {
    ...app,
    runAsync: async (sql, params) => {
      while (turn) await turn;
      return app.runAsync(sql, params);
    },
    alone: async (work) => {
      while (turn) await turn;
      const working = work(ownDb);
      const ended = working.then(
        () => {},
        () => {},
      );
      turn = ended;
      try {
        return await working;
      } finally {
        turn = null;
      }
    },
  };
}
