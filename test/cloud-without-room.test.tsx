/**
 * An account for which the host of the cloud has no database, or takes no more requests this month:
 * the real sync, and a cloud that refuses.
 *
 * @vitest-environment jsdom
 */
import fs from "node:fs";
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
import { sync as syncOnce } from "@/db/sync-engine";
import { deleteSelectedData } from "@/db/sync-helpers";
import { getSyncMeta } from "@/db/sync-local";
import { SyncProvider, useSync } from "@/db/sync-provider";
import { SERVER_TABLES } from "@/db/sync-schema";
import { importBackup } from "@/lib/data-backup";
import { SYNC_UNAVAILABLE } from "@/lib/sync-unavailable";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
let db: ReturnType<typeof createTestDb>;
let cloudDb: ReturnType<typeof createTestDb>;
/** What is refused now. */
let refuses: "database" | "writes" | "all" | "growth" | null;
/** Whether the account has a database in the cloud. */
let isMade: boolean;
/** How the server was asked for access. */
let asked: string[];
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
    !/^\s*(SELECT|WITH|PRAGMA)/i.test(typeof statement === "string" ? statement : statement.sql);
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
  isMade = true;
  asked = [];
  vi.stubGlobal("fetch", async (url: string) => {
    asked.push(url.replace("https://api/api/turso-token", ""));
    if (url.endsWith("?existing=1") && !isMade)
      return Response.json({ error: "none", code: "no_database" }, { status: 404 });
    isMade ||= !refuses;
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

describe("an account that has no database in the cloud yet", () => {
  beforeEach(() => void (isMade = false));

  it("gets none while there is nothing to send, and all seems in sync", async () => {
    await startApp();
    await pass(HOUR);
    expect(isMade).toBe(false);
    expect([sync().syncStatus, sync().lastError, sync().isDirty]).toEqual(["idle", null, false]);
    expect(sync().lastSyncAt).not.toBeNull();
    expect(h.triggerDownloads).toHaveBeenCalled();
    expect(told).toEqual([]);
    // No cloud that has it all is noted, or its data would count as sent.
    expect(await getSyncMeta(db, "last_sync_completed_at")).toBeNull();
    expect(new Set(asked)).toEqual(new Set(["?existing=1"]));
    expect(asked.length).toBeLessThanOrEqual(14);
  });

  it("gets one within a minute of the first list, which is then there", async () => {
    await startApp();
    await addList("mine");
    await pass(MINUTE);
    expect([isMade, await lists(cloudDb)]).toEqual([true, ["mine"]]);
  });

  it("gets one for a list that is made while the server is asked", async () => {
    await startApp();
    const ask = fetch;
    let answer!: () => void;
    const held = new Promise<void>((resolve) => (answer = resolve));
    vi.stubGlobal("fetch", async (url: string) => {
      const response = await ask(url);
      await held;
      return response;
    });
    await act(async () => void sync().triggerSync(true));
    await pass(5_000);
    await addList("mine");
    answer();
    await pass(1_000);
    expect([isMade, sync().isDirty]).toEqual([false, true]);
    await pass(MINUTE);
    expect([await lists(cloudDb), sync().isDirty]).toEqual([["mine"], false]);
  });

  it("gets one for what was here before, at the first sync", async () => {
    // Of a build that gave it no date.
    await db.runAsync(
      "INSERT INTO lists (id, name, created_at, updated_at) VALUES ('old', 'old', '1970-01-01T00:00:00.000Z', '1970-01-01T00:00:00.000Z')",
    );
    await startApp();
    await pass(5_000);
    expect([isMade, await lists(cloudDb)]).toEqual([true, ["old"]]);
  });

  it("brings another device's data as soon as there is some", async () => {
    await startApp();
    await pass(10 * MINUTE);
    isMade = true;
    const others = createTestDb();
    await setDataOwner(others, "ann");
    const at = new Date().toISOString();
    await others.runAsync(
      "INSERT INTO lists (id, name, created_at, updated_at) VALUES ('a', 'of the other', ?, ?)",
      [at, at],
    );
    await syncOnce(others, h.cloud as Client, { userId: "ann" });
    await comeBack();
    await pass(5_000);
    expect(await lists(db)).toEqual(["of the other"]);
    others.close();
  });

  it("hears at once what is deleted here, though another device has only just made it", async () => {
    await startApp();
    const others = createTestDb();
    await setDataOwner(others, "ann");
    await others.runAsync(
      `INSERT INTO practice_sessions (id, session_id, practice_mode, started_at, duration_ms,
         total_items, correct_count) VALUES ('s', 's', 'flashcard', ?, 1000, 1, 1)`,
      [new Date(Date.now() - HOUR).toISOString()],
    );
    await syncOnce(others, h.cloud as Client, { userId: "ann" });
    others.close();
    isMade = true;
    const sent = () => cloudDb.getAllAsync("SELECT id FROM practice_sessions");
    expect(await sent()).toHaveLength(1);
    await deleteSelectedData(db, sync().tursoClient, new Set(["practice"]));
    await act(async () => void sync().triggerSync());
    await pass(5_000);
    expect(await sent()).toEqual([]);
  });

  describe.each(["march-2026", "january-2027-compact", "january-2027-columns"])(
    "and a restored backup with old dates (%s)",
    (name) => {
      const file = fs
        .readFileSync(`test/fixtures/backups/${name}.json`, "utf8")
        .replace(/20\d\d-(\d\d-\d\dT)/g, "2019-$1");
      const rows = async (of: typeof db) =>
        Promise.all(
          SERVER_TABLES.map(async (table) => {
            const found = await of.getAllAsync(`SELECT 1 FROM ${table}`).catch(() => []);
            return [table, found.length];
          }),
        );
      const ask = async () => act(async () => void sync().triggerSync());

      it.each([
        ["at once", ask],
        ["if the app ends before", startApp],
        [
          "if there is no connection at first",
          async () => {
            const online = fetch;
            vi.stubGlobal("fetch", async () => {
              throw new TypeError("Network request failed");
            });
            await ask();
            await pass(3 * MINUTE);
            vi.stubGlobal("fetch", online);
            await startApp();
          },
        ],
      ])("gets all of it %s", async (_, goOn) => {
        await startApp();
        await act(async () => void (await sync().withoutSync(() => importBackup(db, file))));
        expect(isMade).toBe(false);
        await goOn();
        await pass(10 * MINUTE);
        expect([isMade, sync().lastError]).toEqual([true, null]);

        // As much as from a device that only restores the file and syncs.
        const [plain, itsCloud] = [createTestDb(), createTestDb()];
        await setDataOwner(plain, "ann");
        await importBackup(plain, file);
        await syncOnce(plain, cloudFor(itsCloud), { userId: "ann" });
        const wanted = await rows(itsCloud);
        expect(wanted).toContainEqual(["list_entries", 3]);
        expect(await rows(cloudDb)).toEqual(wanted);
        plain.close();
        itsCloud.close();
      });
    },
  );

  it("is made anew for a device that has synced, if it is gone, and filled again", async () => {
    isMade = true;
    await startApp();
    await addList("mine");
    await pass(MINUTE);
    isMade = false;
    h.stored.clear();
    h.cloud = refusing(cloudFor((cloudDb = createTestDb())));
    await startApp();
    await pass(11 * MINUTE);
    expect([isMade, await lists(cloudDb), await lists(db)]).toEqual([true, ["mine"], ["mine"]]);
  });

  it("can be deleted, also if the cloud has no room", async () => {
    await startApp();
    refuses = "database";
    await act(() => sync().withoutSync(() => sync().clearCloud()));
    expect([isMade, refusals]).toEqual([false, 0]);
    // What a deletion leaves waits, as the account may be gone at any moment.
    asked = [];
    await addList("after");
    await pass(2 * MINUTE);
    expect(asked).toEqual([]);
  });
});
