/** How often each route may be asked, with the real counters in a local database. */
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => ((globalThis as any).__DEV__ = false));
vi.mock("react-native", () => ({ Platform: { OS: "web" } }));
const clerk = vi.hoisted(() => ({
  /** When an account was made, by its name. The others are old. */
  madeAt: {} as Record<string, number>,
  lookUps: 0,
}));
vi.mock("@clerk/backend", () => ({
  verifyToken: async (sub: string) => ({ sub }),
  createClerkClient: () => ({
    users: {
      getUser: async (id: string) => {
        clerk.lookUps++;
        if (Number.isNaN(clerk.madeAt[id])) throw new Error("busy");
        return { createdAt: clerk.madeAt[id] ?? 0, publicMetadata: {} };
      },
    },
  }),
}));
vi.mock("./lib/kanji-lore", () => ({
  glyphOriginFor: async () => null,
  crowdStoryFor: async () => null,
}));

const h = vi.hoisted(() => ({ db: null as any, trouble: null as null | "refuses" | "hangs" }));
vi.mock("@libsql/client/web", () => ({
  createClient: () => {
    const run = async (work: () => unknown) => {
      await Promise.resolve();
      if (h.trouble === "hangs") return new Promise(() => {});
      if (h.trouble === "refuses") throw new Error("no connection");
      return work();
    };
    return {
      batch: (statements: string[]) => run(() => statements.map((sql) => h.db.exec(sql))),
      execute: ({ sql, args }: { sql: string; args: object }) =>
        run(() => {
          const statement = h.db.prepare(sql);
          return { rows: statement.reader ? statement.all(args) : (statement.run(args), []) };
        }),
    };
  },
}));

import { allowUncountedAi, resetQuotaState } from "@/api/_shared/rate-limit";
import { getApiErrorMessage } from "@/lib/api-error";
import { AI_UNAVAILABLE } from "../lib/ai-errors";
import { app } from "./app";

const answers = async (url: string) =>
  url.includes("openai.com")
    ? Response.json({
        output_text: JSON.stringify({
          examples: [{ japanese: "猫だ", reading: "", english: "", note: "" }],
        }),
      })
    : url.endsWith("/usage")
      ? Response.json({
          organization: { usage: { storage_bytes: 1 } },
          database: { usage: { rows_read: 1 } },
        })
      : Response.json({ jwt: "jwt" });
const upstream = vi.fn(answers);

/** Ten seconds into a window of any length. */
const START = Date.UTC(2026, 0, 1, 12, 0, 10);
beforeEach(() => {
  vi.useFakeTimers({ now: START });
  for (const level of ["warn", "error"] as const)
    vi.spyOn(console, level).mockImplementation(() => {});
  h.db = new Database(":memory:");
  h.trouble = null;
  resetQuotaState();
  vi.stubGlobal("fetch", upstream);
  for (const name of ["CLERK_SECRET_KEY", "OPENAI_API_KEY", "TURSO_ORG", "TURSO_API_TOKEN"])
    vi.stubEnv(name, "x");
  vi.stubEnv("TURSO_QUOTA_DB_URL", "libsql://counters");
  vi.stubEnv("TURSO_QUOTA_DB_TOKEN", "key");
});
afterEach(() => {
  h.db.close();
  upstream.mockReset().mockImplementation(answers);
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const post = (path: string, user: string, body?: object) =>
  app.request(path, {
    method: "POST",
    headers: { Authorization: `Bearer ${user}`, "Content-Type": "application/json" },
    body: body && JSON.stringify(body),
  });
const ASK = {
  ai: (user: string) => post("/api/words/example-sentences", user, { word: "猫" }),
  token: (user: string) => post("/api/turso-token", user),
  proxy: (address: string) =>
    app.request("/proxy/aozora/cards/1/files/1_2.html", {
      headers: { "x-vercel-forwarded-for": address },
    }),
};

/** All at once, and how many got an answer. */
async function many(count: number, ask: () => Response | Promise<Response>) {
  const statuses = (await Promise.all(Array.from({ length: count }, ask))).map((r) => r.status);
  expect(statuses.every((status) => status === 200 || status === 429)).toBe(true);
  return statuses.filter((status) => status === 200).length;
}
const wait = (seconds: number) => vi.setSystemTime(Date.now() + seconds * 1000);

describe.each([
  ["ai", 40, 50, "50 seconds"],
  ["token", 60, 590, "10 minutes"],
  ["proxy", 300, 590, "10 minutes"],
] as const)("%s", (name, limit, seconds, inWords) => {
  it(`answers ${limit} requests at once, says when it will again, and then does`, async () => {
    expect(await many(limit + 20, () => ASK[name]("1.1.1.1"))).toBe(limit);
    const refused = await ASK[name]("1.1.1.1");
    expect([refused.status, refused.headers.get("retry-after")]).toEqual([429, String(seconds)]);
    expect(await refused.json()).toMatchObject({
      error: `Too many requests. Try again in ${inWords}.`,
      code: "too_many_requests",
    });
    // Nobody else has to wait, and nothing was asked for those who were refused.
    expect((await ASK[name]("2.2.2.2")).status).toBe(200);
    // The size limit of a database and the rows read come with a token, and are no requests of their own.
    const asked = upstream.mock.calls.filter(([url]) => !/\/(configuration|usage)$/.test(url));
    expect(asked).toHaveLength(limit + 1);
    wait(seconds);
    expect((await ASK[name]("1.1.1.1")).status).toBe(200);
  });
});

it("spends nothing of a day on requests that came too fast", async () => {
  await many(60, () => ASK.ai("ann"));
  expect(h.db.prepare("SELECT count FROM ai_user_usage").pluck().all()).toEqual([40]);
  expect(h.db.prepare("SELECT count FROM ai_global_usage").pluck().all()).toEqual([40]);
});

const AI_ROUTES: [string, object][] = [
  ["/api/reader/explain-sentence", { selectedText: "猫だ" }],
  ["/api/words/example-sentences", { word: "猫" }],
  ["/api/kanji/mnemonic", { kanji: "猫", keyword: "cat", primitives: [] }],
  ["/api/words/context-sentences", { words: [{ word: "猫" }] }],
  [
    "/api/words/fill-blank",
    { words: [{ word: "猫", candidates: ["犬", "鳥", "魚"].map((word) => ({ word })) }] },
  ],
];
const spentToday = () =>
  ["ai_user_usage", "ai_global_usage"].map((table) =>
    h.db.prepare(`SELECT sum(count) FROM ${table}`).pluck().get(),
  );
const refuse = (error: object, status = 429) =>
  upstream.mockImplementationOnce(async () => Response.json({ error }, { status }));

describe.each(AI_ROUTES)("%s, turned away by OpenAI", (path, body) => {
  it.each([
    { type: "insufficient_quota", code: "insufficient_quota" },
    { type: "insufficient_quota", code: null },
    { code: "credit_balance_exhausted" },
    { code: "organization_spend_limit_exceeded" },
    { code: "project_spend_limit_exceeded" },
    { code: "api_key_spend_limit_exceeded" },
    { code: "organization_usage_limit_exceeded" },
    { code: "billing_not_active" },
  ])("for good, as $type $code, does not ask to try again", async (error) => {
    refuse({ ...error, message: "You exceeded your current quota, check your billing details." });
    const answer = await post(path, "ann", body);
    expect(answer.status).toBe(503);
    expect(await answer.json()).toEqual({
      error: "The AI is used up for now. Everything else works as usual.",
      code: "ai_unavailable",
    });
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining("out of credit or at a spending limit"),
      429,
      expect.stringContaining("check your billing details"),
    );
    expect(spentToday()).toEqual([0, 0]);
    expect(answer.headers.get("x-ratelimit-remaining")).toBe("100");
    expect(upstream).toHaveBeenCalledTimes(1);
  });

  it.each([
    [401, { type: "invalid_request_error", code: "invalid_api_key" }],
    [401, {}],
    [403, {}],
    [404, { type: "invalid_request_error", code: "model_not_found" }],
  ])("for the server's own fault, with %i %o, does not either", async (status, error) => {
    refuse(error, status);
    const answer = await post(path, "ann", body);
    expect([answer.status, await answer.json()]).toEqual([
      503,
      {
        error: "The AI is not available at the moment. Everything else works as usual.",
        code: "ai_unavailable",
      },
    ]);
    expect(spentToday()).toEqual([0, 0]);
  });

  it("says the same without a key, and asks nobody", async () => {
    vi.stubEnv("OPENAI_API_KEY", "");
    const answer = await post(path, "ann", body);
    expect(await answer.json()).toMatchObject({ code: "ai_unavailable" });
    expect(upstream).not.toHaveBeenCalled();
    expect(spentToday()).toEqual([0, 0]);
  });

  it.each([
    [429, { type: "requests", code: "rate_limit_exceeded" }],
    [429, { type: "rate_limit_error", code: "slow_down" }],
    [503, { type: "service_unavailable_error", code: "server_is_overloaded" }],
  ])("for a moment, with %i %o, asks to try again", async (status, error) => {
    refuse(error, status);
    const answer = await post(path, "ann", body);
    expect(answer.status).toBe(502);
    expect(await answer.json()).toEqual({ error: expect.stringMatching(/Try again in a moment/) });
    expect(spentToday()).toEqual([0, 0]);
  });
});

it("asks to try again if a refusal is not in OpenAI's own form", async () => {
  for (const body of ["<html>429</html>", "null", ""]) {
    upstream.mockImplementationOnce(async () => new Response(body, { status: 429 }));
    const answer = await ASK.ai("ann");
    expect(await answer.json()).toEqual({ error: expect.stringMatching(/Try again/) });
  }
  expect(spentToday()).toEqual([0, 0]);
});

it("gives back only what the refused request cost, on the day it was charged to", async () => {
  await ASK.ai("ann");
  await ASK.ai("bob");
  upstream.mockImplementationOnce(async () => {
    wait(86_400);
    await ASK.ai("ann");
    return Response.json({ error: { code: "credit_balance_exhausted" } }, { status: 429 });
  });
  await ASK.ai("ann");
  const usage = "SELECT user_id, day, count FROM ai_user_usage ORDER BY day, user_id";
  expect(h.db.prepare(usage).raw().all()).toEqual([
    ["ann", "2026-01-01", 1],
    ["bob", "2026-01-01", 1],
    ["ann", "2026-01-02", 1],
  ]);
  const all = "SELECT count FROM ai_global_usage ORDER BY day";
  expect(h.db.prepare(all).pluck().all()).toEqual([2, 1]);
});

it("still counts refused requests within the minute", async () => {
  upstream.mockImplementation(async () =>
    Response.json({ error: { code: "credit_balance_exhausted" } }, { status: 429 }),
  );
  const answers = await Promise.all(Array.from({ length: 45 }, () => ASK.ai("ann")));
  expect(answers.filter((answer) => answer.status === 503)).toHaveLength(40);
  expect(answers.filter((answer) => answer.status === 429)).toHaveLength(5);
});

it("keeps the charge for an answer that is not usable, not in time or an error of another kind", async () => {
  upstream.mockImplementationOnce(async () => Response.json({ output_text: "{}" }));
  expect((await ASK.ai("ann")).status).toBe(502);
  upstream.mockRejectedValueOnce(new DOMException("too long", "TimeoutError"));
  expect((await ASK.ai("ann")).status).toBe(504);
  for (const [status, code] of [
    [400, "invalid_prompt"],
    [500, "server_error"],
    [403, "misalignment_policy_violation"],
  ] as const) {
    refuse({ type: "invalid_request_error", code }, status);
    const answer = await ASK.ai("ann");
    expect([answer.status, await answer.json()]).toEqual([
      502,
      { error: "The AI could not answer. Try again in a moment." },
    ]);
  }
  expect(spentToday()).toEqual([5, 5]);
});

it("says the same if the charge cannot be given back", async () => {
  upstream.mockImplementationOnce(async () => {
    h.trouble = "refuses";
    return Response.json({ error: { code: "credit_balance_exhausted" } }, { status: 429 });
  });
  const answer = await ASK.ai("ann");
  expect([answer.status, answer.headers.get("x-ratelimit-remaining")]).toEqual([503, "99"]);
  expect(await answer.json()).toMatchObject({ code: "ai_unavailable" });
});

it("gives a user a twentieth of the day's AI, and everybody together no more than the whole", async () => {
  const spend = async (user: string) => {
    let answered = 0;
    for (let minute = 0; minute < 3; minute++, wait(60))
      answered += await many(40, () => ASK.ai(user));
    return answered;
  };
  for (let i = 0; i < 20; i++) expect(await spend(`user ${i}`)).toBe(100);
  const own = await ASK.ai("user 0");
  const shared = await ASK.ai("another");
  const left = String((Date.UTC(2026, 0, 2) - Date.now()) / 1000);
  for (const answer of [own, shared])
    expect([answer.status, answer.headers.get("retry-after")]).toEqual([429, left]);
  expect(await own.json()).toMatchObject({ code: "quota_exceeded" });
  expect(await shared.json()).toMatchObject({ code: "global_quota_exceeded" });
});

describe("an account in its first three days", () => {
  const DAY = 86_400;
  const spend = async (user: string) => {
    const answered = (await many(40, () => ASK.ai(user))) as number;
    wait(60);
    return answered + (await many(40, () => ASK.ai(user)));
  };
  const left = async (user: string) =>
    Number((await ASK.ai(user)).headers.get("x-ratelimit-remaining"));

  it("has 30 units a day, by the days of UTC, and then as many as the others", async () => {
    // Made half a day before, at the beginning of the day.
    clerk.madeAt.new1 = Date.UTC(2026, 0, 1);
    for (let day = 1; day <= 3; day++) {
      expect(await spend("new1")).toBe(30);
      wait(DAY);
    }
    expect(await left("new1")).toBe(99);
  });

  it("has its three days from the day of the sign-up, however late that was", async () => {
    clerk.madeAt.new2 = Date.UTC(2025, 11, 29, 23, 59);
    expect(await left("new2")).toBe(99);
    clerk.madeAt.new3 = Date.UTC(2025, 11, 30, 0, 1);
    expect(await left("new3")).toBe(29);
  });

  it("is told that its limit is that of a new account", async () => {
    clerk.madeAt.new4 = Date.now();
    await spend("new4");
    wait(60);
    const answer = await ASK.ai("new4");
    const body = await answer.json();
    expect(body).toMatchObject({
      code: "quota_exceeded",
      quota: { limit: 30, isNewAccount: true },
    });
    expect(getApiErrorMessage(body, "")).toMatch(
      /^You have used up today's AI for a new account\. It is back on .+\. From your fourth day there is more\. Everything else works as usual\.$/,
    );
  });

  it("never has more than the others, and is not told of more to come then", async () => {
    vi.stubEnv("AI_DAILY_QUOTA", "10");
    clerk.madeAt.new5 = Date.now();
    expect(await left("new5")).toBe(9);
    await many(9, () => ASK.ai("new5"));
    expect(await (await ASK.ai("new5")).json()).toMatchObject({ quota: { isNewAccount: false } });
  });

  it("is asked about once, also by requests that come together", async () => {
    clerk.lookUps = 0;
    clerk.madeAt.new6 = Date.now();
    await many(5, () => ASK.ai("new6"));
    expect(await left("new6")).toBe(24);
    expect(clerk.lookUps).toBe(1);
  });

  it("has the small limit while Clerk does not say how old it is, which is asked again a minute later", async () => {
    clerk.lookUps = 0;
    clerk.madeAt.new7 = Number.NaN;
    expect(await left("new7")).toBe(29);
    clerk.madeAt.new7 = Date.UTC(2025, 0, 1);
    expect(await left("new7")).toBe(28);
    expect(clerk.lookUps).toBe(1);
    wait(60);
    expect(await left("new7")).toBe(97);
    expect(clerk.lookUps).toBe(2);
  });

  it("is not called new if nobody knows, as it may be an old one", async () => {
    clerk.madeAt.new8 = Number.NaN;
    expect(await spend("new8")).toBe(30);
    wait(60);
    const body = await (await ASK.ai("new8")).json();
    expect(body).toMatchObject({ code: "quota_exceeded", quota: { isNewAccount: false } });
    expect(getApiErrorMessage(body, "")).toMatch(/^You have used up your AI for today\./);
  });
});

describe("a request that the limit of all refuses", () => {
  const countOf = (user: string) =>
    h.db.prepare("SELECT count FROM ai_user_usage WHERE user_id = ?").pluck().get(user) ?? 0;

  it("costs the user nothing, however often they try", async () => {
    vi.stubEnv("AI_GLOBAL_DAILY_QUOTA", "2");
    vi.stubEnv("AI_DAILY_QUOTA", "3");
    expect(await many(2, () => ASK.ai("ann"))).toBe(2);
    for (let i = 0; i < 6; i++) {
      const answer = await ASK.ai("bob");
      expect(await answer.json()).toMatchObject({ code: "global_quota_exceeded" });
      expect(answer.headers.get("x-ratelimit-remaining")).toBe("3");
    }
    expect([countOf("ann"), countOf("bob")]).toEqual([2, 0]);
    expect(upstream).toHaveBeenCalledTimes(2);
  });

  it("is told from the others that came at once with it", async () => {
    vi.stubEnv("AI_GLOBAL_DAILY_QUOTA", "5");
    const answered = await Promise.all(["ann", "bob"].map((user) => many(4, () => ASK.ai(user))));
    expect(answered[0] + answered[1]).toBe(5);
    expect(["ann", "bob"].map(countOf)).toEqual(answered);
    expect(spentToday()).toEqual([5, 5]);
  });

  it("is given back once, beside one that OpenAI turns away", async () => {
    vi.stubEnv("AI_GLOBAL_DAILY_QUOTA", "2");
    refuse({ code: "credit_balance_exhausted" });
    const answers = await Promise.all(Array.from({ length: 4 }, () => ASK.ai("ann")));
    expect(answers.map((answer) => answer.status).sort()).toEqual([200, 429, 429, 503]);
    expect(spentToday()).toEqual([1, 1]);
  });
});

it("counts an IPv6 connection as one, and stores no address", async () => {
  const name = "SELECT DISTINCT who FROM request_counts";
  for (const address of [
    "2001:DB8:0:7::1",
    "2001:db8:0000:0007:ffff::",
    "2001:db8:0:7:1:2:3:4",
    "2001:db8::7:0:0:0:1",
  ])
    await ASK.proxy(address);
  expect(h.db.prepare(name).all()).toHaveLength(1);
  for (const address of ["2001:db8:0:8::1", "::1", "1.1.1.1"]) await ASK.proxy(address);
  await ASK.proxy("::ffff:1.1.1.1");
  const names = h.db.prepare(name).pluck().all();
  expect(names).toHaveLength(4);
  expect(names.join()).not.toMatch(/2001|1\.1/);
  // Another name the next day, and what is over goes with the next start of the server.
  wait(86_400);
  resetQuotaState();
  await ASK.proxy("1.1.1.1");
  const later = h.db.prepare(name).pluck().all();
  expect(later).toHaveLength(1);
  expect(names).not.toContain(later[0]);
});

describe.each(["refuses", "hangs", "is not set up"] as const)("if the database %s", (trouble) => {
  beforeEach(() => {
    if (trouble === "is not set up") vi.stubEnv("TURSO_QUOTA_DB_URL", "");
    else h.trouble = trouble;
  });
  const settle = async (answer: Response | Promise<Response>, ms: number) => {
    let settled: Response | undefined;
    void Promise.resolve(answer).then((response) => (settled = response));
    await vi.advanceTimersByTimeAsync(ms);
    return settled;
  };

  it("still answers a sync and a book, after a second or little more", async () => {
    expect((await settle(ASK.token("ann"), 1_300))?.status).toBe(200);
    expect((await settle(ASK.proxy("1.1.1.1"), 1_000))?.status).toBe(200);
  });

  it("asks the AI nothing, and says neither to try again nor that the user has used it up", async () => {
    const answer = await settle(ASK.ai("ann"), 5_000);
    expect(answer?.status).toBe(503);
    const body = await answer!.json();
    expect(body).toEqual({ error: AI_UNAVAILABLE, code: "ai_unavailable" });
    expect(getApiErrorMessage(body, "")).toBe(
      "The AI is not available at the moment. Everything else works as usual.",
    );
    expect(upstream).not.toHaveBeenCalled();
  });
});

it.each([
  ["token", 60],
  ["proxy", 300],
] as const)("counts a %s by itself if the database refuses", async (name, limit) => {
  h.trouble = "refuses";
  expect(await many(limit + 5, () => ASK[name]("1.1.1.1"))).toBe(limit);
  expect((await ASK[name]("2.2.2.2")).status).toBe(200);
  wait(600);
  expect((await ASK[name]("1.1.1.1")).status).toBe(200);
});

it.each(["ai_user_usage", "ai_global_usage"])(
  "says that the AI is not available if %s alone cannot be counted",
  async (table) => {
    await ASK.ai("ann");
    h.db.exec(`DROP TABLE ${table}`);
    const answer = await ASK.ai("ann");
    expect([answer.status, await answer.json()]).toEqual([
      503,
      { error: AI_UNAVAILABLE, code: "ai_unavailable" },
    ]);
  },
);

it("lets a developer use the AI without the database", async () => {
  vi.stubEnv("TURSO_QUOTA_DB_URL", "");
  allowUncountedAi();
  expect((await ASK.ai("ann")).status).toBe(200);
});
