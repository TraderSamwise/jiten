/** What is left of the practice history on each device once one of them has cleared it. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type Database from "better-sqlite3";
import { type Client, LibsqlError } from "@libsql/client/web";
import { changeDataOwner, setDataOwner } from "@/db/data-owner";
import { getUserDrizzle } from "@/db/drizzle";
import { deleteSelectedData, resetLocalUserData, wipeAccountData } from "@/db/sync-helpers";
import { hasChangedSince, hasUnsentChanges, thisMoment } from "@/db/unsent-changes";
import type { WrappedUserDb } from "@/db/user-db";
import { importBackup } from "@/lib/data-backup";
import { attemptBackup } from "@/test/backup";
import { logPracticeEvent, logSessionSummary } from "@/lib/practice-logger";
import { createNativeTestDb } from "./native-user-db";
import { oldSync } from "./old-app";
import { connect, createSyncServer } from "./sync-server";
import { createTestDb, withStatements } from "./test-db";

vi.mock("@/lib/sentry", () => ({ captureException: () => {} }));
vi.mock("@/components/GlobalErrorHandler", () => ({ notifyDbError: () => {} }));

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

interface SyncOptions {
  /** Offline after so many. */
  requests?: number;
  mayFail?: boolean;
  /** Nobody asked for it, so what an earlier one found will do. */
  background?: boolean;
}
interface Device {
  db: WrappedUserDb;
  /** How far its clock is ahead. */
  fastBy: number;
  sync: (options?: SyncOptions) => Promise<void>;
}
/** What the network does around the statement it is given. */
let network: (statement: string, work: () => Promise<unknown>) => Promise<unknown>;
let server: Database.Database;
/** What everybody else's clock says. */
let time: number;

const pass = (ms: number) => vi.setSystemTime((time += ms));

function overNetwork(client: Client): Client {
  const through = (method: "execute" | "batch" | "migrate") => (statements: never) =>
    network(JSON.stringify(statements), () => client[method](statements));
  return Object.fromEntries(
    (["execute", "batch", "migrate"] as const).map((method) => [method, through(method)]),
  ) as unknown as Client;
}

/** Do something by the device's own clock. */
async function on<T>(device: Device, work: () => Promise<T>): Promise<T> {
  vi.setSystemTime(time + device.fastBy);
  try {
    return await work();
  } finally {
    vi.setSystemTime(time);
  }
}

async function addDevice(
  kind: "web" | "native" | "old" = "web",
  { fastBy = 0, owner = "me" as string | null, db: existing = null as WrappedUserDb | null } = {},
): Promise<Device> {
  vi.resetModules(); // the engine keeps what it knows of the server by device
  const { sync } = await import("@/db/sync-engine");
  const db = existing ?? (kind === "native" ? createNativeTestDb() : createTestDb());
  if (owner) await setDataOwner(db, owner);
  let left = 0;
  const client = overNetwork(connect(server, () => left-- <= 0));
  const device: Device = {
    db,
    fastBy,
    sync: async ({ requests = Infinity, mayFail = false, background = false } = {}) => {
      left = requests;
      pass(1000);
      await on(device, async () => {
        if (kind === "old") return oldSync(db, client);
        const result = await sync(db, client, { userId: "me", background });
        if (left >= 0 && !mayFail) expect(result).toMatchObject({ ok: true });
      });
      pass(1000);
    },
  };
  return device;
}

/** A session of two minutes, with one answer. */
async function practise(device: Device, id: string) {
  const db = getUserDrizzle(device.db);
  const startedAt = new Date(time + device.fastBy).toISOString();
  pass(2 * MINUTE);
  await on(device, async () => {
    const kind = { sessionId: id, practiceMode: "flashcard" as const };
    await logPracticeEvent(db, { ...kind, entryId: 1, correct: true, resetHour: 3 });
    await logSessionSummary(db, {
      ...{ ...kind, listId: "l", startedAt, durationMs: 2 * MINUTE },
      ...{ totalItems: 1, correctCount: 1 },
    });
  });
  pass(MINUTE);
}

async function clear(device: Device, { online = true } = {}) {
  const turso = online ? connect(server) : null;
  await on(device, () => deleteSelectedData(device.db, turso, new Set(["practice"])));
  pass(MINUTE);
}

const backUp = async ({ db }: Device) =>
  JSON.stringify({ version: 1, tables: (await attemptBackup(db)).tables });
const restore = async (device: Device, file: string) => {
  await on(device, () => importBackup(device.db, file));
  pass(MINUTE);
};
const hardSync = async (device: Device) => {
  await on(device, () => resetLocalUserData(device.db));
  await device.sync();
};

const ALL = "SELECT session_id FROM practice_sessions ORDER BY session_id";
const sessions = async ({ db }: Device) =>
  (await db.getAllAsync<{ session_id: string }>(ALL)).map((row) => row.session_id);
const LAST_PUSHED = "SELECT value FROM sync_meta WHERE key = 'last_pushed_at'";
const answers = async ({ db }: Device) =>
  (await db.getAllAsync("SELECT 1 FROM practice_events")).length;
const onServer = () =>
  (server.prepare(ALL).all() as { session_id: string }[]).map((row) => row.session_id);

const settle = async (...devices: Device[]) => {
  for (let round = 0; round < 3; round++) for (const device of devices) await device.sync();
};
/** All of `devices`, the server, a new device, and the first one after a hard sync. */
async function expectEverywhere(devices: Device[], expected: string[]) {
  const fresh = await addDevice();
  await fresh.sync();
  for (const device of [...devices, fresh]) expect(await sessions(device)).toEqual(expected);
  expect(onServer()).toEqual(expected);
  await hardSync(devices[0]);
  expect(await sessions(devices[0])).toEqual(expected);
}

beforeEach(() => {
  time = Date.UTC(2027, 0, 1);
  vi.useFakeTimers({ toFake: ["Date"], now: time });
  for (const level of ["log", "warn", "error"] as const)
    vi.spyOn(console, level).mockImplementation(() => {});
  server = createSyncServer(() => time);
  network = (_, work) => work();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe.each(["web", "native"] as const)("a history cleared on one device (%s)", (kind) => {
  describe.each([true, false])("with a connection: %s", (online) => {
    it.each(["first", "last"])("goes everywhere if that device syncs %s", async (order) => {
      const [a, b] = [await addDevice(kind), await addDevice(kind)];
      await practise(a, "a before");
      await practise(b, "b before");
      await settle(a, b);
      await practise(b, "b offline before");
      await clear(a, { online });
      await practise(b, "b offline after");
      await practise(a, "a after");
      await settle(...(order === "first" ? [a, b] : [b, a]));
      await expectEverywhere([a, b], ["a after", "b offline after"]);
    });
  });
});

describe("a history cleared offline", () => {
  let a: Device;
  let b: Device;
  beforeEach(async () => {
    [a, b] = [await addDevice(), await addDevice()];
    await practise(a, "old");
    await settle(a, b);
  });

  it("is cleared elsewhere too if a hard sync comes first", async () => {
    await clear(a, { online: false });
    await hardSync(a);
    await b.sync();
    await expectEverywhere([a, b], []);
  });

  it("is cleared elsewhere if the connection fails at any request", async () => {
    await clear(a, { online: false });
    await practise(a, "new");
    for (let requests = 0; requests < 8; requests++) await a.sync({ requests });
    await settle(a, b);
    await expectEverywhere([a, b], ["new"]);
  });

  it("keeps a hard sync from going on if it was made since that was asked for", async () => {
    await clear(b, { online: false });
    const asked = await thisMoment(b.db);
    expect(await hasChangedSince(b.db, asked)).toBe(false);
    pass(MINUTE);
    await clear(b, { online: false });
    expect(await hasChangedSince(b.db, asked)).toBe(true);
  });

  it("counts as a change the cloud does not have", async () => {
    await b.db.runAsync("INSERT INTO sync_meta (key, value) VALUES ('unsent_changes_queued', '1')");
    expect(await hasUnsentChanges(b.db)).toBe(false);
    await clear(b, { online: false });
    expect(await hasUnsentChanges(b.db)).toBe(true);
    await b.sync();
    expect(await hasUnsentChanges(b.db)).toBe(false);
  });
});

it("a history cleared before the first sign-in leaves the account's alone", async () => {
  const [a, b] = [await addDevice(), await addDevice("web", { owner: null })];
  await practise(a, "a");
  await a.sync();
  await practise(b, "b");
  await clear(b, { online: false });
  await changeDataOwner(b.db, "me", async () => {});
  await settle(b, a);
  await expectEverywhere([a, b], ["a"]);
});

it("a clearing not yet sent is gone with the account's data", async () => {
  const [a, b] = [await addDevice(), await addDevice("web", { owner: "other" })];
  await practise(a, "a");
  await a.sync();
  await clear(b, { online: false });
  await changeDataOwner(b.db, "me", wipeAccountData);
  await settle(b, a);
  await expectEverywhere([a, b], ["a"]);
});

it.each([
  ["with the user's choice", (db: WrappedUserDb) => changeDataOwner(db, "me", async () => {})],
  ["without a question", (db: WrappedUserDb) => setDataOwner(db, "me")],
])("sessions of a device that never synced are kept when it signs in %s", async (_, signIn) => {
  const [a, b] = [await addDevice(), await addDevice("web", { owner: null })];
  await practise(a, "a");
  await practise(b, "b");
  await a.sync();
  await clear(a);
  await a.sync();
  await signIn(b.db);
  await settle(b, a);
  await expectEverywhere([a, b], ["b"]);
});

it("sessions of an owner who is only put back are not taken for new ones", async () => {
  const [a, b] = [await addDevice(), await addDevice()];
  await practise(a, "a");
  await settle(a, b);
  await clear(a);
  await a.sync();
  await setDataOwner(b.db, "me");
  await settle(b, a);
  await expectEverywhere([a, b], []);
});

it("sessions that an older build sends again reach no other device", async () => {
  const [a, old] = [await addDevice(), await addDevice("old")];
  await practise(a, "a before");
  await practise(old, "old before");
  await settle(a, old);
  await clear(a);
  await a.sync();
  await old.db.runAsync("UPDATE sync_meta SET value = '' WHERE key = 'last_pushed_at'");
  await practise(old, "old after");
  await settle(old, a);
  expect(onServer()).toContain("old before");
  const fresh = await addDevice();
  await fresh.sync();
  for (const device of [a, fresh]) expect(await sessions(device)).toEqual(["old after"]);
  expect(await sessions(old)).toEqual(["a before", "old after", "old before"]);

  const { sync } = await import("@/db/sync-engine");
  pass(MINUTE);
  expect(await sync(old.db, connect(server), { userId: "me" })).toMatchObject({ ok: true });
  expect(await sessions(old)).toEqual(["old after"]); // once it is updated
});

it("answers stay on the device they were given on", async () => {
  const [a, b] = [await addDevice(), await addDevice()];
  await practise(a, "a");
  await practise(b, "b");
  await settle(a, b);
  await clear(a);
  await settle(a, b);
  expect(await answers(a)).toBe(0);
  expect(await answers(b)).toBe(1);
});

describe("a backup from before the clearing", () => {
  let a: Device;
  let b: Device;
  let file: string;
  beforeEach(async () => {
    [a, b] = [await addDevice(), await addDevice()];
    await practise(a, "old");
    await settle(a, b);
    file = await backUp(a);
  });

  it.each([
    ["the device that cleared it", true, true],
    ["the device that cleared it, offline", true, false],
    ["another", false, true],
  ])("brings the history back everywhere, restored on %s", async (_, same, online) => {
    await clear(a, { online });
    if (online) await settle(a, b);
    await practise(b, "new");
    await restore(same ? a : b, file);
    await settle(a, b);
    await expectEverywhere([a, b], ["new", "old"]);
  });

  it("brings it back if the device had not heard of the clearing", async () => {
    await clear(a);
    await a.sync();
    await restore(b, file);
    await settle(b, a);
    await expectEverywhere([a, b], ["old"]);
  });

  it.each(["first", "last"])(
    "does not if the history is cleared later on another device that syncs %s",
    async (order) => {
      await restore(b, file);
      await clear(a, { online: false });
      await settle(...(order === "first" ? [a, b] : [b, a]));
      await expectEverywhere([a, b], []);
    },
  );

  it("can be cleared again", async () => {
    await clear(a);
    await restore(a, file);
    await settle(a, b);
    await clear(b);
    await settle(b, a);
    await expectEverywhere([a, b], []);
  });
});

it("a backup without older sessions leaves the rest cleared", async () => {
  const [a, b, late] = [await addDevice(), await addDevice(), await addDevice()];
  await practise(a, "old");
  await settle(a, b, late);
  await clear(a);
  await practise(a, "new");
  await settle(a, b);
  await restore(b, await backUp(b));
  await settle(b, a, late);
  await expectEverywhere([a, b, late], ["new"]);
});

describe("a history put back after a clearing that is sent late", () => {
  let a: Device;
  let b: Device;
  let file: string;
  beforeEach(async () => {
    [a, b] = [await addDevice(), await addDevice()];
    await practise(a, "old");
    await settle(a, b);
    file = await backUp(a);
  });

  it("stays, and comes back to the device that cleared it", async () => {
    await clear(a, { online: false });
    pass(DAY);
    await restore(b, file);
    await b.sync();
    pass(DAY);
    await settle(a, b);
    await expectEverywhere([a, b], ["old"]);
  });

  it("stays if only the answer to the clearing was lost", async () => {
    await clear(a, { online: false });
    network = async (statement, work) => {
      const answer = await work();
      if (statement.includes("DELETE FROM practice_sessions"))
        throw new Error("Network request failed");
      return answer;
    };
    await a.sync({ mayFail: true });
    network = (_, work) => work();
    expect(onServer()).toEqual([]);
    await settle(b);
    await restore(b, file);
    await b.sync();
    await settle(a, b);
    await expectEverywhere([a, b], ["old"]);
  });

  it("does not keep a later clearing from being sent", async () => {
    await restore(b, file);
    await b.sync();
    await clear(a, { online: false });
    await settle(b, a);
    await expectEverywhere([a, b], []);
  });

  it("is there once if two devices restore it", async () => {
    await clear(a);
    await settle(a, b);
    await restore(a, file);
    await restore(b, file);
    await settle(a, b);
    await expectEverywhere([a, b], ["old"]);
  });

  it("is there once if two files have it, from before and after it was put back", async () => {
    await clear(a);
    await restore(a, file);
    await settle(a, b);
    const later = await backUp(a);
    await clear(b);
    await settle(b, a);
    await restore(a, file);
    await restore(a, later);
    await settle(a, b);
    await expectEverywhere([a, b], ["old"]);
  });

  it("stays if it was put back already, and cleared elsewhere before it is again", async () => {
    await clear(a);
    await restore(a, file);
    await settle(a, b);
    await clear(b);
    await b.sync();
    await restore(a, file); // it has not heard of that
    await settle(a, b);
    await expectEverywhere([a, b], ["old"]);
  });

  it("stays if it is from two files", async () => {
    await clear(a);
    await practise(a, "newer");
    await settle(a, b);
    const later = await backUp(a);
    await clear(a);
    await settle(a, b);
    await restore(a, file);
    await restore(a, later);
    await settle(a, b);
    await expectEverywhere([a, b], ["newer", "old"]);
  });
});

describe("two devices that sync at the same moment", () => {
  /** `other` syncs right after `device` had the answer to its `nth` request. */
  const syncBetween = async (device: Device, other: Device, nth: number) => {
    let requests = 0;
    network = async (_, work) => {
      const answer = await work();
      if (++requests === nth) {
        network = (_statement, later) => later();
        await other.sync();
      }
      return answer;
    };
    await device.sync();
    network = (_, work) => work();
  };
  const REQUESTS = Array.from({ length: 12 }, (_, i) => i + 1);

  it.each(REQUESTS)("keep what the one brings in as it signs in (request %i)", async (nth) => {
    for (const isJoiningFirst of [true, false]) {
      server = createSyncServer(() => time);
      const [a, b] = [await addDevice(), await addDevice()];
      const joining = await addDevice("web", { owner: null });
      await practise(joining, "own");
      await practise(a, "old");
      await settle(a, b);
      await clear(a, { online: false });
      await setDataOwner(joining.db, "me");
      await (isJoiningFirst ? syncBetween(joining, a, nth) : syncBetween(a, joining, nth));
      await settle(a, b, joining);
      for (const device of [a, b, joining]) expect(await sessions(device)).toContain("own");
      expect(await sessions(a)).toEqual(await sessions(b));
      expect(await sessions(a)).toEqual(await sessions(joining));
    }
  });

  it.each(REQUESTS)("keep what the one restores (request %i)", async (nth) => {
    for (const isRestoringFirst of [true, false]) {
      server = createSyncServer(() => time);
      const [a, b] = [await addDevice(), await addDevice()];
      await practise(a, "old");
      await settle(a, b);
      const file = await backUp(a);
      await clear(a, { online: false });
      await restore(b, file);
      await (isRestoringFirst ? syncBetween(b, a, nth) : syncBetween(a, b, nth));
      await settle(a, b);
      await expectEverywhere([a, b], ["old"]);
    }
  });
});

describe("a session in two backups, from before and after it was put back", () => {
  let files: string[];
  beforeEach(async () => {
    const a = await addDevice();
    await practise(a, "old");
    files = [await backUp(a)];
    await clear(a);
    await restore(a, files[0]);
    await a.sync();
    files.push(await backUp(a));
    expect(files[1]).toContain("spared:");
    server = createSyncServer(() => time); // another account
  });

  it.each([
    ["without an account", null],
    ["with another account", "me"],
  ])("is there once on a device %s", async (_, owner) => {
    for (const order of [files, [...files].reverse()]) {
      const device = await addDevice("web", { owner });
      for (const file of order) await restore(device, file);
      expect(await sessions(device)).toEqual(["old"]);
      if (!owner) await setDataOwner(device.db, "me");
      const other = await addDevice();
      await settle(device, other);
      await expectEverywhere([device, other], ["old"]);
    }
  });

  it("is there once before the next sync, also where it is already back", async () => {
    const a = await addDevice();
    await restore(a, files[0]);
    await a.sync();
    await clear(a);
    await restore(a, files[0]);
    await a.sync();
    for (const file of files) {
      await restore(a, file);
      expect(await sessions(a)).toEqual(["old"]);
    }
    await a.sync();
    await expectEverywhere([a], ["old"]);
  });
});

it("a history restored by a clock that is far ahead can be cleared later", async () => {
  const [a, b] = [await addDevice("web", { fastBy: 365 * DAY }), await addDevice()];
  await practise(b, "old");
  await settle(b, a);
  await restore(a, await backUp(b));
  a.fastBy = 0; // somebody puts the clock right
  await settle(a, b);
  pass(DAY);
  await clear(b, { online: false });
  await settle(b, a);
  await expectEverywhere([a, b], []);
});

it("a history restored after a sync that failed reaches the server", async () => {
  const [a, b] = [await addDevice(), await addDevice()];
  await practise(b, "old");
  await settle(b);
  const file = await backUp(b);
  await clear(a); // and the sync after it fails
  await restore(b, file);
  await settle(b, a);
  await expectEverywhere([a, b], ["old"]);
});

describe("on devices with a history from an account of another instance", () => {
  /** As every build before this one noted the owner. The device then goes on with `server`. */
  const signIn = async ({ db }: Device) => {
    await db.runAsync("UPDATE sync_meta SET value = 'me' WHERE key = 'data_owner'");
    await changeDataOwner(db, "me", async () => {});
    return addDevice("web", { db, owner: null });
  };

  it("sends all of it, and heeds no clearing that was never sent", async () => {
    const [a, b] = [await addDevice(), await addDevice()];
    await practise(a, "a");
    await settle(a, b);
    await clear(b, { online: false });
    server = createSyncServer(() => time);
    const [newA, newB] = [await signIn(a), await signIn(b)];
    await settle(newB, newA);
    await expectEverywhere([newA, newB], ["a"]);
    await clear(newA);
    await settle(newA, newB);
    await expectEverywhere([newA, newB], []);
  });

  it.each(["first", "last"])(
    "has a session once that was put back, if the device that did not know signs in %s",
    async (order) => {
      const [a, b] = [await addDevice(), await addDevice()];
      await practise(a, "old");
      await settle(a, b);
      const file = await backUp(a);
      await clear(a);
      await restore(a, file);
      await a.sync();
      expect(await a.db.getAllAsync("SELECT id FROM practice_sessions")).toEqual([
        { id: expect.stringMatching(/^spared:/) },
      ]);
      server = createSyncServer(() => time);
      const devices = [];
      for (const device of order === "first" ? [b, a] : [a, b]) {
        devices.push(await signIn(device));
        await devices[devices.length - 1].sync();
      }
      await settle(...devices);
      await expectEverywhere(devices, ["old"]);
    },
  );
});

describe("after a sync that could not send anything", () => {
  const refuseWrites = () => {
    network = async (statement, work) => {
      if (statement.includes("INSERT OR IGNORE INTO")) throw new Error("Network request failed");
      return work();
    };
  };
  const acceptWrites = () => {
    network = (_, work) => work();
  };

  it("the history comes back to the device whose clearing is dropped", async () => {
    const [a, b] = [await addDevice(), await addDevice()];
    await practise(a, "old");
    await settle(a, b);
    await practise(b, "newer");
    await b.sync();
    pass(DAY);
    await practise(a, "not sent");
    refuseWrites();
    await a.sync({ background: true, mayFail: true }); // what it found is kept for ten minutes
    acceptWrites();
    expect(await sessions(a)).toEqual(["newer", "not sent", "old"]);
    await clear(a, { online: false });
    await restore(b, await backUp(b));
    await b.sync();
    for (let time = 0; time < 2; time++) await a.sync({ background: true });
    await expectEverywhere([a, b], ["newer", "old"]);
  });

  it.each([true, false])(
    "a restored history is sent (in the background: %s)",
    async (background) => {
      const [a, b] = [await addDevice(), await addDevice()];
      await practise(b, "old");
      await settle(a, b);
      const file = await backUp(b);
      server.exec("DELETE FROM practice_sessions"); // as an older build clears it
      await restore(b, file);
      refuseWrites();
      await b.sync({ background, mayFail: true });
      acceptWrites();
      await b.sync({ background });
      expect(onServer()).toEqual(["old"]);
      await settle(a, b);
      await expectEverywhere([a, b], ["old"]);
    },
  );
});

// OTA 48 clears a history just as this build does: with a date in the cloud.
describe("a history cleared on another phone does not come back", () => {
  it("from a new device whose first sync had broken off after it had the sessions", async () => {
    const [a, b] = [await addDevice(), await addDevice()];
    await practise(a, "old");
    await a.sync();
    await practise(b, "not sent");
    network = async (statement, work) => {
      if (statement.includes("INTO practice_sessions")) throw new Error("Network request failed");
      return work();
    };
    await b.sync({ mayFail: true });
    network = (_, work) => work();
    expect(await sessions(b)).toEqual(["not sent", "old"]);
    expect(await b.db.getFirstAsync(LAST_PUSHED)).toBeNull();
    await clear(a);
    await a.sync();
    await practise(b, "newer");
    await settle(b, a);
    await expectEverywhere([a, b], ["newer"]);
  });

  it("with a hard sync of one that had not heard of it", async () => {
    const [a, b] = [await addDevice(), await addDevice()];
    await practise(a, "old");
    await settle(a, b);
    await clear(a);
    await a.sync();
    await practise(b, "newer");
    const { sync } = await import("@/db/sync-engine");
    pass(1000);
    await sync(b.db, connect(server), { userId: "me", beforeClearing: true });
    expect(onServer()).toEqual(["newer"]);
    await hardSync(b);
    await settle(a, b);
    await expectEverywhere([a, b], ["newer"]);
  });
});

it("a request to clear that arrives late leaves alone what was put back since", async () => {
  const [a, b] = [await addDevice(), await addDevice()];
  await practise(a, "old");
  await settle(a, b);
  const file = await backUp(b);
  const slow = connect(server);
  const late: (() => Promise<unknown>)[] = [];
  const { execute } = slow;
  slow.execute = ((statement: string) => {
    late.push(() => execute(statement));
    return Promise.reject(new Error("Network request timed out"));
  }) as typeof execute;
  await deleteSelectedData(a.db, slow, new Set(["practice"]));
  pass(MINUTE);
  await restore(b, file);
  await b.sync();
  for (const arrive of late) await arrive();
  await settle(a, b);
  await expectEverywhere([a, b], ["old"]);
});

describe("while the server refuses writes", () => {
  const refuseWrites = () => {
    network = async (statement, work) => {
      if (/INSERT INTO|INSERT OR|DELETE FROM/.test(statement))
        throw new LibsqlError("database or disk is full", "SQLITE_FULL");
      return work();
    };
  };
  const waiting: Record<string, [(b: Device, file: string) => Promise<void>, string[], string[]]> =
    {
      "a clearing": [(b) => clear(b, { online: false }), ["news"], ["news"]],
      "a clearing and a hard sync": [
        async (b) => {
          await clear(b, { online: false });
          await on(b, () => resetLocalUserData(b.db));
        },
        ["news"],
        ["news"],
      ],
      "a restored backup": [restore, ["news", "old"], ["news", "old"]],
      "a session from before the first sign-in": [
        async (b) => {
          await b.db.runAsync("DELETE FROM sync_meta");
          await practise(b, "own");
          await setDataOwner(b.db, "me");
        },
        ["news", "old", "own"],
        ["news", "old", "own"],
      ],
    };

  it.each(Object.keys(waiting))("a device that has %s to send still downloads", async (what) => {
    const [a, b] = [await addDevice(), await addDevice()];
    const [prepare, meanwhile, afterwards] = waiting[what];
    await practise(a, "old");
    await settle(a, b);
    await prepare(b, await backUp(b));
    await practise(a, "news");
    await a.sync();
    refuseWrites();
    for (const background of [false, true, true]) {
      await b.sync({ background, mayFail: true });
      expect(await sessions(b)).toEqual(meanwhile);
    }
    network = (_, work) => work();
    await settle(b, a);
    await expectEverywhere([a, b], afterwards);
  });
});

it("a device whose note the server refuses is not shown what another has cleared", async () => {
  const [a, old] = [await addDevice(), await addDevice("old")];
  const joining = await addDevice("web", { owner: null });
  await practise(joining, "own");
  await practise(old, "cleared");
  await settle(old, a);
  await clear(a);
  await a.sync();
  await old.db.runAsync("UPDATE sync_meta SET value = '' WHERE key = 'last_pushed_at'");
  await old.sync();
  await practise(a, "news");
  await a.sync();
  expect(onServer()).toEqual(["cleared", "news"]);
  await setDataOwner(joining.db, "me");
  network = async (statement, work) => {
    if (statement.includes("INSERT INTO sync_meta")) throw new LibsqlError("busy", "SQLITE_BUSY");
    return work();
  };
  await joining.sync({ mayFail: true });
  expect(await sessions(joining)).toEqual(["news", "own"]);
  network = (_, work) => work();
  await settle(joining, a);
  for (const device of [joining, a]) expect(await sessions(device)).toEqual(["news", "own"]);
});

it("a restored history reaches the others though the server refused only the note of it", async () => {
  const [a, b] = [await addDevice(), await addDevice()];
  await practise(a, "old");
  await settle(a, b);
  const file = await backUp(a);
  await clear(a);
  await settle(a, b);
  pass(DAY);
  await restore(b, file);
  network = async (statement, work) => {
    if (statement.includes("INSERT INTO sync_meta")) throw new LibsqlError("busy", "SQLITE_BUSY");
    return work();
  };
  await b.sync({ mayFail: true });
  expect(onServer()).toEqual([]);
  network = (_, work) => work();
  await settle(b, a);
  await expectEverywhere([a, b], ["old"]);
});

/** `device`'s database, in which `runAsync` fails with `reason` while it gives one. */
const failing = ({ db }: Device, reason: (sql: string) => string | null) =>
  withStatements(db, (own) => ({
    runAsync: async (sql, params) => {
      const why = reason(sql);
      if (why) throw new Error(why);
      return own.runAsync(sql, params);
    },
  }));

it("a device without room for it sends nothing under an id that is cleared", async () => {
  const [a, b] = [await addDevice(), await addDevice()];
  await practise(a, "old");
  await settle(a, b);
  const file = await backUp(a);
  await clear(a);
  await a.sync();
  await restore(b, file);
  const { sync } = await import("@/db/sync-engine");
  const full = failing(b, (sql) => (sql === "BEGIN" ? "database or disk is full" : null));
  expect(await sync(full, connect(server), { userId: "me" })).toMatchObject({ ok: false });
  expect(onServer()).toEqual([]);
  await settle(b, a);
  await expectEverywhere([a, b], ["old"]);
});

it("a clearing that cannot be carried out for another reason is reported", async () => {
  const [a, b] = [await addDevice(), await addDevice()];
  await practise(a, "old");
  await settle(a, b);
  await clear(a);
  await a.sync();
  const { sync } = await import("@/db/sync-engine");
  const broken = failing(b, (sql) => (/DELETE FROM practice_sessions/.test(sql) ? "broken" : null));
  const result = await sync(broken, connect(server), { userId: "me" });
  expect(result).toMatchObject({ ok: false, error: "broken" });
  await settle(b, a);
  await expectEverywhere([a, b], []);
});

it("a device without room whose clearing is dropped still sends, and compares once", async () => {
  const [a, b] = [await addDevice(), await addDevice()];
  await practise(a, "old");
  await settle(a, b);
  await clear(b, { online: false });
  await restore(a, await backUp(a));
  await a.sync();
  await practise(b, "new");
  let compares = 0;
  network = (statement, work) => {
    if (statement.includes("SUM(")) compares++;
    return work();
  };
  const { sync } = await import("@/db/sync-engine");
  const full = failing(b, (sql) => (sql === "BEGIN" ? "database or disk is full" : null));
  const client = overNetwork(connect(server));
  for (let time = 0; time < 4; time++) {
    await sync(full, client, { userId: "me", background: true });
    pass(MINUTE / 2);
  }
  expect(onServer()).toEqual(["new", "old"]);
  expect(compares).toBeLessThan(2);
  network = (_, work) => work();
  await settle(b, a);
  await expectEverywhere([a, b], ["new", "old"]);
});

it("a device without room hears of a clearing, and can still send", async () => {
  const [a, b] = [await addDevice(), await addDevice()];
  await practise(a, "old");
  await settle(a, b);
  await clear(a);
  await a.sync();
  await practise(b, "new");
  let isFull = true;
  const full = failing(b, () => (isFull ? "database or disk is full" : null));
  const { sync } = await import("@/db/sync-engine");
  await sync(full, connect(server), { userId: "me" });
  expect(onServer()).toContain("new");
  isFull = false;
  await settle(b, a);
  for (const device of [a, b]) expect(await sessions(device)).toEqual(["new"]);
});

describe("a request that was given up, and arrives after newer ones,", () => {
  /** The next request with `text` gets no answer, and arrives when this is called. */
  const giveUpNext = (text: string) => {
    let arrive: (() => Promise<unknown>) | undefined;
    network = async (statement, work) => {
      if (arrive || !statement.includes(text)) return work();
      arrive = work;
      throw new Error("Network request timed out");
    };
    return async () => {
      expect(arrive).toBeDefined();
      await arrive!();
    };
  };
  const SENDS_CLEARING = "DELETE FROM practice_sessions";
  const SENDS_ADDITION = "INSERT INTO sync_meta";
  const readServer = () =>
    server.prepare("SELECT * FROM sync_meta WHERE key LIKE 'sessions_%' ORDER BY key").all();

  let a: Device;
  let b: Device;
  let file: string;
  beforeEach(async () => {
    [a, b] = [await addDevice(), await addDevice()];
    await practise(a, "old");
    await settle(a, b);
    file = await backUp(a);
  });

  it("does no harm if it is a clearing, and the history was cleared again since", async () => {
    await clear(a, { online: false });
    const arrive = giveUpNext(SENDS_CLEARING);
    await a.sync({ mayFail: true });
    await practise(b, "between");
    await clear(b, { online: false });
    await practise(b, "new");
    await settle(b, a);
    const before = readServer();
    await arrive();
    expect(readServer()).toEqual(before);
    await settle(a, b);
    await expectEverywhere([a, b], ["new"]);
  });

  it.each([
    ["the same device", true],
    ["another", false],
  ])("does no harm if it is a clearing, and %s put the history back since", async (_, same) => {
    await clear(a, { online: false });
    const arrive = giveUpNext(SENDS_CLEARING);
    await a.sync({ mayFail: true });
    const device = same ? a : b;
    await restore(device, file);
    await practise(device, "new");
    await device.sync();
    await arrive();
    expect(onServer()).toEqual(["new", "old"]);
    await settle(a, b);
    await expectEverywhere([a, b], ["new", "old"]);
  });

  it("does no harm if it is an addition, and the history was cleared since", async () => {
    await restore(b, file);
    const arrive = giveUpNext(SENDS_ADDITION);
    await b.sync({ mayFail: true });
    await clear(a, { online: false });
    await practise(a, "new");
    await a.sync();
    await arrive();
    await settle(b, a);
    await expectEverywhere([a, b], ["new"]);
    await clear(b, { online: false });
    await settle(b, a);
    await expectEverywhere([a, b], []);
  });

  it("does no harm if it is both, and arrives twice", async () => {
    await clear(a, { online: false });
    await restore(a, file);
    const arrive = giveUpNext(SENDS_CLEARING);
    await a.sync({ mayFail: true });
    await arrive();
    await settle(a, b);
    await expectEverywhere([a, b], ["old"]);
    await clear(b, { online: false });
    await practise(b, "new");
    await settle(b, a);
    await arrive();
    await settle(a, b);
    await expectEverywhere([a, b], ["new"]);
  });
});

describe("a clearing is not undone", () => {
  it.each(["web", "native"] as const)(
    "by a device whose first sync was cut off before it (%s)",
    async (kind) => {
      const [a, b, late] = [await addDevice(kind), await addDevice(kind), await addDevice(kind)];
      await practise(a, "old");
      await settle(a, b);
      await practise(late, "to be sent");
      network = async (statement, work) => {
        if (statement.includes("INTO practice_sessions")) throw new Error("Network request failed");
        return work();
      };
      await late.sync({ mayFail: true });
      network = (_, work) => work();
      expect(await sessions(late)).toEqual(["old", "to be sent"]);
      expect(await late.db.getFirstAsync(LAST_PUSHED)).toBeNull();
      pass(DAY);
      await clear(a);
      await settle(a, b);
      await settle(late, a, b);
      await expectEverywhere([a, b, late], []);
    },
  );

  it("by a device that did a hard sync offline and studied since", async () => {
    const [a, b, late] = [await addDevice(), await addDevice(), await addDevice()];
    await practise(a, "old");
    await settle(a, b, late);
    await on(b, () => resetLocalUserData(b.db));
    await practise(b, "b before");
    await clear(a);
    await a.sync();
    await settle(b, late, a);
    await expectEverywhere([a, b, late], []);
  });

  it("by a backup without old sessions on a device that has not heard of it", async () => {
    const [a, b] = [await addDevice(), await addDevice()];
    await practise(a, "old");
    await settle(a, b);
    await clear(a);
    await practise(a, "new");
    await a.sync();
    await restore(b, await backUp(a));
    await settle(b, a);
    await expectEverywhere([a, b], ["new"]);
  });

  it("but for the sessions of the device that signs in, or those in the backup", async () => {
    const [a, b, late] = [await addDevice(), await addDevice(), await addDevice()];
    const [joining, old] = [await addDevice("web", { owner: null }), await addDevice("old")];
    await practise(joining, "own");
    await practise(a, "in the file");
    await settle(a, b, late, old);
    const file = await backUp(a);
    await practise(old, "from the old build");
    await practise(a, "after the file");
    await settle(a, b, late, old);
    await clear(a);
    await a.sync();
    await old.db.runAsync("UPDATE sync_meta SET value = '' WHERE key = 'last_pushed_at'");
    await old.sync();
    await changeDataOwner(joining.db, "me", async () => {});
    await joining.sync();
    await restore(b, file);
    await settle(b, joining, a, late);
    const kept = ["in the file", "own"];
    for (const device of [a, b, late, joining]) expect(await sessions(device)).toEqual(kept);
    const fresh = await addDevice();
    await fresh.sync();
    expect(await sessions(fresh)).toEqual(kept);
  });
});

it("an older clearing that is sent later does not move the date back", async () => {
  const [a, b] = [await addDevice(), await addDevice()];
  await practise(a, "old");
  await settle(a, b);
  await clear(a, { online: false });
  await practise(b, "between");
  await clear(b);
  await b.sync();
  const until = () =>
    server.prepare("SELECT value FROM sync_meta WHERE key = 'sessions_cleared_until'").get();
  const before = until();
  await settle(a, b);
  expect(until()).toEqual(before);
  await expectEverywhere([a, b], []);
});

it("a history cleared again while that is being sent is cleared again", async () => {
  const [a, b] = [await addDevice(), await addDevice()];
  await practise(a, "old");
  await settle(a, b);
  await clear(a, { online: false });
  network = async (statement, work) => {
    const answer = await work();
    if (statement.includes("DELETE FROM practice_sessions")) {
      network = (_, later) => later();
      await practise(b, "during the sync");
      await b.sync();
      await clear(a, { online: false });
    }
    return answer;
  };
  await a.sync();
  await settle(a, b);
  await expectEverywhere([a, b], []);
});

describe("an answer that takes long", () => {
  /** The first two answers that say what was cleared come `ms` late. */
  const holdUp = (ms: number, before: boolean) => {
    let held = 0;
    network = async (statement, work) => {
      if (!statement.includes("push_version")) return work();
      if (++held === 2) network = (_, later) => later();
      if (before) pass(ms);
      const answer = await work();
      if (!before) pass(ms);
      return answer;
    };
  };

  it.each([
    ["the device that clears, on the way back", "a", false],
    ["the device that clears, on the way there", "a", true],
    ["the other, on the way back", "b", false],
    ["the other, on the way there", "b", true],
  ])("is not taken for a wrong clock by %s", async (_, slow, before) => {
    const [a, b] = [await addDevice(), await addDevice()];
    await practise(a, "old");
    await settle(a, b);
    await clear(a, { online: false });
    if (slow === "a") holdUp(DAY, before);
    await a.sync();
    if (slow === "b") holdUp(DAY, before);
    await settle(b, a);
    await expectEverywhere([a, b], []);
  });
});

it("a clearing dated ahead of the present does not reach past it", async () => {
  const [a, b] = [await addDevice("web", { fastBy: 30 * DAY }), await addDevice()];
  await clear(a, { online: false });
  a.fastBy = 0; // somebody puts the clock right
  await a.sync();
  await practise(b, "new");
  await settle(b, a);
  await expectEverywhere([a, b], ["new"]);
});

describe("a wrong clock", () => {
  it.each([
    ["fast", DAY],
    ["slow", -DAY],
  ])("does not lose what was studied since, if the clearing device is %s", async (_, fastBy) => {
    const [a, b] = [await addDevice("web", { fastBy }), await addDevice()];
    await practise(b, "old");
    await settle(a, b);
    await clear(a, { online: false });
    await practise(a, "a new");
    await practise(b, "b new");
    await settle(a, b);
    await practise(b, "b newer");
    await settle(b, a);
    for (const device of [a, b])
      expect(await sessions(device)).toEqual(expect.arrayContaining(["a new", "b new", "b newer"]));
  });

  it.each([
    ["clearing", "fast", DAY, 0],
    ["restoring", "slow", 0, -DAY],
  ])("of the %s device that is %s does not say what came last", async (_, __, clears, restores) => {
    const a = await addDevice("web", { fastBy: clears });
    const b = await addDevice("web", { fastBy: restores });
    const other = await addDevice();
    await practise(other, "old");
    await settle(other, a, b);
    pass(3 * DAY);
    await clear(a, { online: false });
    pass(MINUTE * 60);
    await restore(b, await backUp(other));
    await b.sync();
    await settle(a, b, other);
    await expectEverywhere([other, a, b], ["old"]);
  });

  it.each([
    ["fast", DAY],
    ["slow", -DAY],
  ])("does not lose what was studied since on a device that is %s", async (_, fastBy) => {
    const [a, b] = [await addDevice(), await addDevice("web", { fastBy })];
    await practise(a, "old");
    await settle(a, b);
    pass(3 * DAY);
    await clear(a);
    await practise(b, "b new");
    await settle(a, b);
    await practise(b, "b newer");
    await settle(a, b);
    expect(await sessions(b)).toEqual(["b new", "b newer"]);
  });
});
