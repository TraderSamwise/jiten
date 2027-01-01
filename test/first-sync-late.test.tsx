// @vitest-environment jsdom

/** What somebody reads who has signed in, and whose data has not come yet: the real sync. */
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cloudFor } from "./local-cloud";
import { sessionTokenOf } from "./session-token";
import { createTestDb } from "./test-db";

const h = vi.hoisted(() => ({
  db: null as unknown,
  cloud: null as unknown,
  stored: new Map<string, string>(),
  segments: ["(tabs)", "lists"],
  files: [] as { state: string }[],
  bottom: 34,
  announced: [] as string[],
}));
vi.mock("react-native", async () => {
  const { AppState } = await vi.importActual<any>("./__mocks__/react-native");
  const web = await vi.importActual<any>("react-native-web");
  return { ...web, AppState, Platform: { ...web.Platform, OS: "ios" } };
});
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ bottom: h.bottom }),
}));
vi.mock("@react-navigation/native", () => ({ useIsFocused: () => true }));
vi.mock("expo-router", () => ({ useSegments: () => h.segments }));
vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: async (key: string) => h.stored.get(key) ?? null,
    setItem: async (key: string, value: string) => void h.stored.set(key, value),
    removeItem: async (key: string) => void h.stored.delete(key),
  },
}));
vi.mock("@/lib/announce", () => ({ announce: (text: string) => h.announced.push(text) }));
vi.mock("@/db/user-provider", () => ({ useUserDb: () => h.db }));
vi.mock("@/db/provider", () => ({
  useDatabase: () => ({ triggerBackgroundDownloads() {}, backgroundStatus: h.files }),
}));
vi.mock("@/lib/hydrate-user-stores", () => ({ hydrateUserStores: async () => {} }));
vi.mock("@/lib/env", () => ({ env: { API_BASE_URL: "https://api" } }));
vi.mock("@/db/turso-client", () => ({
  isSyncEnabled: () => true,
  REQUEST_LIMIT_MS: 120_000,
  createTursoClient: () => h.cloud,
}));
vi.stubGlobal("React", React);

import { FirstSyncNotice } from "@/components/FirstSyncNotice";
import { setDataOwner } from "@/db/data-owner";
import { getSyncMeta } from "@/db/sync-local";
import { SyncProvider, useSync } from "@/db/sync-provider";
import { noteNothingElsewhere } from "@/lib/nothing-elsewhere";

const lists = async (of: ReturnType<typeof createTestDb>) =>
  (await of.getAllAsync<{ name: string }>("SELECT name FROM lists")).map(({ name }) => name);
const line = () => screen.queryByText(/are not here yet/);
const Reason = () => {
  const { lastError, replaceWithCloud } = useSync();
  return <p onClick={() => replaceWithCloud().catch(() => {})}>{lastError ?? "No error"}</p>;
};
const app = () => (
  <SyncProvider userId="ann" isAccountConfirmed getToken={async () => sessionTokenOf("ann")}>
    <FirstSyncNotice />
    <Reason />
  </SyncProvider>
);
async function pass(seconds: number) {
  for (let passed = 0; passed < seconds; passed++)
    await act(() => vi.advanceTimersByTimeAsync(1_000));
}

let db: ReturnType<typeof createTestDb>;
let answer: () => Response;
/** Whether the cloud cannot be reached for a statement. */
let isLost: (sql: string) => Promise<boolean> | boolean;
const losing = (cloud: object) =>
  Object.fromEntries(
    Object.entries(cloud).map(([name, send]) => [
      name,
      async (given: any) => {
        for (const each of [given].flat()) if (await isLost(each.sql ?? each)) isOffline();
        return send(given);
      },
    ]),
  );
const isReached = () => Response.json({ jwt: "token", url: "libsql://ann" });
const isOffline = () => {
  throw new TypeError("Network request failed");
};

beforeEach(async () => {
  vi.useFakeTimers();
  for (const level of ["log", "warn", "error"] as const)
    vi.spyOn(console, level).mockImplementation(() => {});
  h.stored.clear();
  Object.assign(h, { segments: ["(tabs)", "lists"], files: [], bottom: 34, announced: [] });
  h.db = db = createTestDb();
  const cloudDb = createTestDb();
  await cloudDb.runAsync(
    "INSERT INTO lists (id, name, created_at, updated_at) VALUES ('l', 'from the cloud', ?, ?)",
    ["2026-01-01T00:00:00.000Z", "2026-01-01T00:00:00.000Z"],
  );
  h.cloud = losing(cloudFor(cloudDb));
  isLost = () => false;
  answer = isOffline;
  vi.stubGlobal("fetch", async () => answer());
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("reads that it is still to come, until it has come by itself", async () => {
  render(app());
  await pass(2);
  expect(line()).not.toBeNull();
  await pass(60);
  expect(line()).not.toBeNull();
  answer = isReached;
  await pass(32);
  expect(line()).toBeNull();
  expect(await lists(db)).toEqual(["from the cloud"]);

  // Later it is only the latest that is missing.
  cleanup();
  h.stored.clear();
  answer = isOffline;
  render(app());
  await pass(60);
  expect(line()).toBeNull();
});

it("reads nothing of it with an account that was made on this device and never synced", async () => {
  await noteNothingElsewhere("ann");
  for (let start = 0; start < 2; start++) {
    cleanup();
    render(app());
    await pass(60);
    expect(line()).toBeNull();
  }
  answer = isReached;
  await pass(32);
  expect(h.stored.has("nothing_elsewhere_ann")).toBe(false);
});

it("reads nothing of it once the server has said that there is nothing yet, nor at later starts", async () => {
  answer = () => Response.json({ error: "none", code: "no_database" }, { status: 404 });
  render(app());
  await pass(5);
  expect(line()).toBeNull();
  for (let start = 0; start < 2; start++) {
    cleanup();
    answer = isOffline;
    render(app());
    await pass(60);
    expect(line()).toBeNull();
  }
});

it("no longer reads it once there is a connection and nothing in the cloud", async () => {
  render(app());
  await pass(2);
  expect(line()).not.toBeNull();
  answer = () => Response.json({ error: "none", code: "no_database" }, { status: 404 });
  await pass(32);
  expect(line()).toBeNull();
});

it("reads it though another account was made here", async () => {
  await noteNothingElsewhere("ben");
  render(app());
  await pass(2);
  expect(line()).not.toBeNull();
});

it("can have it tried at once, and reads why it does not work", async () => {
  render(app());
  await pass(2);
  await act(async () => void fireEvent.click(screen.getByText("Try again now")));
  await pass(2);
  expect(screen.getByText("There is no connection to the cloud.")).toBeTruthy();
  expect(line()).not.toBeNull();
  answer = isReached;
  await act(async () => void fireEvent.click(screen.getByText("Try again now")));
  await pass(2);
  expect(line()).toBeNull();
  expect(await lists(db)).toEqual(["from the cloud"]);
});

it("reads nothing of it while the database of a new account is being made", async () => {
  answer = () => Response.json({}, { status: 503 });
  render(app());
  await pass(20);
  expect(line()).toBeNull();
  await pass(40);
  expect(line()).not.toBeNull();
});

it("reads nothing of it once all has come, though what is new here cannot be sent", async () => {
  await setDataOwner(db, "ann");
  const at = new Date().toISOString();
  await db.runAsync("INSERT INTO lists (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)", [
    ...["m", "mine", at, at],
  ]);
  isLost = (sql) => /INSERT[^(]* lists\b/i.test(sql);
  answer = isReached;
  for (let start = 0; start < 2; start++) {
    cleanup();
    render(app());
    await pass(40);
    expect((await lists(db)).sort()).toEqual(["from the cloud", "mine"]);
    expect(line()).toBeNull();
    answer = isOffline;
    h.stored.clear(); // or the access to the cloud of before would still be good
  }
  expect(await getSyncMeta(db, "last_sync_completed_at")).toBeNull();
});

it("reads it after a hard sync that cleared the device and could not download", async () => {
  answer = isReached;
  render(app());
  await pass(5);
  expect([await lists(db), line()]).toEqual([["from the cloud"], null]);
  isLost = async (sql) => sql !== "SELECT 1" && (await lists(db)).length === 0;
  await act(async () => void fireEvent.click(screen.getByText("No error")));
  await pass(20);
  expect(await lists(db)).toEqual([]);
  expect(line()).not.toBeNull();
  isLost = () => false;
  await pass(40);
  expect([await lists(db), line()]).toEqual([["from the cloud"], null]);
});

it("is told once by a screen reader, and gives way to the banner that says why", async () => {
  h.bottom = 0;
  render(app());
  await pass(2);
  expect(h.announced).toEqual([expect.stringMatching(/are not here yet/)]);
  await act(async () => void fireEvent.click(screen.getByText("Try again now")));
  await pass(2);
  expect(line()).toBeNull();
  // No longer than that is there, whenever the next try comes.
  await pass(14);
  expect(line()).not.toBeNull();
  expect(h.announced).toHaveLength(1);
});

it("has the room of a page further in, and of the banner of a download", async () => {
  h.bottom = 0;
  const { rerender } = render(app());
  await pass(2);
  h.segments = ["(tabs)", "lists", "study"];
  rerender(app());
  expect(line()).toBeNull();
  Object.assign(h, { segments: ["(tabs)", "lists"], files: [{ state: "downloading" }] });
  rerender(app());
  expect(line()).toBeNull();
  h.files = [];
  rerender(app());
  expect(line()).not.toBeNull();
});
