import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getCloudAccess } from "@/lib/turso-token";
import { sessionTokenOf } from "@/test/session-token";
import { createTursoClient } from "./turso-client";

const storage = vi.hoisted(() => new Map<string, string>());
vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: async (key: string) => storage.get(key) ?? null,
    setItem: async (key: string, value: string) => {
      if (server.isDeviceFull) throw new Error("QuotaExceededError");
      storage.set(key, value);
    },
  },
}));
vi.mock("@/lib/env", () => ({ env: {} }));

const URL_OF_ANN = "libsql://ann-org.example";
const KEY = "turso_token_ann";
const store = (jwt: string) => storage.set(KEY, JSON.stringify({ jwt, url: URL_OF_ANN }));
const stored = () => JSON.parse(storage.get(KEY)!).jwt;

/** The token the database takes, and those our own server hands out. */
const server = {
  accepts: "",
  makes: [] as (string | null)[],
  asked: 0,
  isDeviceFull: false,
  refusesWith: 401,
};
const sent: string[] = [];
const addresses = new Set<string>();
const answer = async (input: string | Request) => {
  if (typeof input === "string") {
    server.asked++;
    const jwt = server.makes.shift();
    return new Response(JSON.stringify({ jwt, url: URL_OF_ANN }), { status: jwt ? 200 : 500 });
  }
  addresses.add(new URL(input.url).host);
  const { requests } = JSON.parse(await input.text());
  sent.push(...requests.flatMap((request: any) => request.stmt?.sql ?? []));
  if (input.headers.get("authorization") !== `Bearer ${server.accepts}`)
    return new Response('{"error":"Unauthorized"}', {
      status: server.refusesWith,
      headers: { "content-type": "application/json" },
    });
  const result = { cols: [{ name: "n" }], rows: [[{ type: "integer", value: "1" }]] };
  const results = requests.map(({ type }: any) => ({
    type: "ok",
    response: { type, result: { ...result, affected_row_count: 0, last_insert_rowid: null } },
  }));
  return new Response(JSON.stringify({ baton: null, base_url: null, results }), {
    headers: { "content-type": "application/json" },
  });
};
vi.stubGlobal("fetch", answer);
// The library has a fetch of its own, which would reach the hosted service.
vi.mock("@libsql/client/web", async (importOriginal) => {
  const library = await importOriginal<typeof import("@libsql/client/web")>();
  const createClient: typeof library.createClient = (config) =>
    library.createClient({ ...config, fetch: config.fetch ?? answer });
  return { ...library, createClient };
});

const SESSION = sessionTokenOf("ann");
async function open() {
  const access = (refused?: string) => getCloudAccess("ann", async () => SESSION, "", refused);
  return createTursoClient(await access(), access);
}
const read = (client: Awaited<ReturnType<typeof open>>) =>
  client.execute("SELECT 1 AS n").then(({ rows }) => rows[0].n);

beforeEach(() => {
  storage.clear();
  store("stored");
  Object.assign(server, {
    ...{ accepts: "stored", makes: [], asked: 0, isDeviceFull: false, refusesWith: 401 },
  });
  sent.length = 0;
  addresses.clear();
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("uses what is stored while the server takes its token", async () => {
  const client = await open();
  expect(await read(client)).toBe(1);
  expect(server.asked).toBe(0);
});

it("goes to the database that the server names, and keeps that with the token", async () => {
  storage.clear();
  Object.assign(server, { accepts: "new", makes: ["new"] });
  expect(await read(await open())).toBe(1);
  expect([...addresses]).toEqual(["ann-org.example"]);
  expect(JSON.parse(storage.get(KEY)!)).toEqual({ jwt: "new", url: URL_OF_ANN });
});

it.each(["e30.e30.c2ln", '{"jwt":"stored"}', "null", '"stored"', "{"])(
  "asks the server if what is stored says not both (%s)",
  async (text) => {
    storage.set(KEY, text);
    Object.assign(server, { accepts: "new", makes: ["new"] });
    expect(await read(await open())).toBe(1);
    expect(server.asked).toBe(1);
  },
);

it("has no access if the server does not say to which database", async () => {
  storage.clear();
  vi.spyOn(Response.prototype, "json").mockResolvedValueOnce({ jwt: "new" });
  server.makes = ["new"];
  await expect(open()).rejects.toThrow("gave no access to your data");
  expect(storage.has(KEY)).toBe(false);
});

it("replaces a stored token that the server refuses, and sends the request again", async () => {
  Object.assign(server, { accepts: "new", makes: ["new"] });
  const client = await open();
  expect(await read(client)).toBe(1);
  expect(sent).toEqual(["SELECT 1 AS n", "SELECT 1 AS n"]);
  expect(stored()).toBe("new");
  expect(await read(client)).toBe(1);
  expect(await read(await open())).toBe(1);
  expect(server.asked).toBe(1);
});

it("says that there is no access, and asks again a minute later, if there is no new token yet", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  Object.assign(server, { accepts: "new", makes: [null, "new"] });
  const client = await open();
  for (let i = 0; i < 3; i++)
    await expect(read(client)).rejects.toThrow("gave no access to your data (500)");
  expect(server.asked).toBe(1);
  vi.setSystemTime(Date.now() + 60_000);
  expect(await read(client)).toBe(1);
  expect(server.asked).toBe(2);
});

describe("with a server that does not say 401 of an expired token", () => {
  /** With both characters that base64url has in place of others. */
  const lasting = (seconds: number) => {
    const claims = { id: "~~~???", exp: Math.floor(Date.now() / 1000) + seconds };
    const base64 = Buffer.from(JSON.stringify(claims)).toString("base64url");
    expect(base64).toMatch(/-.*_|_.*-/);
    return `e30.${base64}.c2ln`;
  };
  const DAY = 86_400;

  it.each([400, 403])(
    "replaces an expired one after a %i, and sends the request again",
    async (status) => {
      store(lasting(-1));
      const token = lasting(7 * DAY);
      Object.assign(server, { accepts: token, makes: [token], refusesWith: status });
      const client = await open();
      for (let i = 0; i < 2; i++) expect(await read(client)).toBe(1);
      expect(sent).toHaveLength(3);
      expect([server.asked, stored()]).toEqual([1, token]);
    },
  );

  it.each([
    ["is still good", lasting(DAY), 400],
    ["cannot be read", "stored", 400],
    ["never expires", `e30.${btoa('{"a":"rw"}')}.c2ln`, 403],
    ["has expired, when the server is out of order", lasting(-1), 500],
  ])("keeps one that %s", async (_, token, status) => {
    store(token);
    Object.assign(server, { accepts: "another", makes: ["another"], refusesWith: status });
    await expect(read(await open())).rejects.toThrow(`HTTP status ${status}`);
    expect(server.asked).toBe(0);
  });

  it("does not go on asking on a device whose clock is far ahead", async () => {
    store(lasting(-1));
    const makes = [lasting(-1), lasting(-2), lasting(-3)];
    Object.assign(server, { accepts: "none", makes, refusesWith: 400 });
    const client = await open();
    for (let i = 0; i < 3; i++) await expect(read(client)).rejects.toThrow("HTTP status 400");
    expect(server.asked).toBe(2);
  });
});

it("does not wait for the clock if it was set back", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  Object.assign(server, { accepts: "new", makes: [null, "new"] });
  const client = await open();
  await expect(read(client)).rejects.toThrow("500");
  vi.setSystemTime(Date.now() - 86_400_000);
  expect(await read(client)).toBe(1);
});

it("takes a lost connection for what it is, also half way through the answer", async () => {
  Object.assign(server, { accepts: "new", makes: ["new"] });
  vi.spyOn(Response.prototype, "json").mockRejectedValueOnce(new TypeError("Failed to fetch"));
  const client = await open();
  await expect(read(client)).rejects.toThrow("Failed to fetch");
  server.makes = ["new"];
  expect(await read(client)).toBe(1);
});

it("uses a new token that the device has no room to store", async () => {
  Object.assign(server, { accepts: "new", makes: ["new"], isDeviceFull: true });
  const client = await open();
  for (let i = 0; i < 2; i++) expect(await read(client)).toBe(1);
  expect(server.asked).toBe(1);
});

it("asks for no more than two tokens a minute if the server refuses them", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  Object.assign(server, { accepts: "none", makes: ["a", "b", "c", "d"] });
  const client = await open();
  for (let i = 0; i < 3; i++) await expect(read(client)).rejects.toThrow("HTTP status 401");
  expect(server.asked).toBe(2);
  vi.setSystemTime(Date.now() + 60_000);
  server.accepts = "c";
  expect(await read(client)).toBe(1);
});

it("gets a new token if the one on the device has expired too", async () => {
  Object.assign(server, { accepts: "a", makes: ["a", "b"], isDeviceFull: true });
  const client = await open();
  expect(await read(client)).toBe(1);
  server.accepts = "b";
  expect(await read(client)).toBe(1);
  expect(server.asked).toBe(2);
});

it("asks again at once if there was no connection to ask for a token", async () => {
  Object.assign(server, { accepts: "new", makes: ["new"] });
  const session = vi.fn(async (): Promise<string | null> => null);
  const client = createTursoClient({ jwt: "stored", url: URL_OF_ANN }, (old) =>
    getCloudAccess("ann", session, "", old),
  );
  await expect(read(client)).rejects.toThrow("Network request failed");
  session.mockResolvedValue(SESSION);
  expect(await read(client)).toBe(1);
});

describe("with a session token of another account", () => {
  const OTHER = sessionTokenOf("ben");
  const allStored = () => [...storage];

  it("asks the server for nothing", async () => {
    storage.clear();
    server.makes = ["of ben"];
    await expect(getCloudAccess("ann", async () => OTHER, "")).rejects.toThrow("Another account");
    expect(server.asked).toBe(0);
    expect(allStored()).toEqual([]);
  });

  it("stores and uses nothing if that account signed in during the request", async () => {
    const kept = allStored();
    server.makes = ["new"];
    const tokens = [SESSION, OTHER];
    const access = getCloudAccess("ann", async () => tokens.shift()!, "", "stored");
    await expect(access).rejects.toThrow("Another account");
    expect(server.asked).toBe(1);
    expect(allStored()).toEqual(kept);
  });

  it.each([
    ["nobody is signed in", async () => null],
    ["Clerk does not say who is signed in", () => Promise.reject(new Error("no such session"))],
  ])("stores nothing if %s after the request", async (_, then) => {
    const kept = allStored();
    server.makes = ["new"];
    const ask = vi.fn<() => Promise<string | null>>(then).mockResolvedValueOnce(SESSION);
    const access = await getCloudAccess("ann", ask, "", "stored");
    expect(access.jwt).toBe("new");
    expect(allStored()).toEqual(kept);
  });
});
