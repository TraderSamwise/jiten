/**
 * @vitest-environment jsdom
 */
import React from "react";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import Database from "better-sqlite3";
import { createMigratedDb } from "@/test/test-db";
import { likeOpSqlite } from "@/test/native-user-db";
import { UserDatabaseProvider, useUserDb } from "./user-provider.native";

const { open, notifyDbError } = vi.hoisted(() => ({ open: vi.fn(), notifyDbError: vi.fn() }));
vi.mock("@op-engineering/op-sqlite", () => ({ open }));
vi.mock("@/components/GlobalErrorHandler", () => ({ notifyDbError }));
vi.mock("expo-file-system");
vi.mock("@/components/CoverApp", () => ({ CoverApp: ({ children }: any) => children }));
vi.mock("expo-file-system/legacy");
vi.mock("@/components/DbRecoveryScreen", () => ({}));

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

it("drops the indexes that are not needed any more, also after an older build made them again", async () => {
  let raw = createMigratedDb();
  const DROPPED = ["idx_list_entries_list", "idx_review_logs_card"];
  const there = () =>
    raw
      .prepare("SELECT name FROM sqlite_master WHERE name IN (?, ?) ORDER BY name")
      .pluck()
      .all(...DROPPED);
  const makeThem = () =>
    raw.exec(`CREATE INDEX idx_list_entries_list ON list_entries(list_id);
      CREATE INDEX idx_review_logs_card ON review_logs(card_id);`);
  raw.exec(`DROP INDEX idx_practice_events_clock; DROP INDEX idx_practice_events_session;
    INSERT INTO sync_meta VALUES ('compared_at_version', '7');`);
  const version = raw.pragma("user_version", { simple: true }) as number;
  raw.pragma(`user_version = ${version - 4}`);
  makeThem();
  expect(there()).toEqual(DROPPED);

  await openProvider(raw);
  expect(there()).toEqual([]);
  expect(raw.pragma("user_version", { simple: true })).toBe(version);
  // No row was changed, so the next sync has nothing to compare for it.
  const compared = raw.prepare("SELECT value FROM sync_meta WHERE key = 'compared_at_version'");
  expect(compared.pluck().get()).toBe("7");

  const file = raw.serialize();
  cleanup();
  raw = new Database(file);
  makeThem();
  await openProvider(raw);
  expect(there()).toEqual([]);
});

it("opens as up to date if an index could not be dropped", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const raw = createMigratedDb();
  raw.exec("CREATE INDEX idx_review_logs_card ON review_logs(card_id)");
  const version = raw.pragma("user_version", { simple: true }) as number;
  raw.pragma(`user_version = ${version - 1}`);
  const prepare = raw.prepare.bind(raw);
  vi.spyOn(raw, "prepare").mockImplementation((sql: string) => {
    if (sql.startsWith("DROP INDEX")) throw new Error("disk I/O error");
    return prepare(sql);
  });
  await openProvider(raw);
  expect(raw.pragma("user_version", { simple: true })).toBe(version);
  expect(warn).toHaveBeenCalledWith(
    expect.stringContaining("idx_review_logs_card"),
    expect.anything(),
  );
  expect(notifyDbError).not.toHaveBeenCalled();
});
