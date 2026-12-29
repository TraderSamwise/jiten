// @vitest-environment jsdom

import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { DbRecoveryScreen, setRecoveryDb } from "@/components/DbRecoveryScreen";
import { createTestDb } from "@/test/test-db";

vi.stubGlobal("React", React);
vi.mock("react-native", async () => ({
  ...(await vi.importActual<object>("react-native")),
  ...(await vi.importActual<object>("react-native-web")),
}));
vi.mock("expo-sqlite", () => ({}));
vi.mock("@/lib/backup-file", () => ({ saveBackupFile: async () => {} }));

afterEach(() => {
  cleanup();
  setRecoveryDb(null);
});

it.each([
  ["just now", 0],
  ["2h ago", -2 * 60 * 60_000],
  // The clock was ahead at the time.
  ["some time ago", 3 * 24 * 60 * 60_000],
])("says %s for a last sync that far from now", async (said, distance) => {
  const db = createTestDb();
  await db.runAsync("INSERT INTO sync_meta (key, value) VALUES ('last_sync_completed_at', ?)", [
    new Date(Date.now() + distance).toISOString(),
  ]);
  setRecoveryDb(db);
  render(<DbRecoveryScreen error={{ message: "broken", source: "test" }} onDismiss={() => {}} />);
  expect(await screen.findByText(new RegExp(`last synced ${said},`))).toBeTruthy();
  db.close();
});
