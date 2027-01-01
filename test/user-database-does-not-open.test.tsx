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
  confirm: vi.fn(async (_title: string, _message: string) => true),
}));
vi.mock("react-native", async () => {
  const web = await vi.importActual<any>("react-native-web");
  const { AppState } = await vi.importActual<any>("./__mocks__/react-native");
  const Platform = { ...web.Platform };
  Object.defineProperty(Platform, "OS", { get: () => h.os });
  return { ...web, AppState, Platform };
});
vi.mock("@op-engineering/op-sqlite", () => ({ open: h.open, IOS_LIBRARY_PATH: "/Library" }));
vi.mock("expo-file-system");
vi.mock("expo-sqlite", () => ({ openDatabaseAsync: h.openInBrowser }));
vi.mock("expo-updates", () => ({ reloadAsync: h.reload }));
vi.mock("@/lib/confirm", () => ({ alert: h.alert, confirm: h.confirm }));
vi.mock("@/lib/backup-file", () => ({ saveBackupFile: async () => {} }));
vi.mock("@/components/GlobalErrorHandler", () => ({ notifyDbError: () => {} }));
vi.stubGlobal("React", React);

import { DbRecoveryScreen } from "@/components/DbRecoveryScreen";
import { disk, File, files } from "../__mocks__/expo-file-system";
import * as phone from "@/db/user-provider.native";
import * as browser from "@/db/user-provider.web";

function show({ UserDatabaseProvider, useUserDb }: typeof phone | typeof browser) {
  const Page = () => <p>{useUserDb() ? "the library" : "Loading..."}</p>;
  return render(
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
  const at = (name: string) => `file:///Library/${name}`;
  const names = () => [...files.keys()].map((uri) => uri.replace(at(""), "")).sort();
  beforeEach(() => {
    h.os = "ios";
    disk.free = Infinity;
    files.clear();
    h.confirm.mockResolvedValue(true);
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

  const reset = async () => {
    fireEvent.click(screen.getByText("Reset Database"));
    await after(0);
    await vi.dynamicImportSettled();
    await after(0);
  };

  it("asks before a reset, says what is lost, and leaves all as it is at a no", async () => {
    h.open.mockImplementation(fail);
    files.set(at("user.db"), "mine");
    show(phone);
    await after(3000);
    h.confirm.mockResolvedValue(false);
    await reset();
    expect(h.confirm).toHaveBeenCalledExactlyOnceWith(
      "Reset Database?",
      expect.stringMatching(/^Everything on this device is lost/),
    );
    expect([names(), h.reload.mock.calls.length]).toEqual([["user.db"], 0]);
  });

  it("puts the files aside on a reset, and gives up an older copy only once the new one opens", async () => {
    files.set(at("user-aside.db"), "of an earlier reset");
    for (const suffix of ["", "-wal", "-shm"]) files.set(at(`user.db${suffix}`), `mine${suffix}`);
    h.open.mockImplementation(fail);
    show(phone);
    await after(3000);
    await reset();
    expect(h.reload).toHaveBeenCalledOnce();
    expect(names()).toEqual([
      "user-aside.db",
      ...["", "-shm", "-wal"].map((suffix) => `user-newly-aside.db${suffix}`),
    ]);

    // The new one does not open either, and another reset must not cost what was put aside.
    files.set(at("user.db"), "empty");
    await reset();
    expect(files.get(at("user-newly-aside.db"))).toBe("mine");

    h.open.mockImplementation(sound);
    fireEvent.click(screen.getByText("Try Again"));
    await after(100);
    expect(screen.getByText("the library")).toBeTruthy();
    for (const suffix of ["", "-wal", "-shm"])
      expect(files.get(at(`user-aside.db${suffix}`))).toBe(`mine${suffix}`);
    expect(names().filter((name) => name.startsWith("user-newly"))).toEqual([]);
  });

  it("says so if the files cannot be put aside, and leaves them where they were", async () => {
    for (const suffix of ["", "-wal"]) files.set(at(`user.db${suffix}`), `mine${suffix}`);
    h.open.mockImplementation(fail);
    show(phone);
    await after(3000);
    const { rename } = File.prototype;
    vi.spyOn(File.prototype, "rename").mockImplementation(function (this: File, name) {
      if (this.uri === at("user.db")) throw new Error("no");
      rename.call(this, name);
    });
    await reset();
    expect(h.alert).toHaveBeenCalledWith("Not reset", expect.stringMatching(/Nothing was deleted/));
    expect(h.reload).not.toHaveBeenCalled();
    expect(names()).toEqual(["user.db", "user.db-wal"]);
  });

  it("says that room is needed if there is none, and offers no reset", async () => {
    disk.free = 1_000_000;
    h.open.mockImplementation(fail);
    show(phone);
    await after(3000);
    expect(screen.getByText(/no storage left .* until you free up some space/)).toBeTruthy();
    expect(screen.queryByText("Reset Database")).toBeNull();
    expect(screen.getByText("Try Again")).toBeTruthy();
  });

  it("can back up what is there after an error while the app is in use, before any reset", async () => {
    const raw = createMigratedDb();
    raw.pragma("user_version = 1000");
    h.open.mockImplementation(() => likeOpSqlite(raw, false));
    const view = show(phone);
    await after(1000);
    // As the error screen does it, in the place of the whole app.
    view.rerender(
      <DbRecoveryScreen error={{ message: "broken", source: "Error" }} onDismiss={() => {}} />,
    );
    await after(100);
    const buttons = screen.getAllByText(/^(Back Up Data|Force Sync|Reset Database)$/);
    expect(buttons.map((button) => button.textContent)).toEqual(["Back Up Data", "Reset Database"]);
    fireEvent.click(buttons[0]);
    await after(1000);
    expect(screen.getByText(/^Backed up \d+ tables/)).toBeTruthy();
    raw.close();
  });

  it("keeps the page behind it, which may hold an article that was shared", async () => {
    let mounts = 0;
    const Page = () => {
      React.useEffect(() => void mounts++, []);
      return <p>an article</p>;
    };
    h.open.mockImplementation(fail);
    render(
      <phone.UserDatabaseProvider userId="local">
        <Page />
      </phone.UserDatabaseProvider>,
    );
    await after(3000);
    h.open.mockImplementation(sound);
    fireEvent.click(screen.getByText("Try Again"));
    await after(100);
    expect(screen.queryByText("Try Again")).toBeNull();
    expect(mounts).toBe(1);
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
