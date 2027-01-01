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
}));
vi.mock("react-native", async () => {
  const { AppState } = await vi.importActual<any>("./__mocks__/react-native");
  const web = await vi.importActual<any>("react-native-web");
  return { ...web, AppState, Platform: { ...web.Platform, OS: "ios" } };
});
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock("@react-navigation/native", () => ({ useIsFocused: () => true }));
vi.mock("expo-router", () => ({ useSegments: () => h.segments }));
vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: async (key: string) => h.stored.get(key) ?? null,
    setItem: async (key: string, value: string) => void h.stored.set(key, value),
    removeItem: async (key: string) => void h.stored.delete(key),
  },
}));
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
import { SyncProvider, useSync } from "@/db/sync-provider";
import { noteNothingElsewhere } from "@/lib/nothing-elsewhere";

const lists = async (of: ReturnType<typeof createTestDb>) =>
  (await of.getAllAsync<{ name: string }>("SELECT name FROM lists")).map(({ name }) => name);
const line = () => screen.queryByText(/are not here yet/);
const Reason = () => <p>{useSync().lastError}</p>;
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
const isReached = () => Response.json({ jwt: "token", url: "libsql://ann" });
const isOffline = () => {
  throw new TypeError("Network request failed");
};

beforeEach(async () => {
  vi.useFakeTimers();
  for (const level of ["log", "warn", "error"] as const)
    vi.spyOn(console, level).mockImplementation(() => {});
  h.stored.clear();
  Object.assign(h, { segments: ["(tabs)", "lists"], files: [] });
  h.db = db = createTestDb();
  const cloudDb = createTestDb();
  await cloudDb.runAsync(
    "INSERT INTO lists (id, name, created_at, updated_at) VALUES ('l', 'from the cloud', ?, ?)",
    ["2026-01-01T00:00:00.000Z", "2026-01-01T00:00:00.000Z"],
  );
  h.cloud = cloudFor(cloudDb);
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
  expect(h.stored.has("account-with-nothing-elsewhere")).toBe(false);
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

it("has the room of a page further in, and of the banner of a download", async () => {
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
