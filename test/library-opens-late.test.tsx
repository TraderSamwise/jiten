// @vitest-environment jsdom

/** What keeps the library from the pages without an end, and what they say of it. */
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type Database from "better-sqlite3";
import { likeOpSqlite } from "./native-user-db";
import { createMigratedDb, createTestDb } from "./test-db";

const h = vi.hoisted(() => ({
  os: "ios",
  open: vi.fn(),
  openInBrowser: vi.fn(),
  reload: vi.fn(async () => {}),
  alert: vi.fn(),
  isFocused: true,
  announce: vi.fn(),
}));
vi.mock("react-native", async () => {
  const web = await vi.importActual<any>("react-native-web");
  const { AppState } = await vi.importActual<any>("./__mocks__/react-native");
  const Platform = { ...web.Platform };
  Object.defineProperty(Platform, "OS", { get: () => h.os });
  return { ...web, AppState, Platform };
});
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0 }),
}));
vi.mock("@react-navigation/native", () => ({ useIsFocused: () => h.isFocused }));
vi.mock("expo-router", () => ({ useSegments: () => ["(tabs)", "lists"] }));
vi.mock("@react-native-async-storage/async-storage", () => ({
  default: { getItem: async () => null, setItem: async () => {}, removeItem: async () => {} },
}));
vi.mock("@op-engineering/op-sqlite", () => ({ open: h.open, IOS_LIBRARY_PATH: "/Library" }));
vi.mock("expo-file-system");
vi.mock("expo-file-system/legacy");
vi.mock("expo-sqlite", () => ({ openDatabaseAsync: h.openInBrowser }));
vi.mock("expo-updates", () => ({
  async reloadAsync() {
    await h.reload();
    await (await import("./new-start")).startAnew();
  },
}));
vi.mock("@/lib/confirm", () => ({ alert: h.alert, confirm: () => new Promise(() => {}) }));
vi.mock("@/lib/backup-file", () => ({ saveBackupFile: async () => {} }));
vi.mock("@/lib/announce", () => ({ announce: h.announce }));
vi.mock("@/lib/hydrate-user-stores", () => ({ hydrateUserStores: async () => {} }));
vi.mock("@/lib/sentry", () => ({ captureException() {} }));
vi.mock("@/components/GlobalErrorHandler", () => ({ notifyDbError() {} }));
vi.mock("@/db/provider", () => ({
  useDatabase: () => ({ triggerBackgroundDownloads() {}, backgroundStatus: [] }),
}));
vi.mock("@/db/turso-client", () => ({ isSyncEnabled: () => true, REQUEST_LIMIT_MS: 120_000 }));
vi.stubGlobal("React", React);

import { AccountQuestion } from "@/components/AccountQuestion";
import { BackgroundDownloadBanner } from "@/components/BackgroundDownloadBanner";
import { LateLibraryNotice } from "@/components/LateLibraryNotice";
import { getDataOwner, setDataOwner } from "@/db/data-owner";
import { SyncProvider } from "@/db/sync-provider";
import * as phone from "@/db/user-provider.native";
import * as browser from "@/db/user-provider.web";

const noNetwork = async () => {
  throw new TypeError("Network request failed");
};
function Page() {
  return <p>{phone.useUserDb() ? "the library" : "Loading..."}</p>;
}
const app = (
  userId: string,
  { UserDatabaseProvider } = phone as typeof phone | typeof browser,
  isConfirmed = true,
) => (
  <UserDatabaseProvider key={userId} userId={userId}>
    <SyncProvider userId={userId} isAccountConfirmed={isConfirmed} getToken={noNetwork}>
      <AccountQuestion>
        <Page />
        <LateLibraryNotice />
        <BackgroundDownloadBanner />
        <BackgroundDownloadBanner inRow />
      </AccountQuestion>
    </SyncProvider>
  </UserDatabaseProvider>
);
/** In steps, as React draws nothing before the end of each. */
async function after(seconds: number) {
  for (let passed = 0; passed < seconds * 2; passed++)
    await act(() => vi.advanceTimersByTimeAsync(500));
}
const said = () =>
  screen.queryByText(/It opens by itself if it still can|taking unusually long/)?.textContent;
const offer = () => screen.queryByRole("button", { name: "Try again" });

let raw: Database.Database;
let letGo = () => {};
/** The phone's database, where a statement with `text` waits for `letGo()`. */
function holding(text: string) {
  const driver = likeOpSqlite(raw, false);
  const held = new Promise<void>((resolve) => (letGo = resolve));
  const execute = async (sql: string, params?: any[]) => {
    if (sql.includes(text)) await held;
    return driver.execute(sql, params);
  };
  h.open.mockReturnValue({ ...driver, execute });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  for (const level of ["log", "warn", "error"] as const)
    vi.spyOn(console, level).mockImplementation(() => {});
  h.os = "ios";
  h.isFocused = true;
  raw = createMigratedDb();
  h.open.mockImplementation(() => likeOpSqlite(raw, false));
});
afterEach(async () => {
  cleanup();
  letGo();
  await vi.advanceTimersByTimeAsync(100);
  vi.restoreAllMocks();
  vi.useRealTimers();
  raw.close();
});

describe("on a phone", () => {
  it("says so if the database does not open, offers no reset, and opens it if it does end", async () => {
    holding("PRAGMA user_version");
    render(app("local"));
    await after(29);
    expect(screen.getByText("Loading...")).toBeTruthy();
    expect(said()).toBeUndefined();
    await after(2);
    expect(said()).toMatch(/^Your library is taking unusually long to open/);
    expect(screen.queryByText(/Reset/)).toBeNull();

    letGo();
    await after(1);
    expect(screen.getByText("the library")).toBeTruthy();
    expect([said(), offer()]).toEqual([undefined, null]);
  });

  it("starts the app again to try, or says that the user has to", async () => {
    holding("PRAGMA user_version");
    render(app("local"));
    await after(31);
    await act(async () => void fireEvent.click(offer()!));
    expect(h.reload).not.toHaveBeenCalled();
    await after(3);
    expect(h.reload).toHaveBeenCalledOnce();
    expect(h.alert).not.toHaveBeenCalled();
    // Until the app has started anew, another tap would get the same restart.
    await vi.dynamicImportSettled();
    await after(1);
    h.reload.mockRejectedValueOnce(new Error("not in this build"));
    await act(async () => void fireEvent.click(offer()!));
    await after(3);
    expect(h.alert).toHaveBeenCalledWith("Restart required", expect.stringContaining("close"));
  });

  it("says so if the work of the last account does not end, and what a restart would lose", async () => {
    holding("a long import");
    const db: { current: ReturnType<typeof phone.useUserDb> } = { current: null };
    const Saving = () => ((db.current = phone.useUserDb()), null);
    const { rerender } = render(
      <phone.UserDatabaseProvider key="local" userId="local">
        <Saving />
      </phone.UserDatabaseProvider>,
    );
    await after(1);
    void db.current!.alone((own) => own.getAllAsync("SELECT 'a long import'"));
    rerender(app("ann"));
    await after(2);
    expect(screen.getByText(/work of the last account/)).toBeTruthy();
    await after(30);
    // Once, and with what another start would cost.
    expect(screen.getAllByText(/work of the last account/)).toHaveLength(1);
    expect(said()).toMatch(/not saved yet is lost/);
    letGo();
    await after(1);
    expect(screen.getByText("the library")).toBeTruthy();
    expect(said()).toBeUndefined();
  });

  it("goes on saying why if it cannot be told whose data it is", async () => {
    const driver = likeOpSqlite(raw, false);
    let isFull = true;
    const execute = async (sql: string, params?: any[]) => {
      if (isFull && sql.includes("AS owner")) return { rows: [], rowsAffected: 0 };
      return driver.execute(sql, params);
    };
    h.open.mockReturnValue({ ...driver, execute });
    render(app("ann"));
    await after(100);
    expect(screen.getByText("Loading...")).toBeTruthy();
    expect(said()).toMatch(
      /could not be opened yet: The database could not say whose data it holds\. It opens/,
    );
    isFull = false;
    await after(61);
    expect(screen.getByText("the library")).toBeTruthy();
    expect(said()).toBeUndefined();
  });

  it("says so over the page that prepares the data, and is silent while a question is open", async () => {
    raw.exec(
      "INSERT INTO lists (id, name, created_at, updated_at) VALUES ('l', 'mine', '2026-01-01', '2026-01-01')",
    );
    holding("PRAGMA foreign_keys = OFF");
    raw.exec("INSERT INTO app_flags (key, value) VALUES ('default_ids_migrated', '1')");
    render(app("ann"));
    await after(60);
    expect(screen.getByRole("heading").textContent).toBe("Existing Local Data");
    expect(said()).toBeUndefined();
    fireEvent.click(screen.getByRole("button", { name: "Merge" }));
    await after(31);
    expect(screen.getByRole("heading").textContent).toBe("One moment");
    // Once, and not behind that page as well.
    expect(screen.getAllByText("Try again")).toHaveLength(1);
    letGo();
    await after(1);
    expect(screen.getByText("the library")).toBeTruthy();
  });

  it("is silent once the user goes on without the library", async () => {
    h.open.mockImplementation(() => {
      throw new Error("unable to open database file");
    });
    render(app("local"));
    await after(3);
    fireEvent.click(screen.getByText("Dismiss"));
    await after(60);
    expect(screen.getByText("Loading...")).toBeTruthy();
    expect(said()).toBeUndefined();
  });
});

it("is silent for an account that is not confirmed yet, as its pages have a library", async () => {
  render(app("ann", phone, false));
  await after(60);
  expect(screen.getByText("the library")).toBeTruthy();
  expect(said()).toBeUndefined();
});

describe("in flight mode, for hours", () => {
  const hours = async () => {
    await after(60);
    await act(() => vi.advanceTimersByTimeAsync(3 * 3600 * 1000));
  };
  const addList = () =>
    raw.exec("INSERT INTO lists (id, name, created_at, updated_at) VALUES ('l', 'mine', '1', '1')");
  /** Clerk gives up on its server: with who was here before, or with nobody. */
  const STARTS = ["ann", "local", "ann", "local"];

  const lists = () => raw.prepare("SELECT name FROM lists").pluck().all();

  it("has the library at once at every start if it is known whose it is", async () => {
    addList();
    await setDataOwner(createTestDb(raw), "ann");
    for (const userId of STARTS) {
      render(app(userId, phone, false));
      await after(1);
      expect(screen.getByText("the library")).toBeTruthy();
      await hours();
      expect(screen.getByText("the library")).toBeTruthy();
      expect([said(), screen.queryByRole("heading")]).toEqual([undefined, null]);
      cleanup();
    }
  });

  it("has the data of before for who signed up and was not asked yet, at every start", async () => {
    addList();
    for (const userId of STARTS) {
      render(app(userId, phone, false));
      await after(1);
      expect(screen.getByText("the library")).toBeTruthy();
      await hours();
      expect(screen.getByText("the library")).toBeTruthy();
      expect([said(), screen.queryByRole("heading")]).toEqual([undefined, null]);
      cleanup();
    }
    expect(await getDataOwner(createTestDb(raw))).toBeNull();
    expect(lists()).toContain("mine");
  });

  it("opens with Merge if the network went while the question was there, and else says why not", async () => {
    addList();
    render(app("ann"));
    await after(1);
    fireEvent.click(screen.getByRole("button", { name: "Use Cloud Data" }));
    await after(1);
    fireEvent.click(screen.getByRole("button", { name: "Delete and Use Cloud Data" }));
    await after(15);
    expect(screen.getByRole("heading").textContent).toBe("Existing Local Data");
    expect(document.body.textContent).toMatch(/Nothing on this device was cleared/);
    await hours();
    expect(said()).toBeUndefined();
    fireEvent.click(screen.getByRole("button", { name: "Merge" }));
    await after(1);
    expect(screen.getByText("the library")).toBeTruthy();
    await hours();
    expect(said()).toBeUndefined();
  });
});

it("waits as long again the next time", async () => {
  raw.exec(`INSERT INTO lists (id, name, created_at, updated_at) VALUES ('l', 'mine', '1', '1');
    INSERT INTO app_flags (key, value) VALUES ('default_ids_migrated', '1')`);
  const driver = likeOpSqlite(raw, false);
  const gates = ["PRAGMA user_version", "PRAGMA foreign_keys = OFF"].map((text) => {
    let open!: () => void;
    return { text, opened: new Promise<void>((resolve) => (open = resolve)), open: () => open() };
  });
  const execute = async (sql: string, params?: any[]) => {
    for (const { text, opened } of gates) if (sql.includes(text)) await opened;
    return driver.execute(sql, params);
  };
  h.open.mockReturnValue({ ...driver, execute });
  render(app("ann"));
  await after(31);
  expect(said()).toBeTruthy();
  gates[0].open();
  await after(1);
  fireEvent.click(screen.getByRole("button", { name: "Merge" }));
  await after(20);
  expect(screen.getByRole("heading").textContent).toBe("One moment");
  expect(said()).toBeUndefined();
  await after(11);
  expect(said()).toBeTruthy();
  gates[1].open();
  await after(1);
});

it("says so in a browser whose database hangs after another tab had it", async () => {
  h.os = "web";
  h.openInBrowser.mockRejectedValueOnce(new Error("Access Handles cannot be created"));
  h.openInBrowser.mockReturnValue(new Promise(() => {}));
  render(app("local", browser));
  await after(40);
  expect(said()).toBeTruthy();
});

it("says so in a browser, on the page that is shown", async () => {
  h.os = "web";
  h.openInBrowser.mockReturnValue(new Promise(() => {}));
  const { rerender } = render(app("local", browser));
  await after(31);
  expect(said()).toBeTruthy();
  expect(offer()).toBeTruthy();
  for (const isFocused of [false, true, false]) {
    h.isFocused = isFocused;
    rerender(app("local", browser));
    expect(!!said()).toBe(isFocused);
  }
  expect(h.announce).toHaveBeenCalledOnce();
});
