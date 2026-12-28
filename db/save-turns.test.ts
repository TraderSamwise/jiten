import { expect, it } from "vitest";
import { withTurns } from "./save-turns";

it("begins once the statements under way have ended, and holds the next ones back", async () => {
  const log: string[] = [];
  // On web a statement is several messages to the worker, which others can come between.
  const statement = (who: string) => async (sql: string) => {
    log.push(`${who} ${sql} begins`);
    await new Promise((resolve) => setTimeout(resolve, 5));
    log.push(`${who} ${sql} ends`);
    return null as never;
  };
  const statements = (who: string) => ({
    getAllAsync: statement(who),
    getFirstAsync: statement(who),
    runAsync: statement(who),
    sync: () => {},
  });
  const db = withTurns(statements("app"), statements("own"));

  const all: Promise<unknown>[] = [db.getAllAsync("1"), db.alone((own) => own.runAsync("2"))];
  all.push(db.getAllAsync("3"), db.getFirstAsync("4"), db.runAsync("5"));
  await Promise.all(all);

  expect(log.slice(0, 4)).toEqual(["app 1 begins", "app 1 ends", "own 2 begins", "own 2 ends"]);
  expect(log.slice(4, 7)).toEqual(["app 3 begins", "app 4 begins", "app 5 begins"]);
});
