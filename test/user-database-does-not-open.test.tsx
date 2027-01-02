// @vitest-environment jsdom

/** A user database that does not open: on a phone, and in a browser where another tab keeps it. */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import type Database from "better-sqlite3";
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WrappedUserDb } from "@/db/user-db";
import { rescueBackup } from "./backup";
import { createMigratedDb } from "./test-db";
import { device } from "./native-files";
import { likeOpSqlite } from "./native-user-db";

const h = vi.hoisted(() => ({
  os: "ios",
  open: vi.fn(),
  openInBrowser: vi.fn(),
  reload: vi.fn(async () => {}),
  alert: vi.fn(),
  notifyDbError: vi.fn(),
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
vi.mock("expo-file-system/legacy");
vi.mock("expo-sqlite", () => ({ openDatabaseAsync: h.openInBrowser }));
vi.mock("expo-updates", () => ({
  async reloadAsync() {
    await h.reload();
    await (await import("./new-start")).startAnew();
  },
}));
vi.mock("@/lib/confirm", () => ({ alert: h.alert, confirm: h.confirm }));
vi.mock("@/lib/backup-file", () => ({
  rescueBackupFile: async (own: WrappedUserDb) => ({
    ...(await rescueBackup(own)),
    share: async () => {},
  }),
}));
vi.mock("@/components/GlobalErrorHandler", () => ({ notifyDbError: h.notifyDbError }));
vi.stubGlobal("React", React);

import { recovery } from "@/db/phone-recovery";
import { USER_DB_MIGRATIONS } from "@/db/user-migrations";
import { DbRecoveryScreen } from "@/components/DbRecoveryScreen";
import { File, files } from "../__mocks__/expo-file-system";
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
  vi.restoreAllMocks();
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
    device.free = Infinity;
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
    let connections = 0;
    h.open.mockImplementation(() => {
      const raw = createMigratedDb();
      raw.pragma("user_version = 3");
      const db = likeOpSqlite(raw);
      const { execute } = db;
      connections++;
      db.close = () => void connections--;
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
    // Three tries that are closed, and the connection of this screen.
    expect([h.open.mock.calls.length, connections]).toEqual([4, 1]);
  });

  it("can back up what is left of a file that was cut off", async () => {
    // By SQLite as the phones have it, which the app's library for the cloud brings along.
    const Libsql = createRequire(require.resolve("@libsql/client"))("libsql") as typeof Database;
    const folder = mkdtempSync(path.join(tmpdir(), "cut-off-"));
    const raw = createMigratedDb();
    raw.exec(`PRAGMA user_version = ${USER_DB_MIGRATIONS.length};
      INSERT INTO sync_meta (key, value) VALUES ('last_sync_completed_at', '2020-01-01T00:00:00.000Z');
      INSERT INTO lists (id, name, created_at, updated_at) VALUES ('l', 'My list', '', '');
      WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 3000)
        INSERT INTO practice_events (id, entry_id, practice_mode, correct, reviewed_at)
          SELECT i, i, 'flashcard', 1, '' FROM n`);
    const file = path.join(folder, "user.db");
    writeFileSync(file, raw.serialize().subarray(0, -5 * 4096));
    h.open.mockImplementation(() => likeOpSqlite(new Libsql(file)));
    show(phone);
    await after(3000);
    fireEvent.click(screen.getByText("Back Up Data"));
    await after(1000);
    expect(screen.getByText(/Backed up 14 tables/).textContent).toMatch(
      /Could not be read: [\d,]+ of 3,000 answers\./,
    );
    cleanup();
    rmSync(folder, { recursive: true });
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
    device.free = 1_000_000;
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

  const broken = () =>
    render(
      <DbRecoveryScreen error={{ message: "broken", source: "Error" }} onDismiss={() => {}} />,
    );

  it("offers no reset without room after an error while the app is in use either", async () => {
    device.free = 1_000_000;
    h.open.mockImplementation(sound);
    broken();
    await after(100);
    expect(screen.getByText(/no storage left/)).toBeTruthy();
    expect(screen.queryByText("Reset Database")).toBeNull();
  });

  it("holds the reset back while it is not known what can be backed up", async () => {
    let finish = () => {};
    const db = sound();
    const { execute } = db;
    db.execute = async (sql, params) => {
      await new Promise<void>((resolve) => (finish = resolve));
      return execute(sql, params);
    };
    h.open.mockReturnValue(db);
    broken();
    await after(3000);
    expect(screen.getByText(/^Looking for what can be backed up/)).toBeTruthy();
    expect(screen.queryByText("Reset Database")).toBeNull();
    for (let i = 0; i < 20; i++) {
      finish();
      await after(0);
    }
    expect(screen.getByText("Back Up Data")).toBeTruthy();
    expect(screen.getByText("Reset Database")).toBeTruthy();
  });

  it("keeps one connection if the first one comes late, and waits for no answer about room", async () => {
    let connections = 0;
    const late: (() => void)[] = [];
    const { lacksRoom } = recovery.phone!;
    const { open } = recovery.phone!;
    recovery.phone!.open = async () => {
      if (late.length === 0) await new Promise<void>((resolve) => late.push(resolve));
      return open();
    };
    h.open.mockImplementation(() => {
      const db = sound();
      connections++;
      db.close = () => void connections--;
      return db;
    });
    vi.spyOn(File.prototype, "exists", "get").mockImplementation(() => {
      throw new Error("no");
    });
    broken();
    await after(11_000);
    // The reset fails, and the screen opens another.
    await reset();
    await after(100);
    late[0]();
    await after(100);
    expect(connections).toBe(1);
    cleanup();
    await vi.advanceTimersByTimeAsync(100);
    expect(connections).toBe(0);

    recovery.phone!.open = open;
    recovery.phone!.lacksRoom = () => new Promise(() => {});
    broken();
    await after(11_000);
    expect(screen.getByText("Reset Database")).toBeTruthy();
    recovery.phone!.lacksRoom = lacksRoom;
  });

  it("closes every connection of the recovery screen before a reset, also one that came late", async () => {
    files.set(at("user.db"), "mine");
    let connections = 0;
    h.open.mockImplementation(() => {
      const db = sound();
      connections++;
      db.close = () => void connections--;
      return db;
    });
    const [first] = await Promise.all([recovery.phone!.open(), recovery.phone!.open()]);
    expect(connections).toBe(2);
    await recovery.phone!.reset();
    expect([connections, names()]).toEqual([0, ["user-newly-aside.db"]]);
    await first.close();
    expect(connections).toBe(0);
  });

  describe("with connections that are at work", () => {
    /** Each fails once it is closed, and no other does. */
    const connections: { isClosed: boolean }[] = [];
    beforeEach(() => {
      connections.length = 0;
      files.set(at("user.db"), "mine");
      const raw = createMigratedDb();
      raw.pragma("user_version = 1000");
      h.open.mockImplementation(() => {
        const db = likeOpSqlite(raw, false);
        const { execute } = db;
        const connection = { isClosed: false };
        connections.push(connection);
        db.execute = async (sql, params) => {
          await Promise.resolve();
          if (connection.isClosed) throw new Error("DB is not open");
          return execute(sql, params);
        };
        db.close = () => void (connection.isClosed = true);
        return db;
      });
    });
    const held = () => {
      let release = () => {};
      const work = new Promise<void>((resolve) => (release = resolve));
      return { work, release };
    };

    it("backs up on one that is open though a reset gave up waiting for the app's", async () => {
      let app: ReturnType<typeof phone.useUserDb> = null;
      const Page = () => {
        app = phone.useUserDb();
        return null;
      };
      const view = render(
        <phone.UserDatabaseProvider userId="local">
          <Page />
        </phone.UserDatabaseProvider>,
      );
      await after(1000);
      const { work, release } = held();
      void app!.alone(() => work);
      view.rerender(
        <DbRecoveryScreen error={{ message: "broken", source: "Error" }} onDismiss={() => {}} />,
      );
      await after(10_500);
      await reset();
      await after(10_500);
      expect(h.alert).toHaveBeenCalledWith("Not reset", expect.any(String));
      release();
      await after(1000);
      fireEvent.click(screen.getByText("Back Up Data"));
      await after(1000);
      expect(screen.getByText(/^Backed up \d\d tables$/)).toBeTruthy();
      expect(names()).toEqual(["user.db"]);
    });

    it("waits with a reset for one that closes behind a backup", async () => {
      const { db, close } = await recovery.phone!.open();
      const { work, release } = held();
      void db.alone(() => work);
      void close();
      const resetting = recovery.phone!.reset();
      await vi.advanceTimersByTimeAsync(1000);
      expect([names(), connections[0].isClosed]).toEqual([["user.db"], false]);
      release();
      await resetting;
      expect([names(), connections[0].isClosed]).toEqual([["user-newly-aside.db"], true]);
    });

    it("gives nobody one that a reset has closed meanwhile", async () => {
      const opening = recovery.phone!.open();
      const closed = expect(opening).rejects.toThrow();
      await Promise.resolve();
      await Promise.resolve();
      await recovery.phone!.reset();
      await closed;
      expect(connections.every(({ isClosed }) => isClosed)).toBe(true);
    });
  });

  it("closes each connection before the files are renamed, and can still back up if that fails", async () => {
    files.set(at("user.db"), "mine");
    let connections = 0;
    h.open.mockImplementation(() => {
      const db = sound();
      connections++;
      db.close = () => void connections--;
      return db;
    });
    broken();
    await after(100);
    expect(connections).toBe(1);
    const open: number[] = [];
    vi.spyOn(File.prototype, "rename").mockImplementation(() => {
      open.push(connections);
      throw new Error("no");
    });
    await reset();
    await after(100);
    expect(open).toEqual([0]);
    fireEvent.click(screen.getByText("Back Up Data"));
    await after(1000);
    expect(screen.getByText(/^Backed up \d\d tables\. ?|^Backed up \d\d tables$/)).toBeTruthy();
  });

  it("opens without an error screen though a repair that can wait fails", async () => {
    h.open.mockImplementation(() => {
      const db = sound();
      const { execute } = db;
      db.execute = async (sql, params) => {
        if (/FROM app_flags/.test(sql)) throw new Error("disk I/O error");
        return execute(sql, params);
      };
      return db;
    });
    show(phone);
    await after(1000);
    expect(h.notifyDbError).not.toHaveBeenCalled();
    expect(screen.getByText("the library")).toBeTruthy();
  });

  describe("an app that was killed while it put files aside", () => {
    it("does not open the database without a journal that cannot be put back", async () => {
      files.set(at("user.db"), "mine");
      files.set(at("user-newly-aside.db-journal"), "mine too");
      const rename = vi.spyOn(File.prototype, "rename").mockImplementation(() => {
        throw new Error("no");
      });
      h.open.mockImplementation(sound);
      show(phone);
      await after(3000);
      // Nor for a backup, which would have half of what was being written.
      expect(screen.getByText(/Backup is not available/)).toBeTruthy();
      expect(h.open).not.toHaveBeenCalled();
      rename.mockRestore();
      fireEvent.click(screen.getByText("Try Again"));
      await after(1000);
      expect(screen.getByText("the library")).toBeTruthy();
      expect(names()).toEqual(["user.db", "user.db-journal"]);
    });

    it("does not take half a journal for it, as Android 7 leaves one if it cannot copy it", async () => {
      files.set(at("user.db"), "mine");
      files.set(at("user-newly-aside.db-journal"), "mine too");
      vi.spyOn(File.prototype, "rename").mockImplementationOnce((name) => {
        files.set(at(name), "mi");
        throw new Error("no room");
      });
      const seen: (string | undefined)[] = [];
      h.open.mockImplementation(() => {
        seen.push(files.get(at("user.db-journal")));
        return sound();
      });
      show(phone);
      await after(2000);
      expect(seen).toEqual(["mine too"]);
    });

    it("leaves a journal of its own that the database has by then", async () => {
      files.set(at("user.db"), "mine");
      files.set(at("user-newly-aside.db-journal"), "first");
      files.set(at("user-unopened.db-journal"), "second");
      h.open.mockImplementation(sound);
      show(phone);
      await after(1000);
      expect(screen.getByText("the library")).toBeTruthy();
      expect(files.get(at("user.db-journal"))).toBe("first");
    });

    it("opens it without the file that SQLite makes anew", async () => {
      files.set(at("user.db"), "mine");
      files.set(at("user-newly-aside.db-shm"), "mine too");
      vi.spyOn(File.prototype, "rename").mockImplementation(() => {
        throw new Error("no");
      });
      h.open.mockImplementation(sound);
      show(phone);
      await after(200);
      expect(screen.getByText("the library")).toBeTruthy();
    });

    it("gives the database back the journals that were moved already", async () => {
      files.set(at("user.db"), "mine");
      files.set(at("user-newly-aside.db-journal"), "mine too");
      let seen: string[] = [];
      h.open.mockImplementation(() => {
        seen = names();
        return sound();
      });
      show(phone);
      await after(1000);
      expect(seen).toEqual(["user.db", "user.db-journal"]);
    });

    it.each([
      [
        "with the older copy still there",
        { "user-aside.db": "older", "user-aside.db-wal": "older" },
        "mine",
      ],
      ["with the journal of the newer one moved", { "user-aside.db-wal": "mine" }, undefined],
    ])("goes on %s", async (_, aside, unmoved) => {
      for (const [name, held] of Object.entries(aside)) files.set(at(name), held);
      files.set(at("user-newly-aside.db"), "mine");
      if (unmoved) files.set(at("user-newly-aside.db-wal"), unmoved);
      h.open.mockImplementation(sound);
      show(phone);
      await after(1000);
      expect([...files.entries()].sort()).toEqual([
        [at("user-aside.db"), "mine"],
        [at("user-aside.db-wal"), "mine"],
      ]);
    });
  });

  it("opens the database though the files of a reset cannot be looked at", async () => {
    vi.spyOn(File.prototype, "exists", "get").mockImplementation(() => {
      throw new Error("no");
    });
    h.open.mockImplementation(sound);
    show(phone);
    await after(1000);
    expect(screen.getByText("the library")).toBeTruthy();
  });

  it("deletes what was put aside for whoever deletes all of it", () => {
    for (const name of ["user.db", "user-aside.db", "user-aside.db-wal", "user-newly-aside.db"])
      files.set(at(name), "mine");
    recovery.phone!.forget();
    expect(names()).toEqual(["user.db"]);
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
  expect(screen.getByText("Loading...").closest("[inert]")).not.toBeNull();
  fireEvent.click(screen.getByText("Go on without my library"));
  await after(0);
  expect(screen.getByText("Loading...").closest("[inert]")).toBeNull();
  expect(screen.queryByText("The database is locked by another tab.")).toBeNull();
});
