/** A reload of the app on a phone, with queries of both packages under way. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DB } from "@op-engineering/op-sqlite";
import { checkForUpdates } from "@/components/ErrorScreen";
import { openNewestVersion } from "@/lib/app-update";
import { restartApp } from "@/lib/restart-app";
import { openDbFile } from "./install-db-file";
import { quietDatabases } from "./quiet";
import { wrapUserDb, type WrappedUserDb } from "./user-db";

/** Both packages, which end a query when they are told to. */
const native = vi.hoisted(() => {
  const waiting: { sql: string; end: (rows?: object[]) => void; fail: () => void }[] = [];
  return {
    waiting,
    opened: 0,
    closed: 0,
    /** What ran as the app was loaded again. In the app it would crash. */
    atReload: [] as string[][],
    query: (sql: string) =>
      new Promise<object[]>((resolve, reject) => {
        const gone = () => void waiting.splice(waiting.indexOf(query), 1);
        const query = {
          sql,
          end: (rows: object[] = []) => (gone(), resolve(rows)),
          fail: () => (gone(), reject(new Error("no such table"))),
        };
        waiting.push(query);
      }),
    reload: async () => void native.atReload.push(waiting.map(({ sql }) => sql)),
  };
});
const names = () => native.waiting.map(({ sql }) => sql);
const end = (sql: string) => native.waiting.find((each) => each.sql === sql)!.end();
const alert = vi.hoisted(() => vi.fn());

vi.mock("react-native", () => ({ Platform: { OS: "ios" }, StyleSheet: { create: () => ({}) } }));
vi.mock("@/components/ui/pressable", () => ({ Pressable: () => null }));
vi.mock("@/components/GlobalErrorHandler", () => ({ notifyDbError: () => {} }));
vi.mock("@/lib/version", () => ({ getVersionString: () => "" }));
vi.mock("@/lib/sentry", () => ({ captureException: () => {} }));
vi.mock("@/lib/confirm", () => ({ alert }));
vi.mock("expo-file-system/legacy", () => ({
  documentDirectory: "file:///",
  getInfoAsync: async () => ({ exists: false }),
}));
vi.mock("expo-sqlite", () => ({
  openDatabaseAsync: async () => {
    native.opened++;
    return {
      getAllAsync: native.query,
      getFirstAsync: native.query,
      runAsync: native.query,
      execAsync: native.query,
      closeAsync: async () => void native.closed++,
    };
  },
}));
vi.mock("expo-updates", () => ({
  checkForUpdateAsync: async () => ({ isAvailable: true }),
  fetchUpdateAsync: async () => {},
  reloadAsync: () => native.reload(),
}));

/** Also what is imported meanwhile, which takes more than a few steps. */
const settle = async () => {
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
};

let dictDb: Awaited<ReturnType<typeof openDbFile>>;
let userDb: WrappedUserDb;
const reload = native.reload;
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  vi.stubGlobal("__DEV__", false);
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
  dictDb = await openDbFile("dictionary.db");
  userDb = wrapUserDb({
    executeSync: () => ({ rows: [{ count_changes: 1 }] }),
    execute: async (sql: string) => ({ rows: await native.query(sql), rowsAffected: 0 }),
  } as unknown as DB);
});
afterEach(async () => {
  const goOn = quietDatabases(0);
  await vi.advanceTimersByTimeAsync(1);
  (await goOn)();
  for (let i = 0; i < 3; i++) {
    for (const query of [...native.waiting]) query.end();
    await settle();
  }
  Object.assign(native, { atReload: [], reload, closed: 0 });
  alert.mockReset();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe.each([
  ["a restart", () => restartApp("Please close Jiten.")],
  ["a newer version at the start", () => openNewestVersion()],
  ["a newer version after an error", () => checkForUpdates(() => {})],
])("%s", (_, load) => {
  it.each([
    ["the lists", "a search"],
    ["a search", "the lists"],
  ])("waits for both packages, %s first, and lets no query begin", async (first, last) => {
    void dictDb.getAllAsync("a search");
    void userDb.getAllAsync("the lists");
    void load();
    await settle();
    void dictDb.getFirstAsync("the next search");
    void userDb.runAsync("an answer");
    void dictDb.closeAsync();
    await settle();
    expect(names()).toEqual(["a search", "the lists"]);

    end(first);
    await settle();
    expect(native.atReload).toEqual([]);

    end(last);
    await settle();
    expect(native.atReload).toEqual([[]]);
    // The call has answered, and the app is not gone yet.
    expect([names(), native.closed]).toEqual([[], 0]);
  });
});

it("waits for what runs alone to its end, and not for what waits behind it", async () => {
  void userDb.alone(async (own) => {
    await own.runAsync("BEGIN");
    await own.runAsync("COMMIT");
  });
  void userDb.getAllAsync("the lists");
  await settle();
  void restartApp("");
  await settle();
  end("BEGIN");
  await settle();
  expect([names(), native.atReload]).toEqual([["COMMIT"], []]);
  end("COMMIT");
  await settle();
  expect(native.atReload).toEqual([[]]);
});

it.each(["getAllAsync", "getFirstAsync", "runAsync", "execAsync"] as const)(
  "waits for %s of a dictionary, and lets none begin",
  async (method) => {
    const ask: (sql: string) => Promise<unknown> = dictDb[method];
    void ask("one");
    void restartApp("");
    await settle();
    void ask("another");
    await settle();
    expect([names(), native.atReload]).toEqual([["one"], []]);
    end("one");
    await settle();
    expect([names(), native.atReload]).toEqual([[], [[]]]);
  },
);

it("opens no file of a dictionary meanwhile", async () => {
  const before = native.opened;
  void dictDb.getAllAsync("a search");
  void restartApp("");
  await settle();
  void openDbFile("dictionary-strokes.db");
  await settle();
  expect(native.opened).toBe(before);
});

it("holds back again what was about to go on", async () => {
  const goOn = await quietDatabases();
  void dictDb.getAllAsync("a search");
  goOn();
  void quietDatabases();
  await settle();
  expect(names()).toEqual([]);
});

it("reloads once for all who ask, and fails for all", async () => {
  let refuse = () => {};
  native.reload = () => {
    native.atReload.push([]);
    return new Promise((_, reject) => (refuse = () => reject(new Error("no update"))));
  };
  void restartApp("Please close Jiten.");
  await settle();
  void restartApp("Please close Jiten.");
  await settle();
  expect(native.atReload).toHaveLength(1);
  refuse();
  await settle();
  expect(alert).toHaveBeenCalledTimes(2);
  native.reload = reload;
  void restartApp("");
  await settle();
  expect(native.atReload).toHaveLength(2);
});

it("lets the app be used while the reload waits for an update on its way", async () => {
  let answer = () => {};
  native.reload = async () => void (await new Promise<void>((resolve) => (answer = resolve)));
  void restartApp("");
  await settle();
  void userDb.runAsync("an answer");
  await vi.advanceTimersByTimeAsync(2_900);
  await settle();
  expect(names()).toEqual([]);
  await vi.advanceTimersByTimeAsync(200);
  await settle();
  expect(names()).toEqual(["an answer"]);
  answer();
  await settle();
  expect(alert).not.toHaveBeenCalled();
});

it("does not mind a query that fails", async () => {
  const failing = dictDb.getAllAsync("a search").catch(() => "told");
  void restartApp("");
  await settle();
  native.waiting[0].fail();
  expect(await failing).toBe("told");
  await settle();
  expect(native.atReload).toEqual([[]]);
});

it("does not wait for ever for one that hangs", async () => {
  void dictDb.getAllAsync("a search");
  void restartApp("");
  await settle();
  await vi.advanceTimersByTimeAsync(2_900);
  expect(native.atReload).toEqual([]);
  await vi.advanceTimersByTimeAsync(200);
  expect(native.atReload).toEqual([["a search"]]);
});

it("goes on with what was held back if the app cannot be loaded again", async () => {
  native.reload = async () => {
    throw new Error("no update");
  };
  void dictDb.getAllAsync("a search");
  void restartApp("Please close Jiten.");
  await settle();
  void userDb.runAsync("an answer");
  void dictDb.getAllAsync("the next search");
  void userDb.alone((own) => own.runAsync("a page of a sync"));
  end("a search");
  await settle();
  expect(alert).toHaveBeenCalledWith("Restart required", "Please close Jiten.");
  expect(names().sort()).toEqual(["an answer", "the next search"]);
  end("an answer");
  await settle();
  expect(names()).toContain("a page of a sync");
});
