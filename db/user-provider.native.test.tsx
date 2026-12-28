/**
 * @vitest-environment jsdom
 */
import React from "react";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { createMigratedDb } from "@/test/test-db";
import { likeOpSqlite } from "@/test/native-user-db";
import { UserDatabaseProvider, useUserDb } from "./user-provider.native";

const { open, notifyDbError } = vi.hoisted(() => ({ open: vi.fn(), notifyDbError: vi.fn() }));
vi.mock("@op-engineering/op-sqlite", () => ({ open }));
vi.mock("@/components/GlobalErrorHandler", () => ({ notifyDbError }));
vi.mock("@/components/DbRecoveryScreen", () => ({ setRecoveryDb: vi.fn() }));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

async function openProvider(raw: ReturnType<typeof createMigratedDb>) {
  vi.spyOn(console, "log").mockImplementation(() => {});
  open.mockReturnValue(likeOpSqlite(raw));
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <UserDatabaseProvider userId="local">{children}</UserDatabaseProvider>
  );
  const { result } = renderHook(() => useUserDb(), { wrapper });
  await waitFor(() => expect(result.current).not.toBeNull());
}

it("opens an old database in which two built-in lists, and two books, share a new id", async () => {
  const raw = createMigratedDb();
  raw.exec(`
    PRAGMA user_version = 1000;
    INSERT INTO lists (id, name, is_default, created_at, updated_at)
      VALUES ('one', 'JLPT N5 Words', 1, '', ''), ('two', 'JLPT N5 Words', 1, '', '');
    INSERT INTO list_entries (id, list_id, entry_id, added_at) VALUES ('e', 'two', 1, '');
    INSERT INTO books (id, title, is_default, created_at, updated_at)
      VALUES ('one', 'x', 1, '', ''), ('two', 'x', 1, '', '');
  `);
  await openProvider(raw);

  const ids = (sql: string) => raw.prepare(sql).pluck().all();
  expect(ids("SELECT id FROM lists ORDER BY id")).toEqual(["default-jlpt-n5-words", "two"]);
  expect(ids("SELECT id FROM books ORDER BY id")).toEqual(["default-yume-juuya", "two"]);
  expect(ids("SELECT list_id FROM list_entries")).toEqual(["default-jlpt-n5-words"]);
  expect(ids("SELECT value FROM app_flags WHERE key = 'default_ids_migrated'")).toEqual(["1"]);
  expect(notifyDbError).not.toHaveBeenCalled();
});

it("opens a database that cannot store what a first launch writes", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const raw = createMigratedDb();
  raw.exec(`
    PRAGMA user_version = 1000;
    CREATE TRIGGER disk_full BEFORE INSERT ON app_flags BEGIN SELECT RAISE(ABORT, 'full'); END;
  `);
  await openProvider(raw);

  expect(raw.pragma("foreign_keys", { simple: true })).toBe(1);
  expect(notifyDbError).not.toHaveBeenCalled();
});
