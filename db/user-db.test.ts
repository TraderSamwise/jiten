import { beforeEach, describe, expect, test, vi } from "vitest";

const notifyDbError = vi.fn();

vi.mock("@/components/GlobalErrorHandler", () => ({
  notifyDbError: (...args: unknown[]) => notifyDbError(...args),
}));

import { isUserDbError } from "./db-errors";
import { wrapUserDb } from "./user-db";

function createRejectingDb(error: Error) {
  return {
    executeSync: () => ({ rows: [{ count_changes: 1 }], rowsAffected: 0 }),
    execute: vi.fn().mockRejectedValue(error),
    sync: vi.fn(),
  } as any;
}

describe("wrapUserDb", () => {
  beforeEach(() => {
    notifyDbError.mockClear();
  });

  test("reports live database query failures to global recovery", async () => {
    const err = new Error("SQLITE_ERROR");
    const db = createRejectingDb(err);
    const wrapped = wrapUserDb(db);

    await expect(wrapped.getFirstAsync("SELECT 1")).rejects.toThrow("SQLITE_ERROR");

    expect(notifyDbError).toHaveBeenCalledWith(err, "SELECT 1");
  });

  test.each(["getAllAsync", "getFirstAsync", "runAsync"] as const)(
    "lets an error of %s be known as one of the user's database, also to who is alone with it",
    async (name) => {
      const errors = [new Error("one"), new Error("two")];
      const wrapped = wrapUserDb({
        ...createRejectingDb(errors[0]),
        execute: vi.fn().mockRejectedValueOnce(errors[0]).mockRejectedValueOnce(errors[1]),
      });
      await wrapped[name]("SELECT 1").catch(() => {});
      await wrapped.alone((own) => own[name]("SELECT 1")).catch(() => {});
      expect(errors.map(isUserDbError)).toEqual([true, true]);
    },
  );

  test("does not report closed database query failures to global recovery", async () => {
    const err = new Error("Null connection");
    const db = createRejectingDb(err);
    const wrapped = wrapUserDb(db);

    await expect(
      wrapped.getFirstAsync("SELECT value FROM sync_meta WHERE key = ?"),
    ).rejects.toThrow("Null connection");

    expect(notifyDbError).not.toHaveBeenCalled();
  });
});
