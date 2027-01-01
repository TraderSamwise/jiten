/**
 * An account for which the host of the cloud has no database, or takes no more requests this month:
 * the real sync, and a cloud that refuses.
 *
 * @vitest-environment jsdom
 */
import React, { useEffect } from "react";
import { act, cleanup, render } from "@testing-library/react";
import { AppState } from "react-native";
import { LibsqlError, type Client } from "@libsql/client/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cloudFor } from "./local-cloud";
import { sessionTokenOf } from "./session-token";
import { createTestDb } from "./test-db";

const h = vi.hoisted(() => ({
  db: null as unknown,
  cloud: null as unknown,
  stored: new Map<string, string>(),
  triggerDownloads: vi.fn(),
}));
vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: async (key: string) => h.stored.get(key) ?? null,
    setItem: async (key: string, value: string) => void h.stored.set(key, value),
    removeItem: async (key: string) => void h.stored.delete(key),
  },
}));
vi.mock("@/db/user-provider", () => ({ useUserDb: () => h.db }));
vi.mock("@/db/provider", () => ({
  useDatabase: () => ({ dictDb: null, triggerBackgroundDownloads: h.triggerDownloads }),
}));
vi.mock("@/lib/hydrate-user-stores", () => ({ hydrateUserStores: async () => {} }));
vi.mock("@/lib/env", () => ({ env: { API_BASE_URL: "https://api" } }));
vi.mock("@/db/turso-client", () => ({
  isSyncEnabled: () => true,
  REQUEST_LIMIT_MS: 120_000,
  createTursoClient: () => h.cloud,
}));
vi.stubGlobal("React", React);

import { setDataOwner } from "@/db/data-owner";
import { getSyncMeta } from "@/db/sync-local";
import { SyncProvider, useSync } from "@/db/sync-provider";
import { SYNC_UNAVAILABLE } from "@/lib/sync-unavailable";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
let db: ReturnType<typeof createTestDb>;
let cloudDb: ReturnType<typeof createTestDb>;
/** What is refused now. */
let refuses: "database" | "writes" | "all" | "growth" | null;
/** How often the server or the cloud was asked and refused. */
let refusals: number;
/** What the banner said. */
let told: string[];
const shown = { current: null as unknown as ReturnType<typeof useSync> };
const sync = () => shown.current;

function Banner() {
  const sync = useSync();
  const { syncStatus, lastError } = sync;
  useEffect(() => void (shown.current = sync));
  useEffect(() => void (syncStatus === "error" && told.push(lastError!)), [syncStatus, lastError]);
  return null;
}
async function pass(ms: number) {
  for (let passed = 0; passed < ms; passed += 5_000)
    await act(() => vi.advanceTimersByTimeAsync(5_000));
}
async function startApp() {
  cleanup();
  render(
    <SyncProvider userId="ann" isAccountConfirmed getToken={async () => sessionTokenOf("ann")}>
      <Banner />
    </SyncProvider>,
  );
  await pass(5_000);
}
const comeBack = async () => {
  const app = AppState as unknown as { _simulateChange: (state: string) => void };
  await act(async () => app._simulateChange("background"));
  await pass(MINUTE);
  await act(async () => app._simulateChange("active"));
  await pass(5_000);
};
const lists = async (of: typeof db) =>
  (await of.getAllAsync<{ name: string }>("SELECT name FROM lists")).map(({ name }) => name);
async function addList(name: string) {
  const at = new Date().toISOString();
  await db.runAsync("INSERT INTO lists (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)", [
    ...[name, name, at, at],
  ]);
  await act(async () => sync().markDirty());
}

/** As libsql gives it on, in the documented words of the host. */
function refusing(cloud: Client): Client {
  const isWrite = (statement: string | { sql: string }) =>
    !/^\s*(SELECT|PRAGMA)/i.test(typeof statement === "string" ? statement : statement.sql);
  const check = (statements: (string | { sql: string })[]) => {
    const refusesWrites = refuses === "writes" || refuses === "growth";
    if (refuses !== "all" && !(refusesWrites && statements.some(isWrite))) return;
    refusals++;
    if (refuses === "growth")
      throw new LibsqlError("SQLite error: database or disk is full", "SQLITE_FULL");
    throw new LibsqlError("Operation was blocked", "BLOCKED");
  };
  return {
    execute: async (statement: any) => (check([statement]), cloud.execute(statement)),
    batch: async (statements: any) => (check(statements), cloud.batch(statements)),
    migrate: async (statements: any) => (check(statements), cloud.migrate(statements)),
  } as unknown as Client;
}

beforeEach(async () => {
  vi.useFakeTimers();
  for (const level of ["log", "warn", "error"] as const)
    vi.spyOn(console, level).mockImplementation(() => {});
  h.stored.clear();
  h.db = db = createTestDb();
  await setDataOwner(db, "ann");
  cloudDb = createTestDb();
  h.cloud = refusing(cloudFor(cloudDb));
  refuses = null;
  refusals = 0;
  told = [];
  vi.stubGlobal("fetch", async () => {
    if (refuses !== "database") return Response.json({ jwt: "token", url: "libsql://ann" });
    refusals++;
    const answer = { error: SYNC_UNAVAILABLE, code: "sync_unavailable" };
    return Response.json(answer, { status: 503 });
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe.each(["database", "writes", "all"] as const)("if the cloud refuses (%s)", (what) => {
  beforeEach(async () => {
    await startApp();
    refuses = what;
    // Else the access of before is still good.
    if (what === "database") h.stored.clear();
    if (what === "database") await startApp();
    await addList("mine");
  });

  it("says so once, asks less and less, and keeps what is here", async () => {
    await pass(HOUR);
    expect(told).toEqual([SYNC_UNAVAILABLE]);
    const inAnHour = refusals;
    for (let i = 0; i < 5; i++) await comeBack();
    for (let i = 0; i < 5; i++) await startApp();
    await pass(23 * HOUR);
    expect(told).toEqual([SYNC_UNAVAILABLE]);
    // A sync can be refused twice, as it then asks for the texts of books.
    expect(inAnHour).toBeLessThanOrEqual(14);
    expect(refusals - inAnHour).toBeLessThanOrEqual(14);
    expect(await lists(db)).toEqual(["mine"]);
  });

  it("lets the downloads begin at a start that does not ask, and has the reason for Settings", async () => {
    await pass(HOUR);
    const before = refusals;
    h.triggerDownloads.mockClear();
    await startApp();
    expect(h.triggerDownloads).toHaveBeenCalledOnce();
    expect(sync().lastError).toBe(SYNC_UNAVAILABLE);
    expect(refusals).toBe(before);
  });

  it("tries at once and says it again if the user asks", async () => {
    await pass(10 * MINUTE);
    const before = refusals;
    await act(async () => void sync().triggerSync(true));
    await pass(5_000);
    expect(refusals).toBeGreaterThan(before);
    expect(told).toEqual([SYNC_UNAVAILABLE, SYNC_UNAVAILABLE]);
  });

  it("sends everything by itself within 6 hours once there is room", async () => {
    await pass(24 * HOUR);
    refuses = null;
    await pass(6 * HOUR + MINUTE);
    expect(await lists(cloudDb)).toEqual(["mine"]);
    expect([sync().lastError, sync().isDirty]).toEqual([null, false]);
    await addList("another");
    await pass(MINUTE);
    expect(await lists(cloudDb)).toEqual(["mine", "another"]);
    // And it is news again the next time.
    told = [];
    refuses = "all";
    await addList("a third");
    await pass(2 * MINUTE);
    expect(told).toEqual([SYNC_UNAVAILABLE]);
  });
});

it("says it to who only comes for short visits", async () => {
  refuses = "database";
  await startApp();
  for (let i = 0; i < 3; i++) {
    await pass(50_000);
    cleanup();
    await pass(8 * HOUR);
    await startApp();
  }
  expect(told).toEqual([SYNC_UNAVAILABLE]);
});

it("does not count what it says as the app is left", async () => {
  await startApp();
  refuses = "all";
  const app = AppState as unknown as { currentState: string; _simulateChange: (s: string) => void };
  const at = new Date().toISOString();
  await db.runAsync(
    "INSERT INTO lists (id, name, created_at, updated_at) VALUES ('a', 'a', ?, ?)",
    [...[at, at]],
  );
  await act(async () => sync().markDirty());
  app.currentState = "background";
  await act(async () => app._simulateChange("background"));
  await pass(5_000);
  // Steps within one `act` are drawn as one, so this looks at what is noted.
  const isTold = async () => JSON.parse((await getSyncMeta(db, "sync_unavailable"))!).isTold;
  expect([refusals > 0, await isTold()]).toEqual([true, false]);
  app.currentState = "active";
  await pass(2 * MINUTE);
  expect(await isTold()).toBe(true);
});

it("tells who has used up their space, keeps what is here, and still brings what others sent", async () => {
  await startApp();
  await addList("before");
  await pass(MINUTE);
  refuses = "growth";
  await addList("mine");
  await pass(HOUR);
  expect(new Set(told)).toEqual(
    new Set([expect.stringMatching(/^Your space in the cloud is full/)]),
  );
  expect(sync().lastError).toMatch(/Please write to us/);
  const at = new Date().toISOString();
  await cloudDb.runAsync(
    "INSERT INTO lists (id, name, created_at, updated_at) VALUES ('other', 'other', ?, ?)",
    [at, at],
  );
  await cloudDb.runAsync(
    "UPDATE sync_meta SET value = CAST(value AS INTEGER) + 1 WHERE key = 'push_version'",
  );
  await startApp();
  await pass(HOUR);
  expect((await lists(db)).sort()).toEqual(["before", "mine", "other"]);
  expect((await lists(cloudDb)).sort()).toEqual(["before", "other"]);
  // Once there is room, or the limit is raised.
  refuses = null;
  await pass(MINUTE);
  expect((await lists(cloudDb)).sort()).toEqual(["before", "mine", "other"]);
  expect(sync().lastError).toBeNull();
});
