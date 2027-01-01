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
