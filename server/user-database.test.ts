/** Which database a user gets, with the host and the sign-in service played by this file. */
import { Webhook } from "svix";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => ((globalThis as any).__DEV__ = false));
vi.mock("react-native", () => ({ Platform: { OS: "web" } }));

const h = vi.hoisted(() => ({
  users: new Set<string>(),
  /** Runs before each answer of the sign-in service. */
  onLookUp: null as null | (() => void | Promise<void>),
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

import { app } from "./app";

const databases = new Set<string>();
/** What was asked of the host, in order. */
const asked: string[] = [];
/** The status the host answers a request with instead, if it matches. */
let trouble: { request: RegExp; status: number } | null = null;

const host = async (address: string, { method, body }: { method: string; body?: string }) => {
  const url = new URL(address);
  const [, name] = /^\/v1\/organizations\/org\/databases(?:\/([^/]+))?/.exec(url.pathname)!;
  const request = `${method} ${url.pathname.replace("/v1/organizations/org/databases", "")}`;
  asked.push(request);
  await new Promise((resolve) => setTimeout(resolve, 1));
  if (trouble?.request.test(request)) return new Response("trouble", { status: trouble.status });
  if (!name) {
    const wanted = JSON.parse(body!) as { name: string; group: string };
    expect(wanted.group).toBe("group");
    if (databases.has(wanted.name)) return new Response("exists", { status: 409 });
    databases.add(wanted.name);
    return Response.json({ database: { Name: wanted.name } });
  }
  if (!databases.has(name)) return new Response("not found", { status: 404 });
  if (method === "DELETE") {
    databases.delete(name);
    return Response.json({ database: name });
  }
  expect(url.search).toBe("?expiration=7d&authorization=full-access");
  return Response.json({ jwt: `token for ${name}` });
};

const SECRET = `whsec_${Buffer.from("a secret for this test").toString("base64")}`;
let log: string[] = [];
beforeEach(() => {
  databases.clear();
  h.users.clear();
  h.users.add("ann").add("ben");
  h.onLookUp = null;
  asked.length = 0;
  trouble = null;
  log = [];
  for (const level of ["log", "warn", "error"] as const)
    vi.spyOn(console, level).mockImplementation((...parts) => void log.push(parts.join(" ")));
  vi.stubGlobal("fetch", host);
  vi.stubEnv("CLERK_SECRET_KEY", "key");
  vi.stubEnv("TURSO_API_TOKEN", "key");
  vi.stubEnv("TURSO_ORG", "org");
  vi.stubEnv("TURSO_GROUP", "group");
  vi.stubEnv("TURSO_QUOTA_DB_URL", "");
  vi.stubEnv("CLERK_WEBHOOK_SECRET", SECRET);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const access = (user: string) =>
  app.request("/api/turso-token", {
    method: "POST",
    headers: { Authorization: `Bearer ${user}` },
  });

describe("asking for access", () => {
  it("tells which database it is for, by a name that the host takes", async () => {
    const { jwt, url } = await (await access("ann")).json();
    const [name] = databases;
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

  it("asks nothing but for the token once there is a database", async () => {
    await access("ann");
    asked.length = 0;
    h.onLookUp = () => expect.unreachable();
    expect((await access("ann")).status).toBe(200);
    expect(asked).toEqual([expect.stringMatching(/^POST \/user-\w+\/auth\/tokens$/)]);
  });

  it("makes one database for requests that come at once", async () => {
    const answers = await Promise.all(Array.from({ length: 5 }, () => access("ann")));
    expect(answers.map(({ status }) => status)).toEqual([200, 200, 200, 200, 200]);
    expect(databases.size).toBe(1);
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
    ["the database", /^POST $/, 500],
  ])("fails if the host refuses %s, and works at the next try", async (_, request, status) => {
    trouble = { request, status: 503 };
    expect((await access("ann")).status).toBe(status);
    trouble = null;
    expect((await access("ann")).status).toBe(200);
  });

  it("names no user in the log", async () => {
    await access("ann");
    expect(log.join()).toContain("Created user-");
    expect(log.join()).not.toMatch(/\bann\b/);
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
    return answer.status;
  };
  const created = () => send("user.created", { id: "ann" });
  const deleted = () => send("user.deleted", { id: "ann", object: "user", deleted: true });

  it("makes the database that the app then gets, once", async () => {
    expect([await created(), await created()]).toEqual([200, 200]);
    const [name] = databases;
    expect((await (await access("ann")).json()).url).toContain(name);
    expect(databases.size).toBe(1);
  });

  it("deletes it with the account, and nobody else's", async () => {
    await created();
    await access("ben");
    h.users.delete("ann");
    expect([await deleted(), await deleted()]).toEqual([200, 200]);
    expect(databases.size).toBe(1);
    expect((await (await access("ben")).json()).url).toContain([...databases][0]);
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
    expect(await created()).toBe(200);
    expect(databases.size).toBe(0);
  });

  it("wants to hear it again if the host fails, and is done then", async () => {
    await created();
    h.users.delete("ann");
    for (const status of [401, 429, 500]) {
      trouble = { request: /^DELETE/, status };
      expect(await deleted()).toBe(500);
      expect(databases.size).toBe(1);
    }
    trouble = null;
    expect(await deleted()).toBe(200);
    expect(databases.size).toBe(0);
  });

  it("wants to hear it again if the host is out of reach", async () => {
    vi.stubGlobal("fetch", async () => Promise.reject(new TypeError("fetch failed")));
    expect(await deleted()).toBe(500);
  });

  it("deletes nothing because the sign-in service does not know a user", async () => {
    await created();
    h.users.delete("ann");
    expect(await created()).toBe(200);
    expect((await access("ann")).status).toBe(200);
    expect(databases.size).toBe(1);
  });

  it("does not mind a line break at the end of a setting", async () => {
    for (const name of ["TURSO_ORG", "TURSO_GROUP", "TURSO_API_TOKEN", "CLERK_WEBHOOK_SECRET"])
      vi.stubEnv(name, `${process.env[name]}\n`);
    expect(await created()).toBe(200);
    const { url } = await (await access("ann")).json();
    expect(url).toMatch(/^libsql:\/\/user-[0-9a-f]{32}-org\.turso\.io$/);
  });

  it("does nothing that is not signed, names nobody or is about something else", async () => {
    await created();
    asked.length = 0;
    const other = `whsec_${Buffer.from("the secret of another").toString("base64")}`;
    expect(await send("user.deleted", { id: "ann" }, other)).toBe(401);
    expect(await send("user.deleted", { deleted: true })).toBe(400);
    expect(await send("user.updated", { id: "ann" })).toBe(200);
    expect(asked).toEqual([]);
  });
});
