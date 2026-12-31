/** What the app is told when the AI does not answer. Nothing real is called. */
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const h = vi.hoisted(() => ({ verifyToken: vi.fn(), getUser: vi.fn(), crowdStoryFor: vi.fn() }));
vi.hoisted(() => ((globalThis as any).__DEV__ = false));
vi.mock("@clerk/backend", () => ({
  verifyToken: h.verifyToken,
  createClerkClient: () => ({ users: { getUser: h.getUser } }),
}));
vi.mock("react-native", () => ({ Platform: { OS: "web" } }));
vi.mock("./lib/kanji-lore", () => ({
  glyphOriginFor: async () => null,
  crowdStoryFor: h.crowdStoryFor,
}));

import { allowUncountedAi } from "../api/_shared/rate-limit";
import { app } from "./app";

const ROUTES: [string, unknown, unknown][] = [
  [
    "/api/reader/explain-sentence",
    { selectedText: "猫だ" },
    { summary: "", translation: " ", grammar: [], vocabulary: [], notes: [] },
  ],
  ["/api/words/example-sentences", { word: "猫" }, { examples: [] }],
  ["/api/kanji/mnemonic", { kanji: "猫", keyword: "cat", primitives: [] }, { story: " " }],
];

const request = (path: string, body: unknown): [string, RequestInit] => [
  path,
  {
    method: "POST",
    headers: { Authorization: "Bearer token", "Content-Type": "application/json" },
    body: JSON.stringify(body),
  },
];

const ask = async (path: string, body: unknown) => {
  const response = await app.request(...request(path, body));
  const { error } = (await response.json()) as { error?: string };
  return { status: response.status, error };
};

beforeEach(() => {
  vi.stubEnv("TURSO_QUOTA_DB_URL", "");
  allowUncountedAi();
  h.verifyToken.mockReset().mockResolvedValue({ sub: "user" });
  h.getUser.mockReset().mockResolvedValue({ publicMetadata: {} });
  h.crowdStoryFor.mockReset().mockResolvedValue("a crowd story");
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubEnv("CLERK_SECRET_KEY", "key");
  vi.stubEnv("OPENAI_API_KEY", "key");
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

test.each(ROUTES)("%s says that the AI is slow", async (path, body) => {
  const slow = new DOMException("The operation was aborted due to timeout", "TimeoutError");
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(slow));
  expect(await ask(path, body)).toEqual({
    status: 504,
    error: expect.stringMatching(/took too long.*Try again/),
  });
  // The same when it began to answer.
  vi.stubGlobal("fetch", async () => ({ ok: true, json: () => Promise.reject(slow) }));
  expect(await ask(path, body)).toMatchObject({ status: 504 });
});

test.each(ROUTES)("%s says that the AI cannot be reached", async (path, body) => {
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("fetch failed")));
  expect(await ask(path, body)).toEqual({ status: 502, error: expect.stringMatching(/Try again/) });
});

test.each(ROUTES)("%s does not pass on an empty answer", async (path, body, empty) => {
  vi.stubGlobal(
    "fetch",
    async () => new Response(JSON.stringify({ output_text: JSON.stringify(empty) })),
  );
  expect(await ask(path, body)).toEqual({
    status: 502,
    error: expect.stringMatching(/no usable answer.*Try again/),
  });
});

test("OpenAI is not told who asks", async () => {
  h.verifyToken.mockResolvedValue({ sub: "user_2abc" });
  const openAi = vi.fn(async (_url: string, _init: RequestInit) => Response.json({}));
  vi.stubGlobal("fetch", openAi);
  for (const [path, body] of [
    ...ROUTES,
    ["/api/words/context-sentences", { words: [{ word: "猫" }] }],
    [
      "/api/words/fill-blank",
      { words: [{ word: "猫", candidates: ["犬", "鳥", "魚"].map((word) => ({ word })) }] },
    ],
  ] as const)
    await ask(path, body);
  expect(openAi).toHaveBeenCalledTimes(5);
  for (const [url, { body }] of openAi.mock.calls) {
    expect(url).toContain("api.openai.com");
    expect(body).toContain("猫");
    expect(body).not.toContain("user_2abc");
  }
});

test("a blank sentence does not cost the user the others", async () => {
  const example = (japanese: string) => ({ japanese, reading: "", english: "", note: "" });
  const result = { examples: [example("猫だ"), example(" ")] };
  vi.stubGlobal("fetch", async () => Response.json({ output_text: JSON.stringify(result) }));
  const response = await app.request(...request("/api/words/example-sentences", { word: "猫" }));
  expect(await response.json()).toEqual({ result: { examples: [example("猫だ")] } });
});

test("a story of the crowd is only for an account with the course", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  let sent = "";
  vi.stubGlobal("fetch", async (_: string, { body }: { body: string }) => {
    sent = body;
    return Response.json({ output_text: JSON.stringify({ story: "A cat." }) });
  });
  const write = async () => {
    const body = { kanji: "猫", keyword: "cat", primitives: [] };
    const response = await app.request(...request("/api/kanji/mnemonic", body));
    expect(await response.json()).toMatchObject({ story: "A cat." });
    return sent.includes("a crowd story");
  };
  expect(await write()).toBe(false);
  h.getUser.mockRejectedValue(new Error("no answer"));
  expect(await write()).toBe(false);
  h.getUser.mockResolvedValue({ publicMetadata: { flags: { rtk: true } } });
  expect(await write()).toBe(true);
  expect(h.getUser).toHaveBeenLastCalledWith("user");
});
