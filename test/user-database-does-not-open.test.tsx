// @vitest-environment jsdom

/** A user database that does not open: on a phone, and in a browser where another tab keeps it. */
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMigratedDb } from "./test-db";
import { likeOpSqlite } from "./native-user-db";

const h = vi.hoisted(() => ({
  os: "ios",
  open: vi.fn(),
  openInBrowser: vi.fn(),
  reload: vi.fn(async () => {}),
  alert: vi.fn(),
}));
vi.mock("react-native", async () => {
  const web = await vi.importActual<any>("react-native-web");
  const { AppState } = await vi.importActual<any>("./__mocks__/react-native");
  const Platform = { ...web.Platform };
  Object.defineProperty(Platform, "OS", { get: () => h.os });
  return { ...web, AppState, Platform };
});
vi.mock("@op-engineering/op-sqlite", () => ({ open: h.open }));
vi.mock("expo-sqlite", () => ({ openDatabaseAsync: h.openInBrowser }));
vi.mock("expo-updates", () => ({ reloadAsync: h.reload }));
vi.mock("@/lib/confirm", () => ({ alert: h.alert }));
vi.mock("@/lib/backup-file", () => ({ saveBackupFile: async () => {} }));
vi.mock("@/components/GlobalErrorHandler", () => ({ notifyDbError: () => {} }));
vi.stubGlobal("React", React);

import * as phone from "@/db/user-provider.native";
import * as browser from "@/db/user-provider.web";

function show({ UserDatabaseProvider, useUserDb }: typeof phone | typeof browser) {
  const Page = () => <p>{useUserDb() ? "the library" : "Loading..."}</p>;
  render(
    <UserDatabaseProvider userId="local">
      <Page />
    </UserDatabaseProvider>,
  );
}
/** In steps, as React draws nothing before the end of each, and the next try waits for that. */
async function after(ms: number) {
  for (let passed = 0; passed <= ms; passed += 250)
    await act(() => vi.advanceTimersByTimeAsync(250));
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  for (const level of ["log", "warn", "error"] as const)
    vi.spyOn(console, level).mockImplementation(() => {});
});
afterEach(async () => {
  cleanup();
  await vi.advanceTimersByTimeAsync(100);
  vi.useRealTimers();
});

describe("on a phone", () => {
  const sound = () => {
    const raw = createMigratedDb();
    raw.pragma("user_version = 1000");
    return likeOpSqlite(raw);
  };
  const fail = () => {
    throw new Error("unable to open database file");
  };
  beforeEach(() => {
    h.os = "ios";
  });

  it("opens it without a word if only the first tries fail", async () => {
    h.open.mockImplementationOnce(fail).mockImplementationOnce(fail).mockImplementation(sound);
    show(phone);
    await after(3000);
    expect(screen.getByText("the library")).toBeTruthy();
  });

  it("says so, and opens it at another try", async () => {
    h.open.mockImplementation(fail);
    show(phone);
    await after(3000);
    expect(screen.queryByText("Loading...")).toBeNull();
    expect(screen.getByText(/unable to open database file/)).toBeTruthy();
    h.open.mockImplementation(sound);
    fireEvent.click(screen.getByText("Try Again"));
    await after(100);
    expect(screen.getByText("the library")).toBeTruthy();
  });

  it("can back up what is there if only an upgrade of it failed", async () => {
    h.open.mockImplementation(() => {
      const raw = createMigratedDb();
      raw.pragma("user_version = 3");
      const db = likeOpSqlite(raw);
      const { execute } = db;
      db.execute = async (sql, params) => {
        if (/^\s*UPDATE lists/.test(sql)) throw new Error("the upgrade failed");
        return execute(sql, params);
      };
      return db;
    });
    show(phone);
    await after(3000);
    expect(screen.getByText(/the upgrade failed/)).toBeTruthy();
    expect(screen.getByText("Back Up Data")).toBeTruthy();
  });

  it("deletes the file of the driver that has it on a reset, and says if it cannot", async () => {
    h.open.mockImplementation(fail);
    show(phone);
    await after(3000);
    fireEvent.click(screen.getByText("Reset Database"));
    await after(0);
    expect(h.alert).toHaveBeenCalledWith("Not reset", "unable to open database file");
    expect(h.reload).not.toHaveBeenCalled();

    const remove = vi.fn();
    h.open.mockImplementation(() => ({ delete: remove }));
    fireEvent.click(screen.getByText("Reset Database"));
    await vi.dynamicImportSettled();
    expect(h.reload).toHaveBeenCalledOnce();
    expect(h.open).toHaveBeenLastCalledWith({ name: "user.db" });
    expect(remove).toHaveBeenCalledOnce();
  });
});

it("says in a browser that another tab keeps it", async () => {
  h.os = "web";
  h.openInBrowser.mockRejectedValue(new Error("Access Handles cannot be created"));
  show(browser);
  await after(1000);
  expect(screen.getByText("Loading...")).toBeTruthy();
  await after(15_000);
  expect(screen.getByText("The database is locked by another tab.")).toBeTruthy();
  expect(screen.queryByText("Reset Database")).toBeNull();
});
