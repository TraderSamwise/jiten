/** What every AI request does when no usable answer comes: it ends, and says what to do. */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { setAiConsent } from "./ai-consent";
import { AiUnavailableError, isSettledAiFailure } from "./ai-errors";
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

let isAllowed: boolean;
/** What the user says when asked. */
let ask: ReturnType<typeof vi.fn<() => Promise<boolean>>>;
let signOut: () => void;

beforeEach(() => {
  vi.useFakeTimers();
  isAllowed = true;
  ask = vi.fn(async () => false);
  signOut = setAiConsent({ isAllowed: () => isAllowed, ask });
});
afterEach(() => {
  signOut();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe.each(REQUESTS)("%s", (_name, request) => {
  const tooLong = /took too long.*Try again/;

  describe("without the user's yes", () => {
    const fetchMock = vi.fn(silent);
    beforeEach(() => {
      isAllowed = false;
      fetchMock.mockClear();
      vi.stubGlobal("fetch", fetchMock);
    });
    afterEach(() => expect(fetchMock).not.toHaveBeenCalled());

    test("sends nothing while the question is open, however long that is", async () => {
      ask.mockImplementation(never);
      expect(await messageOf(request(signedIn))).toBe("still waiting");
    });

    test("sends nothing after a no, and asks again the next time", async () => {
      expect(await messageOf(request(signedIn))).toMatch(/nothing was sent/);
      expect(await messageOf(request(signedIn))).toMatch(/nothing was sent/);
      expect(ask).toHaveBeenCalledTimes(2);
    });

    test("sends nothing if it is taken back before the request is on its way", async () => {
      isAllowed = true;
      const token = async () => {
        isAllowed = false;
        return "token";
      };
      expect(await messageOf(request(token))).toMatch(/nothing was sent/);
    });

    test("does not ask someone who is signed out", async () => {
      signOut();
      expect(await messageOf(request(signedIn))).toMatch(/^Sign in/);
      expect(ask).not.toHaveBeenCalled();
    });
  });

  test("is sent once the user says yes", async () => {
    isAllowed = false;
    ask.mockImplementation(async () => (isAllowed = true));
    const fetchMock = vi.fn(silent);
    vi.stubGlobal("fetch", fetchMock);
    await messageOf(request(signedIn));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  const noConnection = /check your internet connection and try again/i;

  test("ends when the server is silent", async () => {
    vi.stubGlobal("fetch", vi.fn(silent));
    expect(await messageOf(request(signedIn))).toMatch(tooLong);
  });

  test("ends when the answer stops half way", async () => {
    vi.stubGlobal("fetch", async () => ({ ok: true, json: never }));
    expect(await messageOf(request(signedIn))).toMatch(tooLong);
  });

  test("ends soon when the sign-in is not confirmed, and is not tried again", async () => {
    const outcome = request(never).catch((err: unknown) => err);
    await vi.advanceTimersByTimeAsync(15_000);
    const err = await Promise.race([outcome, Promise.resolve("still waiting")]);
    expect(err).toMatchObject({ message: expect.stringMatching(/^Could not reach Jiten/) });
    expect(isSettledAiFailure(err)).toBe(true);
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

  test("an AI that is not available: the server's words, and asked once", async () => {
    const body = { error: "The AI is not available at the moment.", code: "ai_unavailable" };
    const fetchMock = vi.fn(async () => Response.json(body, { status: 503 }));
    vi.stubGlobal("fetch", fetchMock);
    const outcome = request(signedIn).catch((err: unknown) => err);
    expect(await outcome).toBeInstanceOf(AiUnavailableError);
    expect(await outcome).toMatchObject({ message: body.error });
    expect(fetchMock).toHaveBeenCalledTimes(1);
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
