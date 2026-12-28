/** What the app is told when the AI or the sign-in service does not answer. Nothing real is called. */
import { TokenVerificationError, TokenVerificationErrorReason } from "@clerk/backend/errors";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const h = vi.hoisted(() => ({ verifyToken: vi.fn() }));
vi.hoisted(() => ((globalThis as any).__DEV__ = false));
vi.mock("@clerk/backend", () => ({ verifyToken: h.verifyToken }));
vi.mock("react-native", () => ({ Platform: { OS: "web" } }));
vi.mock("./middleware/rateLimit", () => ({
  rateLimit: () => (_: unknown, next: () => unknown) => next(),
}));
vi.mock("./lib/kanji-lore", () => ({
  glyphOriginFor: async () => null,
  crowdStoryFor: async () => null,
}));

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

const ask = async (path: string, body: unknown) => {
  const response = await app.request(path, {
    method: "POST",
    headers: { Authorization: "Bearer token", "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const { error } = (await response.json()) as { error?: string };
  return { status: response.status, error };
};

beforeEach(() => {
  h.verifyToken.mockReset().mockResolvedValue({ sub: "user" });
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

const [path, body] = ROUTES[0];
const refuse = (reason: string) =>
  h.verifyToken.mockRejectedValue(new TokenVerificationError({ message: "no", reason } as any));

test("a sign-in service out of reach is not the user's sign-in", async () => {
  const expected = {
    status: 503,
    error: expect.stringMatching(/could not check your sign-in.*Try again/i),
  };
  h.verifyToken.mockRejectedValue(new TypeError("fetch failed"));
  expect(await ask(path, body)).toEqual(expected);
  refuse(TokenVerificationErrorReason.RemoteJWKFailedToLoad);
  expect(await ask(path, body)).toEqual(expected);
});

test("a refused sign-in says to sign in again", async () => {
  const expected = { status: 401, error: expect.stringMatching(/[Ss]ign in again/) };
  refuse(TokenVerificationErrorReason.TokenExpired);
  expect(await ask(path, body)).toEqual(expected);
  // How Clerk refuses a token that is no token at all.
  h.verifyToken.mockRejectedValue(new SyntaxError("Unexpected token"));
  expect(await ask(path, body)).toEqual(expected);
});
