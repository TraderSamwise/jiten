/** Which database a user gets, with the host and the sign-in service played by this file. */
import Database from "better-sqlite3";
import { Webhook } from "svix";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => ((globalThis as any).__DEV__ = false));
vi.mock("react-native", () => ({ Platform: { OS: "web" } }));

const h = vi.hoisted(() => ({
  users: new Set<string>(),
  /** Runs before each answer of the sign-in service. */
  onLookUp: null as null | (() => void | Promise<void>),
  /** What the server notes, in the database of the counters. */
  notes: null as null | Database.Database,
  /** What is asked of it, if it does not answer. */
  notesTrouble: null as null | "refuses" | "hangs" | "is slow",
}));
vi.mock("@libsql/client/web", () => ({
  createClient: () => {
    const run = async (work: () => unknown) => {
      if (h.notesTrouble === "hangs") return new Promise(() => {});
      if (h.notesTrouble === "refuses") throw new Error("no connection");
      if (h.notesTrouble === "is slow") await new Promise((resolve) => setTimeout(resolve, 60));
      return work();
    };
    return {
      batch: (statements: string[]) => run(() => statements.map((sql) => h.notes!.exec(sql))),
      execute: ({ sql, args }: { sql: string; args: object }) =>
        run(() => {
          const statement = h.notes!.prepare(sql);
          return { rows: statement.reader ? statement.all(args) : (statement.run(args), []) };
        }),
    };
  },
}));
vi.mock("@clerk/backend", () => ({
  verifyToken: async (sub: string) => ({ sub }),
  createClerkClient: () => ({
    users: {
      getUser: async (id: string) => {
        await h.onLookUp?.();
        if (!h.users.has(id)) throw Object.assign(new Error("Not Found"), { status: 404 });
        return { id };
      },
    },
  }),
}));

import { SYNC_UNAVAILABLE } from "@/lib/sync-unavailable";
import { resetQuotaState } from "@/api/_shared/rate-limit";
import { app } from "./app";

/** The size limit of each. */
const databases = new Map<string, string | undefined>();
/** What was asked of the host, in order. */
const asked: string[] = [];
/** Of each database this month. */
let rowsRead = 0;
let usageField = "usage";
/** What becomes of a request for a deletion on its way. */
let hostTrouble: (() => Promise<void>) | null = null;
/** Until then the host does not say it. */
let usageTrouble: Promise<void> | null = null;
/** Until then the host is at work on a new one. */
let making: Promise<void> | null = null;
/** The status the host answers a request with instead, if it matches. */
let trouble: { request: RegExp; status: number; body?: () => ReadableStream } | null = null;

/** What the host says of all databases together, and how often it was asked. */
let planUsage: object | null = null;
/** Its status if it says nothing. */
let planStatus = 500;
let looks = 0;
/** Until then it does not say it. */
let planTrouble: Promise<void> | null = null;

/** How Sentry answers. */
let sentryStatus = 200;
/** What was told to Sentry. */
const events: { fingerprint: string[]; message: string }[] = [];

const host = async (address: string, { method, body }: { method: string; body?: string }) => {
  const url = new URL(address);
  if (url.host === "sentry.example") {
    if (sentryStatus === 200) events.push(JSON.parse(body!.split("\n")[2]));
    return new Response("", { status: sentryStatus });
  }
  if (url.pathname === "/v1/organizations/org/usage") {
    looks++;
    await planTrouble;
    return planUsage ? Response.json(planUsage) : new Response("trouble", { status: planStatus });
  }
  const [, name] = /^\/v1\/organizations\/org\/databases(?:\/([^/]+))?/.exec(url.pathname)!;
  const request = `${method} ${url.pathname.replace("/v1/organizations/org/databases", "")}`;
  asked.push(request);
  await new Promise((resolve) => setTimeout(resolve, 1));
  if (method === "DELETE") await hostTrouble?.();
  if (trouble?.request.test(request))
    return new Response(trouble.body?.() ?? "trouble", { status: trouble.status });
  if (url.pathname.endsWith("/usage")) {
    await usageTrouble;
    if (!databases.has(name)) return new Response("not found", { status: 404 });
    if (!usageField) return Response.json({ database: { other: { rows_read: rowsRead } } });
    // If they are not the same, the larger one counts.
    const usage = { usage: { rows_read: 0 }, [usageField]: { rows_read: rowsRead } };
    return Response.json({ database: usage });
  }
  if (method === "GET")
    return Response.json({
      databases: [...databases.keys()].map((Name) => ({ Name, DbId: `id of ${Name}` })),
    });
  if (!name) {
    const wanted = JSON.parse(body!) as { name: string; group: string; size_limit?: string };
    expect(wanted.group).toBe("group");
    if (databases.has(wanted.name)) return new Response("exists", { status: 409 });
    databases.set(wanted.name, wanted.size_limit);
    await making;
    return Response.json({ database: { Name: wanted.name } });
  }
  // A name is taken before there is anything to get to.
  if (making && method === "POST") return new Response("not found", { status: 404 });
  if (!databases.has(name)) return new Response("not found", { status: 404 });
  if (method === "DELETE") {
    databases.delete(name);
    return Response.json({ database: name });
  }
  if (method === "PATCH") {
    expect(url.pathname).toMatch(/\/configuration$/);
    databases.set(name, (JSON.parse(body!) as { size_limit: string }).size_limit);
    return Response.json({ size_limit: "500000000" });
  }
  expect(url.search).toBe("?expiration=1d&authorization=full-access");
  return Response.json({ jwt: `token for ${name}` });
};

const brokenOff = () =>
  new ReadableStream({ start: (stream) => stream.error(new TypeError("terminated")) });

const SECRET = `whsec_${Buffer.from("a secret for this test").toString("base64")}`;
let log: string[] = [];
beforeEach(() => {
  databases.clear();
  h.users.clear();
  h.users.add("ann").add("ben");
  h.onLookUp = null;
  asked.length = events.length = looks = 0;
  planUsage = { organization: { usage: { storage_bytes: 1 }, databases: [] } };
  sentryStatus = 200;
  planStatus = 500;
  planTrouble = null;
  trouble = making = usageTrouble = hostTrouble = null;
  rowsRead = 0;
  usageField = "usage";
  h.notes = new Database(":memory:");
  h.notesTrouble = null;
  resetQuotaState();
  log = [];
  for (const level of ["log", "warn", "error"] as const)
    vi.spyOn(console, level).mockImplementation((...parts) => void log.push(parts.join(" ")));
  vi.stubGlobal("fetch", host);
  vi.stubEnv("CLERK_SECRET_KEY", "key");
  vi.stubEnv("TURSO_API_TOKEN", "key");
  vi.stubEnv("TURSO_ORG", "org");
  vi.stubEnv("TURSO_GROUP", "group");
  vi.stubEnv("TURSO_QUOTA_DB_URL", "libsql://counters");
  vi.stubEnv("TURSO_QUOTA_DB_TOKEN", "key");
  vi.stubEnv("CLERK_WEBHOOK_SECRET", SECRET);
  vi.stubEnv("EXPO_PUBLIC_SENTRY_DSN", "https://key@sentry.example/1");
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const noted = () => h.notes!.prepare("SELECT name FROM database_size_limits").pluck().all();

const access = (user: string) =>
  app.request("/api/turso-token", {
    method: "POST",
    headers: { Authorization: `Bearer ${user}` },
  });

describe("asking for access", () => {
  it("tells which database it is for, by a name that the host takes", async () => {
    const { jwt, url } = await (await access("ann")).json();
    const [name] = databases.keys();
    // SHA-256 of "ann", by another tool.
    expect(name).toBe("user-49915e0d7d4b402e3017d010bc1c0e83");
    expect(name).toMatch(/^[a-z0-9-]{1,53}$/);
    expect({ jwt, url }).toEqual({
      jwt: `token for ${name}`,
      url: `libsql://${name}-org.turso.io`,
    });
  });

  it("gives each user another one, and a user always the same", async () => {
    const urls = [];
    for (const user of ["ann", "ben", "ann"]) urls.push((await (await access(user)).json()).url);
    expect(urls[0]).toBe(urls[2]);
    expect(urls[0]).not.toBe(urls[1]);
    expect(databases.size).toBe(2);
  });

  it("makes none for an app that has nothing to send, and asks Clerk nothing", async () => {
    h.onLookUp = () => expect.unreachable();
    const look = () =>
      app.request("/api/turso-token?existing=1", {
        method: "POST",
        headers: { Authorization: "Bearer ann" },
      });
    const answer = await look();
    expect([answer.status, (await answer.json()).code]).toEqual([404, "no_database"]);
    expect(databases.size).toBe(0);
    h.onLookUp = null;
    // Another device of the account has something, or an app from before.
    const { url } = await (await access("ann")).json();
    expect(await (await look()).json()).toMatchObject({ url });
    expect(databases.size).toBe(1);
  });

  it("asks for the token and the rows read, and nothing else, once there is a database", async () => {
    await access("ann");
    asked.length = 0;
    h.onLookUp = () => expect.unreachable();
    expect((await access("ann")).status).toBe(200);
    expect(asked.toSorted()).toEqual([
      expect.stringMatching(/^GET \/user-\w+\/usage$/),
      expect.stringMatching(/^POST \/user-\w+\/auth\/tokens$/),
    ]);
  });

  it("makes one database for requests that come at once", async () => {
    const answers = await Promise.all(Array.from({ length: 5 }, () => access("ann")));
    expect(answers.map(({ status }) => status)).toEqual([200, 200, 200, 200, 200]);
    expect(databases.size).toBe(1);
    expect(asked.filter((request) => request.startsWith("DELETE"))).toEqual([]);
  });

  it("makes one for two devices that ask two servers, also while it is being made", async () => {
    vi.resetModules();
    const { app: another } = await import("./app");
    let end!: () => void;
    making = new Promise((resolve) => {
      end = () => {
        making = null;
        resolve();
      };
    });
    const answers = [app, another].map(async (server) =>
      server.request("/api/turso-token", {
        method: "POST",
        headers: { Authorization: "Bearer ann" },
      }),
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    end();
    const statuses = (await Promise.all(answers)).map(({ status }) => status).sort();
    // Who comes second may be told to ask again, and gets it then.
    expect(statuses[0]).toBe(200);
    expect([200, 503]).toContain(statuses[1]);
    const urls = [];
    for (let i = 0; i < 2; i++) urls.push((await (await access("ann")).json()).url);
    expect([urls[0] === urls[1], databases.size]).toEqual([true, 1]);
    expect(asked.filter((request) => request.startsWith("DELETE"))).toEqual([]);
  });

  it("makes none for an account that is gone, though its session is still good", async () => {
    h.users.delete("ann");
    const answer = await access("ann");
    expect(answer.status).toBe(401);
    expect(await answer.json()).toEqual({ error: "This account no longer exists." });
    expect(databases.size).toBe(0);
    expect(asked.some((request) => request === "POST ")).toBe(false);
  });

  it("leaves none behind if the account is deleted while it is made", async () => {
    let lookUps = 0;
    h.onLookUp = () => {
      if (++lookUps === 2) h.users.delete("ann");
    };
    expect((await access("ann")).status).toBe(401);
    expect(lookUps).toBe(2);
    expect(databases.size).toBe(0);
  });

  it("makes none while nobody can say whether there is such an account", async () => {
    h.onLookUp = () => {
      throw Object.assign(new Error("busy"), { status: 429 });
    };
    expect((await access("ann")).status).toBe(503);
    expect(databases.size).toBe(0);
  });

  it.each([
    ["the token", /tokens$/, 500],
    ["the database", /^POST $/, 503],
    ["another database", /^POST $/, 402],
  ])(
    "says that there is no sync now if the host refuses %s, and works at the next try",
    async (_, request, status) => {
      trouble = { request, status };
      const answer = await access("ann");
      expect(answer.status).toBe(503);
      expect(await answer.json()).toEqual({ error: SYNC_UNAVAILABLE, code: "sync_unavailable" });
      trouble = null;
      expect((await access("ann")).status).toBe(200);
    },
  );

  describe("once the plan has no more room", () => {
    const told = () => events.map(({ fingerprint, message }) => [fingerprint[0], message]);
    // Each topic is told once a day, and the tests before this may have told one on the real day.
    let day = Date.UTC(2100, 0, 1);
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["Date"], now: (day += 24 * 60 * 60 * 1000) });
    });
    afterEach(() => void vi.useRealTimers());

    it("tells us once a day, however often somebody is refused", async () => {
      trouble = { request: /^POST $/, status: 403 };
      for (let i = 0; i < 10; i++) expect((await access(i % 2 ? "ann" : "ben")).status).toBe(503);
      expect(told()).toHaveLength(1);
      vi.setSystemTime((day += 24 * 60 * 60 * 1000));
      await access("ann");
      expect(told()).toHaveLength(2);
    });
    /** So many others, and then one for ann. */
    const makeAfter = async (others: number) => {
      databases.clear();
      for (let i = 0; i < others; i++) databases.set(`other-${i}`, undefined);
      expect((await access("ann")).status).toBe(200);
    };

    it("goes on with the databases that are there, and tells us of the first refusal", async () => {
      await access("ben");
      trouble = { request: /^POST $/, status: 403 };
      expect((await access("ann")).status).toBe(503);
      expect((await access("ben")).status).toBe(200);
      expect(told()).toEqual([["no-database", "Turso gives no new database (403)"]]);
    });

    it("tells us before, at 70 databases and at each ten more", async () => {
      await makeAfter(68);
      expect(told()).toEqual([]);
      await makeAfter(69);
      await makeAfter(78);
      await makeAfter(79);
      expect(told().map(([topic]) => topic)).toEqual(["databases-70", "databases-80"]);
      expect(JSON.stringify(events)).not.toMatch(/ann|user-/);
    });

    it("gives access all the same if nobody can be told", async () => {
      trouble = { request: /^GET /, status: 500 };
      await makeAfter(80);
      trouble = null;
      vi.stubEnv("EXPO_PUBLIC_SENTRY_DSN", "");
      await makeAfter(80);
      expect(events).toEqual([]);
      expect(log.join()).toContain("Turso has 80 databases or more");
    });
  });

  it("names no user in the log", async () => {
    await access("ann");
    expect(log.join()).toContain("Created user-");
    expect(log.join()).not.toMatch(/\bann\b/);
  });
});

describe("the rows that were read of a database this month", () => {
  beforeEach(async () => void (await access("ann")));

  it("end its access above the limit, until the month is over, and we hear of it", async () => {
    rowsRead = 50_000_000;
    expect((await access("ann")).status).toBe(200);
    rowsRead++;
    const answer = await access("ann");
    expect(answer.status).toBe(503);
    expect(await answer.json()).toEqual({ error: SYNC_UNAVAILABLE, code: "sync_unavailable" });
    expect(events.map(({ message }) => message)).toEqual([expect.stringMatching(/as many rows/)]);
    expect(JSON.stringify(events)).not.toMatch(/ann|user-/);
    rowsRead = 0;
    expect((await access("ann")).status).toBe(200);
  });

  it.each([
    ["1000", 1_000],
    [" 1,000\n", 1_000],
    ["1_000", 1_000],
    ["", 50_000_000],
    ["none", 50_000_000],
    ["0", 50_000_000],
  ])("have the limit of the setting (%j)", async (setting, limit) => {
    vi.stubEnv("TURSO_ROWS_READ_A_MONTH", setting);
    rowsRead = limit;
    expect((await access("ann")).status).toBe(200);
    rowsRead++;
    expect((await access("ann")).status).toBe(503);
  });

  it("are found where the host's documentation has them too", async () => {
    rowsRead = 50_000_001;
    usageField = "total";
    expect((await access("ann")).status).toBe(503);
  });

  it.each([
    ["fails", () => (trouble = { request: /usage$/, status: 500 })],
    ["knows no such question", () => (trouble = { request: /usage$/, status: 404 })],
    ["answers something else", () => (usageField = "")],
    ["takes too long", () => (usageTrouble = new Promise(() => {}))],
  ])("stand in nobody's way if the host %s, and we hear of it once", async (_, begin) => {
    vi.resetModules();
    const { app: another } = await import("./app");
    rowsRead = 1e9;
    begin();
    const from = Date.now();
    const headers = { Authorization: "Bearer ann" };
    for (let time = 0; time < 2; time++) {
      const answer = await another.request("/api/turso-token", { method: "POST", headers });
      expect(answer.status).toBe(200);
    }
    expect(Date.now() - from).toBeLessThan(4_500);
    expect(events.map(({ message }) => message)).toEqual([expect.stringMatching(/does not say/)]);
    expect(JSON.stringify(events)).not.toMatch(/ann|user-/);
  });

  it("do not count for an account that has none yet", async () => {
    rowsRead = 1e9;
    expect((await access("ben")).status).toBe(200);
    expect(events).toEqual([]);
  });
});

describe("the size limit of a database", () => {
  const LIMIT = "200mb";
  const told = () => asked.filter((request) => request.startsWith("PATCH"));
  /** As another process of the server, which knows only what is noted. */
  const restart = async () => {
    vi.resetModules();
    const { app: another } = await import("./app");
    return (user: string) =>
      another.request("/api/turso-token", {
        method: "POST",
        headers: { Authorization: `Bearer ${user}` },
      });
  };

  it("is there from the beginning, and the host is not told again", async () => {
    await access("ann");
    await access("ann");
    expect([...databases.values()]).toEqual([LIMIT]);
    asked.length = 0;
    expect((await (await restart())("ann")).status).toBe(200);
    expect(asked.filter((request) => !/(tokens|usage)$/.test(request))).toEqual([]);
  });

  it("comes to a database that was there before, once", async () => {
    await access("ann");
    const [name] = databases.keys();
    databases.set(name, undefined);
    h.notes!.exec("DELETE FROM database_size_limits");
    asked.length = 0;
    const ask = await restart();
    for (let i = 0; i < 3; i++) expect((await ask("ann")).status).toBe(200);
    expect(databases.get(name)).toBe(LIMIT);
    expect(told()).toEqual([`PATCH /${name}/configuration`]);
  });

  it("comes again if it has another value now", async () => {
    await access("ann");
    h.notes!.exec("UPDATE database_size_limits SET size_limit = '1mb'");
    asked.length = 0;
    expect((await (await restart())("ann")).status).toBe(200);
    expect(told()).toHaveLength(1);
    const limits = h.notes!.prepare("SELECT size_limit FROM database_size_limits").pluck().all();
    expect(limits).toEqual([LIMIT]);
  });

  it("does not stand in the way of a token if the host refuses it, and is tried again", async () => {
    await access("ann");
    h.notes!.exec("DELETE FROM database_size_limits");
    const ask = await restart();
    trouble = { request: /^PATCH/, status: 500 };
    expect((await ask("ann")).status).toBe(200);
    expect(log.join()).toContain("No size limit for user-");
    trouble = null;
    asked.length = 0;
    expect((await ask("ann")).status).toBe(200);
    expect(told()).toHaveLength(1);
  });

  it.each(["refuses", "hangs"] as const)(
    "does not either if the notes' database %s",
    async (how) => {
      await access("ann");
      const ask = await restart();
      h.notesTrouble = how;
      asked.length = 0;
      const from = Date.now();
      expect((await ask("ann")).status).toBe(200);
      // That is how long the count of the requests waits.
      expect(Date.now() - from).toBeLessThan(1_500);
      expect(told()).toEqual([]);
      if (how === "hangs") expect(log.join()).toMatch(/Not known in time whether user-/);
    },
  );

  it("comes also if the note takes longer to read than the host takes for a token", async () => {
    await access("ann");
    h.notes!.exec("DELETE FROM database_size_limits");
    const ask = await restart();
    h.notesTrouble = "is slow";
    asked.length = 0;
    expect((await ask("ann")).status).toBe(200);
    expect(told()).toHaveLength(1);
  });

  it("is forgotten with the database", async () => {
    await access("ann");
    const { deleteDatabase } = await import("./lib/user-database");
    await deleteDatabase("ann");
    expect(noted()).toEqual([]);
  });
});

describe("what the sign-in service says", () => {
  const send = async (type: string, data: object, secret = SECRET) => {
    const body = JSON.stringify({ type, data });
    const now = new Date();
    const answer = await app.request("/api/provision-db", {
      method: "POST",
      headers: {
        "svix-id": "msg",
        "svix-timestamp": String(Math.floor(now.getTime() / 1000)),
        "svix-signature": new Webhook(secret).sign("msg", now, body),
      },
      body,
    });
    answered = await answer.text();
    return answer.status;
  };
  let answered: string;
  const created = () => send("user.created", { id: "ann" });
  const deleted = () => send("user.deleted", { id: "ann", object: "user", deleted: true });

  it("makes no database at a sign-up, but at the app's first request", async () => {
    expect([await created(), await created()]).toEqual([200, 200]);
    expect([asked, databases.size]).toEqual([[], 0]);
    expect((await access("ann")).status).toBe(200);
    expect(databases.size).toBe(1);
  });

  it("is content with the end of an account that never synced", async () => {
    await created();
    h.users.delete("ann");
    expect([await deleted(), await deleted()]).toEqual([200, 200]);
    expect((await access("ann")).status).toBe(401);
    expect([databases.size, noted()]).toEqual([0, []]);
  });

  it("deletes it with the account, and nobody else's", async () => {
    await access("ann");
    await access("ben");
    h.users.delete("ann");
    const [name] = databases.keys();
    expect([await deleted(), await deleted()]).toEqual([200, 200]);
    expect(databases.size).toBe(1);
    // The name that the log has of its beginning, and once, as the second time there was none.
    for (const word of ["Created", "Deleted"])
      expect(log.filter((line) => line.includes(`${word} ${name}`))).toHaveLength(1);
    expect((await (await access("ben")).json()).url).toContain([...databases.keys()][0]);
    expect(asked.filter((request) => request === "POST ")).toHaveLength(2);
  });

  it("does not bring it back if the news of the account comes after its end", async () => {
    h.users.delete("ann");
    expect([await deleted(), await created()]).toEqual([200, 200]);
    expect(databases.size).toBe(0);
    expect((await access("ann")).status).toBe(401);
    expect(databases.size).toBe(0);
  });

  it.each([1, 2])("leaves none behind if it is deleted at look-up %i of its making", async (at) => {
    let lookUps = 0;
    h.onLookUp = async () => {
      if (++lookUps !== at) return;
      h.users.delete("ann");
      expect(await deleted()).toBe(200);
    };
    expect((await access("ann")).status).toBe(401);
    expect([databases.size, noted()]).toEqual([0, []]);
  });

  it("wants to hear it again if the host fails, and is done then", async () => {
    await access("ann");
    h.users.delete("ann");
    for (const status of [401, 429, 500]) {
      trouble = { request: /^DELETE/, status };
      expect(await deleted()).toBe(503);
      expect(databases.size).toBe(1);
    }
    expect(events.map(({ message }) => message)).toEqual([
      expect.stringMatching(/still has data here\. Turso answered 401$/),
    ]);
    trouble = null;
    expect(await deleted()).toBe(200);
    expect(databases.size).toBe(0);
  });

  it.each(["refuses", "hangs"] as const)(
    "wants to hear it again if the notes' database %s, and leaves no note then",
    async (how) => {
      await access("ann");
      const [name] = databases.keys();
      h.users.delete("ann");
      h.notesTrouble = how;
      expect(await deleted()).toBe(503);
      expect(log.join()).toContain(`Could not forget the size limit of ${name}`);
      h.notesTrouble = null;
      expect(noted()).toEqual([name]);
      expect(await deleted()).toBe(200);
      expect([databases.size, noted()]).toEqual([0, []]);
    },
  );

  it("leaves no note of an account that goes while its database is made", async () => {
    await access("ben");
    const [ben] = databases.keys();
    let lookUps = 0;
    h.onLookUp = () => {
      if (++lookUps !== 2) return;
      h.users.delete("ann");
      h.notesTrouble = "refuses";
    };
    expect((await access("ann")).status).toBe(503);
    h.notesTrouble = null;
    expect(await deleted()).toBe(200);
    expect((await access("ann")).status).toBe(401);
    expect([[...databases.keys()], noted()]).toEqual([[ben], [ben]]);
  });

  it("wants to hear it again if the host is out of reach", async () => {
    vi.stubGlobal("fetch", async () => Promise.reject(new TypeError("fetch failed")));
    expect(await deleted()).toBe(503);
  });

  it.each([
    ["Turso answered 403", () => (trouble = { request: /^DELETE/, status: 403 })],
    [
      "Turso answered 502",
      () => (trouble = { request: /^DELETE/, status: 502, body: () => brokenOff() }),
    ],
    [
      "Turso did not answer",
      () => (hostTrouble = () => Promise.reject(new TypeError("fetch failed"))),
    ],
    ["Turso took too long", () => (hostTrouble = () => new Promise(() => {}))],
    ["The note of its size limit stays", () => (h.notesTrouble = "refuses")],
    ["Missing TURSO_API_TOKEN", () => vi.stubEnv("TURSO_API_TOKEN", "")],
  ])("tells us if a deletion fails, and why (%s)", async (why, begin) => {
    await access("ann");
    // Each case has a day of its own, as it is told once a day.
    const now = vi.spyOn(Date.prototype, "toISOString").mockReturnValue(why.slice(-10));
    begin();
    expect(await deleted()).toBeGreaterThanOrEqual(500);
    now.mockRestore();
    expect(events.map(({ message }) => message)).toEqual([expect.stringContaining(why)]);
    expect(JSON.stringify(events)).not.toMatch(/ann|user-/);
    expect(answered).not.toMatch(new RegExp(`${why}|ann|user-`));
  });

  it("deletes nothing because the sign-in service does not know a user", async () => {
    await access("ann");
    h.users.delete("ann");
    expect(await created()).toBe(200);
    expect((await access("ann")).status).toBe(200);
    expect(databases.size).toBe(1);
  });

  it("does not mind a line break at the end of a setting", async () => {
    for (const name of ["TURSO_ORG", "TURSO_GROUP", "TURSO_API_TOKEN", "CLERK_WEBHOOK_SECRET"])
      vi.stubEnv(name, `${process.env[name]}\n`);
    const { url } = await (await access("ann")).json();
    expect(await deleted()).toBe(200);
    expect(url).toMatch(/^libsql:\/\/user-[0-9a-f]{32}-org\.turso\.io$/);
  });

  it("does nothing that is not signed, names nobody or is about something else", async () => {
    await access("ann");
    asked.length = 0;
    const other = `whsec_${Buffer.from("the secret of another").toString("base64")}`;
    expect(await send("user.deleted", { id: "ann" }, other)).toBe(401);
    expect(await send("user.deleted", { deleted: true })).toBe(400);
    expect(await send("user.updated", { id: "ann" })).toBe(200);
    expect(asked).toEqual([]);
  });
});

describe("the usage of all databases together", () => {
  /** One database for each of these numbers of rows, and one that is gone since. */
  const use = (rows: number[], other: object = {}) => {
    const names = rows.map((_, i) => `user-${i}`);
    for (const name of names) databases.set(name, "200mb");
    const all = rows.reduce((a, b) => a + b, 0);
    const each = names.map((name, i) => ({ uuid: `id of ${name}`, usage: { rows_read: rows[i] } }));
    planUsage = { organization: { usage: { rows_read: all, ...other }, databases: each } };
  };
  const told = () => events.map(({ message }) => message);
  /** As another process of the server would, which knows nothing of this one but its notes. */
  const fromAnother = async () => {
    vi.resetModules();
    const { app: another } = await import("./app");
    const headers = { Authorization: "Bearer ann" };
    return another.request("/api/turso-token", { method: "POST", headers });
  };
  beforeEach(() => vi.useFakeTimers({ now: Date.UTC(2027, 0, 5, 12), toFake: ["Date"] }));
  afterEach(() => void vi.useRealTimers());
  const wait = (hours: number) => vi.setSystemTime(Date.now() + hours * 3_600_000);

  it("is told at half of the plan, with the database that used most", async () => {
    use([1_000_000, 240_000_000, 8_999_999]);
    await fromAnother();
    expect(told()).toEqual([]);
    wait(1);
    use([1_000_000, 240_000_000, 9_000_000]);
    expect((await fromAnother()).status).toBe(200);
    expect(told()).toEqual([
      "Turso: over 50% of the plan, 250,000,000 of 500,000,000 rows read this month. Most by user-1: 240,000,000",
    ]);
    expect(JSON.stringify(events)).not.toMatch(/ann/);
  });

  it("is told again at each step, once a day by all processes together", async () => {
    const steps: string[] = [];
    for (const rows of [250e6, 260e6, 375e6, 449e6, 450e6, 500e6]) {
      use([rows]);
      await fromAnother();
      wait(1);
      steps.push(`${events.length}`);
    }
    expect(steps).toEqual(["1", "1", "2", "2", "3", "3"]);
    wait(24);
    await fromAnother();
    expect(told().map((message) => /over (\d+)%/.exec(message)![1])).toEqual([
      "50",
      "75",
      "90",
      "90",
    ]);
    // Sentry can keep quiet about what it has heard of before.
    expect(events[0].fingerprint[0]).toMatch(/2027-01/);
  });

  it("is looked at once an hour, whoever asks and whatever process answers", async () => {
    await Promise.all([access("ann"), access("ben"), access("ann")]);
    await fromAnother();
    wait(0.5);
    await fromAnother();
    expect(looks).toBe(1);
    wait(0.5);
    await fromAnother();
    await access("ann");
    expect(looks).toBe(2);
  });

  it("is told for what is written and stored as well", async () => {
    use([1], { rows_written: 7_500_000, storage_bytes: 4_600_000_000 });
    await fromAnother();
    expect(told()).toEqual([
      expect.stringContaining("over 75% of the plan, 7,500,000 of 10,000,000 rows written"),
      expect.stringContaining("over 90% of the plan, 4,600,000,000 of 5,000,000,000 bytes stored"),
    ]);
  });

  it("is looked at also when the host gives no access, and if the notes cannot be read", async () => {
    use([450e6]);
    h.notesTrouble = "refuses";
    trouble = { request: /tokens$/, status: 500 };
    expect((await fromAnother()).status).toBe(503);
    expect(told()).toContainEqual(expect.stringContaining("over 90%"));
  });

  it.each([
    ["has other fields", { organization: { usage: { rows: 1 }, databases: {} } }],
    ["is empty", {}],
    ["is nothing", null],
    [
      "has a word for a number",
      { organization: { usage: { storage_bytes: 1, rows_read: "460,000,000" } } },
    ],
    ["is a refusal (401)", 401],
    ["is a refusal (404)", 404],
    ["is a failure", 500],
  ])("is told of once a day if the answer %s, and not once an hour", async (_, answer) => {
    planUsage = typeof answer === "number" ? null : { toJSON: () => answer };
    if (typeof answer === "number") planStatus = answer;
    for (let hour = 0; hour < 5; hour++, wait(1)) {
      expect((await fromAnother()).status).toBe(200);
      expect((await access("ann")).status).toBe(200);
    }
    expect([looks, told()]).toEqual([5, [expect.stringMatching(/does not say how much/)]]);
    wait(24);
    await fromAnother();
    expect(told()).toHaveLength(2);
  });

  it.each([
    ["nothing", null],
    ["no numbers", { uuid: "x", usage: { rows_read: "many" }, total: null }],
  ])("is told also if the host says %s of a database", async (_, odd) => {
    use([460e6]);
    (planUsage as any).organization.databases.push(odd);
    await fromAnother();
    expect(told()).toEqual([expect.stringMatching(/over 90%.*Most by user-0: 460,000,000$/)]);
  });

  it("is told with the id if the list of databases does not come", async () => {
    use([460e6]);
    vi.stubGlobal("fetch", (address: string, init: { method: string; body?: string }) =>
      init.method === "GET" && /databases$/.test(address)
        ? new Promise(() => {})
        : host(address, init),
    );
    await fromAnother();
    expect(told()).toEqual([expect.stringMatching(/Most by the one with the id id of user-0/)]);
  });

  it("goes by what the databases say if that is more, or if the whole is left out", async () => {
    use([260e6, 120e6]);
    Object.assign(planUsage!, {
      organization: { ...(planUsage as any).organization, usage: { storage_bytes: 1 } },
    });
    await fromAnother();
    expect(told()).toEqual([expect.stringContaining("over 75% of the plan, 380,000,000 of")]);
  });

  it("is told at the next look if Sentry did not take it", async () => {
    use([300e6]);
    sentryStatus = 429;
    await fromAnother();
    sentryStatus = 200;
    await fromAnother();
    expect([told(), log.join("\n")]).toEqual([[], expect.stringMatching(/did not take it: 429/)]);
    wait(1);
    await fromAnother();
    wait(1);
    await fromAnother();
    expect(told()).toHaveLength(1);
  });

  it("holds a token up for two seconds at most, whatever does not answer", async () => {
    use([460e6], { rows_written: 9_500_000, storage_bytes: 4_900_000_000 });
    vi.stubGlobal("fetch", (address: string, init: { method: string; body?: string }) =>
      address.includes("sentry.example") || (init.method === "GET" && /databases$/.test(address))
        ? new Promise(() => {})
        : host(address, init),
    );
    const from = performance.now();
    expect((await fromAnother()).status).toBe(200);
    expect(performance.now() - from).toBeLessThan(2_300);
  });

  it("names the id if the name is not to be had", async () => {
    use([300e6]);
    trouble = { request: /^GET $/, status: 500 };
    await fromAnother();
    expect(told()).toEqual([expect.stringContaining("Most by the one with the id id of user-0")]);
  });

  it("stands in nobody's way if the host does not answer", async () => {
    planTrouble = new Promise(() => {});
    const from = performance.now();
    expect((await fromAnother()).status).toBe(200);
    expect(performance.now() - from).toBeLessThan(2_300);
    expect(log.join("\n")).toMatch(/Could not look at the usage of all databases/);
    expect((await fromAnother()).status).toBe(200);
    expect(looks).toBe(1);
  });
});
