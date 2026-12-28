import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { stubXhr } from "@/test/xhr-over-fetch";

vi.hoisted(() => ((globalThis as any).__DEV__ = false));

const PAGE = "https://www.aozora.gr.jp/cards/000001/files/1_2.html";
const CHAPTER =
  '<html><body><div class="js-novel-text p-novel__text"><p>山の話。</p></div></body></html>';
const SECOND = 1000;
const MINUTE = 60 * SECOND;

/** A site that sends what the test gives it, when the test does. */
function openSite() {
  let body!: ReadableStreamDefaultController<Uint8Array>;
  const stream = new ReadableStream<Uint8Array>({
    start: (controller) => void (body = controller),
  });
  let answer!: (response: Response) => void;
  vi.stubGlobal(
    "fetch",
    vi.fn(() => new Promise<Response>((resolve) => (answer = resolve))),
  );
  return {
    answer: () => answer(new Response(stream)),
    send: (text: string) => body.enqueue(new TextEncoder().encode(text)),
    end: () => body.close(),
    breakOff: () => body.error(new TypeError("terminated")),
  };
}

/** What became of a download: its value, its error, or nothing yet. */
function follow(download: Promise<unknown>) {
  const outcome = { state: "waiting" as unknown };
  download.then(
    (value) => (outcome.state = value),
    (err: Error) => (outcome.state = err.message),
  );
  return outcome;
}

let aozora: typeof import("./aozora-api");
let syosetu: typeof import("./syosetu-api");
beforeEach(async () => {
  vi.resetModules();
  aozora = await import("./aozora-api");
  syosetu = await import("./syosetu-api");
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  stubXhr();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe.each<[string, () => Promise<unknown>]>([
  ["the Aozora catalog", () => aozora.searchBooks("山")],
  ["an Aozora book", () => aozora.fetchBookContent(PAGE)],
  ["a Syosetu search", () => syosetu.searchNovels("山")],
  ["a Syosetu list of chapters", () => syosetu.fetchTableOfContents("n1")],
  ["a Syosetu chapter", () => syosetu.fetchChapterText("n1", 1)],
])("%s", (_name, start) => {
  it("is given up when the site never answers", async () => {
    openSite();
    const outcome = follow(start());
    await vi.advanceTimersByTimeAsync(29 * SECOND);
    expect(outcome.state).toBe("waiting");
    await vi.advanceTimersByTimeAsync(10 * MINUTE);
    expect(outcome.state).toBe("The site stopped answering. Please try again.");
  });

  it("is given up when the site stops halfway", async () => {
    const site = openSite();
    const outcome = follow(start());
    site.answer();
    site.send("<html><body>");
    await vi.advanceTimersByTimeAsync(29 * SECOND);
    expect(outcome.state).toBe("waiting");
    await vi.advanceTimersByTimeAsync(10 * MINUTE);
    expect(outcome.state).toBe("The site stopped answering. Please try again.");
  });

  it("is told of when the connection is lost", async () => {
    const site = openSite();
    const outcome = follow(start());
    site.answer();
    site.send("<html><body>");
    site.breakOff();
    await vi.advanceTimersByTimeAsync(0);
    expect(outcome.state).toBe("The connection to the site was lost. Please try again.");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("can be asked for again", async () => {
    openSite();
    const first = follow(start());
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(first.state).not.toBe("waiting");
    openSite();
    const again = follow(start());
    expect(fetch).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(SECOND);
    expect(again.state).toBe("waiting");
  });
});

it("a download is not given up for the time the app was asleep", async () => {
  const site = openSite();
  const outcome = follow(syosetu.fetchChapterText("n1", 1));
  // The clock went on while the timers stood still.
  const now = Date.now();
  vi.spyOn(Date, "now").mockReturnValue(now + 10 * MINUTE);
  await vi.advanceTimersByTimeAsync(30 * SECOND);
  expect(outcome.state).toBe("waiting");
  site.answer();
  site.send(CHAPTER);
  site.end();
  await vi.advanceTimersByTimeAsync(0);
  expect(outcome.state).toBe("山の話。");

  openSite();
  const silent = follow(syosetu.fetchChapterText("n1", 1));
  vi.mocked(Date.now).mockReturnValue(now + 20 * MINUTE);
  await vi.advanceTimersByTimeAsync(MINUTE);
  expect(silent.state).toBe("The site stopped answering. Please try again.");
});

it("a slow download is not given up while it comes in, however long that takes", async () => {
  const site = openSite();
  const outcome = follow(syosetu.fetchChapterText("n1", 1));
  await vi.advanceTimersByTimeAsync(25 * SECOND);
  site.answer();
  for (const char of CHAPTER) {
    await vi.advanceTimersByTimeAsync(25 * SECOND);
    expect(outcome.state).toBe("waiting");
    site.send(char);
  }
  await vi.advanceTimersByTimeAsync(25 * SECOND);
  site.end();
  await vi.advanceTimersByTimeAsync(0);
  expect(outcome.state).toBe("山の話。");
  expect(vi.getTimerCount()).toBe(0);
});
