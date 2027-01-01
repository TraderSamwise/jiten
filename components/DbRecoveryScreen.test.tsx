// @vitest-environment jsdom

import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import {
  DbRecoveryScreen,
  setRecoveryDb,
  setRecoverySignedIn,
} from "@/components/DbRecoveryScreen";
import { setDataOwner } from "@/db/data-owner";
import { createTestDb } from "@/test/test-db";

vi.stubGlobal("React", React);
vi.mock("react-native", async () => ({
  ...(await vi.importActual<object>("react-native")),
  ...(await vi.importActual<object>("react-native-web")),
}));
vi.mock("expo-sqlite", () => ({}));
vi.mock("@/lib/backup-file", () => ({ makeBackupFile: async () => {} }));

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
  await setDataOwner(db, "ann");
  await db.runAsync("INSERT INTO sync_meta (key, value) VALUES ('last_sync_completed_at', ?)", [
    new Date(Date.now() + distance).toISOString(),
  ]);
  setRecoveryDb(db);
  render(<DbRecoveryScreen error={{ message: "broken", source: "test" }} onDismiss={() => {}} />);
  expect(await screen.findByText(new RegExp(`last synced ${said},`))).toBeTruthy();
  db.close();
});

it.each([true, false])(
  "promises no copy in the cloud for data of an account of another instance (signed in: %s)",
  async (isSignedIn) => {
    const db = createTestDb();
    await db.runAsync(
      "INSERT INTO sync_meta (key, value) VALUES ('data_owner', 'ann@another'), ('last_sync_completed_at', ?)",
      [new Date().toISOString()],
    );
    setRecoveryDb(db);
    setRecoverySignedIn(isSignedIn);
    render(<DbRecoveryScreen error={{ message: "broken", source: "test" }} onDismiss={() => {}} />);
    expect(await screen.findByText(/There is no cloud backup/)).toBeTruthy();
    expect(screen.getByText(/will permanently delete all local data/)).toBeTruthy();
    expect(
      screen.queryByText(/Force Sync|restore .*from (the )?cloud|stays in the cloud/),
    ).toBeNull();
    db.close();
  },
);
