/** How much and how long the proxy passes on, and what may be kept of it. The sites are made up. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.hoisted(() => ((globalThis as any).__DEV__ = false));
vi.mock("react-native", () => ({ Platform: { OS: "web" } }));

import { app } from "@/server/app";
import { allowNovels } from "./proxy";

const MB = 1024 * 1024;
const BOOK = "/proxy/aozora/cards/1/files/1_2.html";
const upstream = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
const CHUNKED = { headers: { "transfer-encoding": "chunked" } };
const cacheOf = (answer: Response) => answer.headers.get("cache-control");

beforeEach(() => {
  allowNovels();
  vi.useFakeTimers();
  // The one timer that the fake clock leaves alone.
  vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
    const limit = new AbortController();
    setTimeout(() => limit.abort(new DOMException("Too long", "TimeoutError")), ms);
    return limit.signal;
  });
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubGlobal("fetch", upstream);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  upstream.mockReset();
});

/** A site that sends `parts` of 1 MB, one every `every` ms, until it is told to stop. */
function site(parts: number, every = 0) {
  const sent = { parts: 0, stopped: false };
  upstream.mockImplementation(async (_url, { signal }) => {
    const body = new ReadableStream<Uint8Array>({
      start: (controller) =>
        signal!.addEventListener("abort", () => {
          sent.stopped = true;
          controller.error(signal!.reason);
        }),
      async pull(controller) {
        if (every) await new Promise((resolve) => setTimeout(resolve, every));
        if (sent.stopped) return;
        if (sent.parts === parts) return controller.close();
        sent.parts++;
        controller.enqueue(new Uint8Array(MB));
      },
      cancel: () => void (sent.stopped = true),
    });
    return new Response(body, CHUNKED);
  });
  return sent;
}

/** What came of a request once `ms` have passed. */
async function after(ms: number, address = BOOK) {
  const answer = Promise.resolve(app.request(address));
  const size = answer.then((response) =>
    response.arrayBuffer().then(
      (body) => body.byteLength,
      () => "broken off",
    ),
  );
  size.catch(() => {});
  await vi.advanceTimersByTimeAsync(ms);
  const waiting = Symbol("still waiting");
  const now = <T>(work: Promise<T>) => Promise.race([work, Promise.resolve(waiting)]);
  return { answer: (await now(answer)) as Response, size: await now(size) };
}

it("passes on 20 MB, and breaks off what is larger", async () => {
  site(20);
  expect((await after(1000)).size).toBe(20 * MB);
  const sent = site(1000);
  const { answer, size } = await after(1000);
  expect(size).toBe("broken off");
  expect(cacheOf(answer)).toBeNull();
  expect(sent.stopped).toBe(true);
  expect(sent.parts).toBeLessThan(25);
});

it("does not start on an answer that says it is larger", async () => {
  const cancel = vi.fn();
  upstream.mockResolvedValue(
    new Response(new ReadableStream({ cancel }), {
      headers: { "content-length": String(20 * MB + 1) },
    }),
  );
  expect((await after(100)).answer.status).toBe(502);
  expect(cancel).toHaveBeenCalled();
});

it("ends before the function does, whatever the site does", async () => {
  upstream.mockImplementation(
    (_url, { signal }) =>
      new Promise((_, reject) => signal!.addEventListener("abort", () => reject(signal!.reason))),
  );
  expect((await after(56_000)).answer.status).toBe(504);
  const sent = site(1000, 5000);
  expect((await after(56_000)).size).toBe("broken off");
  expect(sent.stopped).toBe(true);
});

it.each([
  [BOOK, 86_400],
  ["/proxy/syosetu-api/novelapi/api/?word=a", 300],
])("lets a whole answer of %s be kept for %i seconds", async (address, seconds) => {
  site(2);
  const { answer, size } = await after(100, address);
  expect(size).toBe(2 * MB);
  expect(cacheOf(answer)).toBe(`public, max-age=0, s-maxage=${seconds}`);
});

it("lets nothing else be kept", async () => {
  for (const status of [404, 403, 500, 204]) {
    upstream.mockResolvedValue(new Response(status === 204 ? null : "x", { status, ...CHUNKED }));
    expect([status, cacheOf((await after(100)).answer)]).toEqual([status, null]);
  }
  site(2);
  const novel = await after(100, "/proxy/syosetu/n1/1/");
  expect([cacheOf(novel.answer), novel.size]).toEqual([null, 2 * MB]);
  // An empty one, and one whose end nobody can tell from a lost connection.
  for (const answer of [new Response("", CHUNKED), new Response("part of it")]) {
    upstream.mockResolvedValue(answer);
    expect(cacheOf((await after(100)).answer)).toBeNull();
  }
  // One that breaks off, at once or later, and one that is still coming in.
  upstream.mockImplementation(
    async () =>
      new Response(new ReadableStream({ start: (c) => c.error(new Error("lost")) }), CHUNKED),
  );
  const broken = await after(100);
  expect([cacheOf(broken.answer), broken.size]).toEqual([null, "broken off"]);
  site(5, 2000);
  const slow = await after(20_000);
  expect([cacheOf(slow.answer), slow.size]).toEqual([null, 5 * MB]);
});

it("passes on what there is after 3 seconds, and at once if it may not be kept", async () => {
  for (const [address, ms] of [
    [BOOK, 3100],
    ["/proxy/syosetu/n1/1/", 100],
  ] as const) {
    site(5, 2000);
    const { answer, size } = await after(ms, address);
    expect([address, answer.status, typeof size]).toEqual([address, 200, "symbol"]);
  }
});
