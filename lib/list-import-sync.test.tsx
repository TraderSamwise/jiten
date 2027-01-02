/**
 * Importing a list while a sync is writing: the real provider, engine and
 * import on one connection, which can hold only one transaction.
 *
 * @vitest-environment jsdom
 */
import { readFileSync } from "node:fs";
import React from "react";
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cloudFor } from "@/test/local-cloud";
import { createTestDb, withStatements } from "@/test/test-db";

const dbs = vi.hoisted(() => ({ user: null as any, cloud: null as any }));
vi.mock("@/db/turso-client", () => ({
  createTursoClient: () => dbs.cloud,
  isSyncEnabled: () => true,
}));
vi.mock("@/lib/turso-token", () => ({ getCloudAccess: async () => ({ jwt: "token", url: "" }) }));
vi.mock("@/db/user-provider", () => ({ useUserDb: () => dbs.user }));
vi.mock("@/db/provider", () => ({ useDatabase: () => ({ triggerBackgroundDownloads() {} }) }));
vi.mock("@/lib/hydrate-user-stores", () => ({ hydrateUserStores: async () => {} }));

import { setDataOwner } from "@/db/data-owner";
import { SyncProvider, useSync } from "@/db/sync-provider";
import { importListToDb, type JitenExportFile } from "./list-transfer";

const AT = "2026-01-01T00:00:00.000Z";
const file: JitenExportFile = {
  format: "jiten-list-v2",
  exportedAt: AT,
  list: {
    name: "Verbs",
    description: null,
    flashcardMode: "srs",
    frontFaces: ["kanji"],
    backFaces: ["english"],
    autoPlayAudio: false,
  },
  entries: [{ entryId: 1, addedAt: AT }],
};
const names = async () =>
  (await dbs.user.getAllAsync("SELECT name FROM lists ORDER BY name")).map((r: any) => r.name);

let cloud: ReturnType<typeof createTestDb>;
beforeEach(async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  dbs.user = createTestDb();
  await setDataOwner(dbs.user, "user");
  cloud = createTestDb();
  dbs.cloud = cloudFor(cloud);
  await cloud.runAsync(
    "INSERT INTO lists (id, name, created_at, updated_at) VALUES ('c', 'Cloud', ?, ?)",
    [AT, AT],
  );
});
afterEach(() => {
  vi.restoreAllMocks();
  dbs.user.close();
  cloud.close();
});

/** Hold the first sync inside its transaction until released. */
function holdSync() {
  let release!: () => void;
  const writing = vi.fn();
  const held = new Promise<void>((resolve) => (release = resolve));
  let first = true;
  dbs.user = withStatements(dbs.user, (db) => ({
    runAsync: async (sql, params) => {
      const result = await db.runAsync(sql, params);
      if (first && sql === "BEGIN") {
        first = false;
        writing();
        await held;
      }
      return result;
    },
  }));
  return { writing, release };
}

it("waits for the sync, and both finish", async () => {
  const { writing, release } = holdSync();
  const { result, unmount } = renderHook(() => useSync(), {
    wrapper: ({ children }) => (
      <SyncProvider userId="user" isAccountConfirmed getToken={async () => "token"}>
        {children}
      </SyncProvider>
    ),
  });
  await waitFor(() => expect(writing).toHaveBeenCalled());

  let done!: Promise<string>;
  act(() => void (done = result.current.withoutSync(() => importListToDb(dbs.user, file, false))));
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
    release();
    await done;
  });
  expect(await names()).toEqual(["Cloud", "Verbs"]);
  expect(await dbs.user.getAllAsync("SELECT entry_id FROM list_entries")).toEqual([
    { entry_id: 1 },
  ]);
  unmount();
});

// As in study-wiring.test.ts: the tests of the pages have no real sync, so the call is checked here.
it("is how the app imports, from a button and from a file that was opened", () => {
  const hook = readFileSync("hooks/useListImport.ts", "utf8");
  expect(hook).toMatch(/await withoutSync\(\(\) =>\s*importListToDb\(/);
  for (const page of ["app/(tabs)/lists/index.tsx", "app/import-file.tsx"]) {
    const text = readFileSync(page, "utf8");
    expect(text).toMatch(/importList\b.* = useListImport\(/);
    expect(text).not.toContain("importListToDb");
  }
});

it("leaves no empty list behind if it cannot start", async () => {
  await dbs.user.runAsync("BEGIN");
  await expect(importListToDb(dbs.user, file, false)).rejects.toThrow(/transaction/);
  await dbs.user.runAsync("COMMIT");
  expect(await names()).toEqual([]);
});
