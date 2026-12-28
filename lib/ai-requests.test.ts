/** What every AI request does when no usable answer comes: it ends, and says what to do. */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { requestContextSentences } from "./context-sentences";
import { requestFillBlankQuestions } from "./fill-blank";
import { requestKanjiMnemonic } from "./kanji-mnemonic-ai";
import { requestReaderSentenceExplanation } from "./reader-explain";
import { requestWordExampleSentences } from "./word-examples";

type GetToken = () => Promise<string | null>;
const apiBaseUrl = "https://api.example.com";
const others = ["書く", "聞く", "話す"].map((word) => ({ word }));

const REQUESTS: [string, (getToken: GetToken) => Promise<unknown>][] = [
  [
    "explanation",
    (getToken) =>
      requestReaderSentenceExplanation({ apiBaseUrl, getToken, input: { selectedText: "猫だ" } }),
  ],
  [
    "example sentences",
    (getToken) => requestWordExampleSentences({ apiBaseUrl, getToken, input: { word: "猫" } }),
  ],
  [
    "kanji story",
    (getToken) =>
      requestKanjiMnemonic({
        apiBaseUrl,
        getToken,
        input: { kanji: "猫", keyword: "cat", primitives: [] },
      }),
  ],
  [
    "context sentences",
    (getToken) => requestContextSentences({ apiBaseUrl, getToken, words: [{ word: "猫" }] }),
  ],
  [
    "fill in the blank",
    (getToken) =>
      requestFillBlankQuestions({
        apiBaseUrl,
        getToken,
        words: [{ word: "読む", candidates: others }],
      }),
  ],
];

const signedIn = async () => "token";
const never = () => new Promise<never>(() => {});

/** A server that takes the request and is silent, until the request is given up. */
const silent = (_url: string, init: RequestInit) =>
  new Promise<never>((_, reject) => {
    init.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
  });

/** What the user reads after half an hour at the latest. */
async function messageOf(request: Promise<unknown>): Promise<string> {
  const outcome = request.then(
    () => "an answer",
    (err: Error) => err.message,
  );
  const waiting = new Promise<string>((resolve) => {
    setTimeout(() => resolve("still waiting"), 30 * 60_000);
  });
  await vi.advanceTimersByTimeAsync(30 * 60_000);
  return Promise.race([outcome, waiting]);
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe.each(REQUESTS)("%s", (_name, request) => {
  const tooLong = /took too long.*Try again/;
  const noConnection = /check your internet connection and try again/i;

  test("ends when the server is silent", async () => {
    vi.stubGlobal("fetch", vi.fn(silent));
    expect(await messageOf(request(signedIn))).toMatch(tooLong);
  });

  test("ends when the answer stops half way", async () => {
    vi.stubGlobal("fetch", async () => ({ ok: true, json: never }));
    expect(await messageOf(request(signedIn))).toMatch(tooLong);
  });

  test("ends when the sign-in is not confirmed", async () => {
    vi.stubGlobal("fetch", vi.fn(silent));
    expect(await messageOf(request(never))).toMatch(noConnection);
  });

  test.each(["Failed to fetch", "Network request failed"])("offline, as %s", async (reason) => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError(reason)));
    expect(await messageOf(request(signedIn))).toMatch(noConnection);
  });

  test("offline, where the sign-in cannot be renewed", async () => {
    const message = await messageOf(request(async () => null));
    expect(message).toMatch(noConnection);
    // The same answer as for someone who is signed out.
    expect(message).toMatch(/Sign in/);
    const failing = () => Promise.reject(new Error("ClerkJS: Network error at /tokens"));
    expect(await messageOf(request(failing))).toMatch(noConnection);
  });

  test("a page of the host instead of an answer", async () => {
    vi.stubGlobal("fetch", async () => new Response("<html>504</html>", { status: 504 }));
    expect(await messageOf(request(signedIn))).toMatch(/Try again/);
  });
});

test.each([
  [
    "explanation",
    { explanation: { summary: " ", translation: "", grammar: [], vocabulary: [], notes: [] } },
  ],
  ["example sentences", { result: { examples: [] } }],
  ["kanji story", { story: "  " }],
])("an empty %s is not an answer", async (name, body) => {
  vi.stubGlobal("fetch", async () => new Response(JSON.stringify(body)));
  const request = REQUESTS.find(([other]) => other === name)![1];
  expect(await messageOf(request(signedIn))).toMatch(/no usable answer.*Try again/);
});
