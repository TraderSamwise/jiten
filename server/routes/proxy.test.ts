import { getTransformedRoutes } from "@vercel/routing-utils";
import { strToU8, zipSync } from "fflate";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => ((globalThis as any).__DEV__ = false));
vi.mock("react-native", () => ({ Platform: { OS: "web" } }));

import { fetchBookContent, searchBooks } from "@/lib/aozora-api";
import {
  fetchChapterText,
  fetchTableOfContents,
  NOVELS_REFUSED,
  searchNovels,
} from "@/lib/syosetu-api";
import { app } from "@/server/app";
import { stubXhr } from "@/test/xhr-over-fetch";
import vercel from "@/vercel.json";

const INDEX = "<html>the app itself</html>";
const { routes } = getTransformedRoutes({ rewrites: vercel.rewrites });

/** What the website answers: the function, where a rule of vercel.json leads to it, or the app's page. */
async function website(address: string): Promise<Response> {
  const path = address.split("?")[0];
  const rule = routes?.find((route) => "src" in route && new RegExp(route.src!).test(path));
  if (!rule || !("dest" in rule) || rule.dest !== "/api/[...route]") return new Response(INDEX);
  // The function gets the address as it was asked for, and Vercel can add the file's name.
  const added = `...route=${encodeURIComponent("[...route]")}`;
  return app.request(`${address}${address.includes("?") ? "&" : "?"}${added}`);
}

const upstream = vi.fn<(url: string) => Promise<Response>>();
const headersOf = ({ headers }: Response) => [
  headers.get("content-security-policy"),
  headers.get("x-content-type-options"),
];
const AS_DATA = ["sandbox", "nosniff"];

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubGlobal("fetch", upstream);
  stubXhr();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  upstream.mockReset();
});

describe.each([
  ["the website", website],
  ["the local dev server", async (address: string) => app.request(address)],
])("the proxy on %s", (_name, ask) => {
  it.each([
    ["/proxy/syosetu/n1/", "https://ncode.syosetu.com/n1/"],
    ["/proxy/syosetu/n1", "https://ncode.syosetu.com/n1"],
    ["/proxy/syosetu/n1/12/", "https://ncode.syosetu.com/n1/12/"],
    ["/proxy/syosetu/n1/?p=2", "https://ncode.syosetu.com/n1/?p=2"],
    ["/proxy/syosetu/", "https://ncode.syosetu.com/"],
    ["/proxy/syosetu/n1/?a&&b=&", "https://ncode.syosetu.com/n1/?a&&b=&"],
    ["/proxy/syosetu/n1/?%5B...route%5D=proxy&p=2", "https://ncode.syosetu.com/n1/?p=2"],
    [
      "/proxy/syosetu-api/novelapi/api/?word=%E7%8C%AB+%26%20a%2Bb&of=t-n&of=w&route=x&path=y&e",
      "https://api.syosetu.com/novelapi/api/?word=%E7%8C%AB+%26%20a%2Bb&of=t-n&of=w&route=x&path=y&e",
    ],
    ["/proxy/aozora/cards/1/files/1_2.html", "https://www.aozora.gr.jp/cards/1/files/1_2.html"],
    [
      "/proxy/aozora/%E7%8C%AB%2F%3Fa%23b%25/a%20b.html",
      "https://www.aozora.gr.jp/%E7%8C%AB%2F%3Fa%23b%25/a%20b.html",
    ],
  ])("passes %s on as it is", async (address, target) => {
    upstream.mockResolvedValue(
      new Response("<p>猫</p>", { headers: { "content-type": "text/html" } }),
    );
    const answer = await ask(address);
    expect(upstream.mock.calls.map(([url]) => url)).toEqual([target]);
    expect(answer.status).toBe(200);
    expect(answer.headers.get("content-type")).toBe("text/html");
    expect(await answer.text()).toBe("<p>猫</p>");
    expect(headersOf(answer)).toEqual(AS_DATA);
  });

  it("keeps its own headers over those of the site", async () => {
    const headers = { "content-security-policy": "default-src *", "x-content-type-options": "x" };
    upstream.mockResolvedValue(new Response("猫", { headers }));
    expect(headersOf(await ask("/proxy/aozora/a.html"))).toEqual(AS_DATA);
  });

  it("serves errors as data too", async () => {
    upstream.mockResolvedValueOnce(new Response("<p>404</p>", { status: 404 }));
    upstream.mockResolvedValueOnce(new Response(null, { status: 403 }));
    upstream.mockRejectedValueOnce(new Error("no answer"));
    for (const [address, status] of [
      ["/proxy/aozora/gone.html", 404],
      ["/proxy/syosetu/n1/", 403],
      ["/proxy/aozora/down.html", 502],
      ["/proxy/unknown/a.html", 404],
      ["/proxy/constructor/a.html", 404],
      ["/proxy/aozora", 404],
    ] as const) {
      const answer = await ask(address);
      expect([address, answer.status, ...headersOf(answer)]).toEqual([address, status, ...AS_DATA]);
    }
    expect(upstream).toHaveBeenCalledTimes(3);
  });
});

describe("the app on the website", () => {
  const row = (id: string, title: string) =>
    Object.assign(Array(55).fill(""), { 0: id, 1: title }).join(",");
  const chapters = (from: number, more: string) =>
    `<html><body><a href="/n1/${from}/" class="p-eplist__subtitle">第${from}話</a>${more}</body></html>`;
  const chapter = (text: string) =>
    `<html><body><div class="js-novel-text p-novel__text"><p>${text}</p></div></body></html>`;
  const BOOK = "https://www.aozora.gr.jp/cards/000001/files/1_2.html";
  const SITE: Record<string, () => BodyInit> = {
    "https://www.aozora.gr.jp/index_pages/list_person_all_extended_utf8.zip": () =>
      zipSync({
        "list.csv": strToU8([row("id", "title"), row("1", "山")].join("\r\n")),
      }) as BodyInit,
    [BOOK]: () =>
      '<html><body><div class="main_text">山の話。</div>\r\n' +
      '<div class="bibliographical_information"></div></body></html>',
    "https://ncode.syosetu.com/n1/": () => chapters(1, '<a href="/n1/?p=2">次へ</a>'),
    "https://ncode.syosetu.com/n1/?p=2": () => chapters(2, ""),
    "https://ncode.syosetu.com/n1/2/": () => chapter("川の話。"),
    "https://ncode.syosetu.com/n2/": () => chapter("海の話。"),
  };

  /** The app asks the website, and the function there asks the site. */
  function open(site: (url: string) => Response) {
    vi.stubGlobal("fetch", async (url: string) => (url.startsWith("/") ? website(url) : site(url)));
  }

  it("gets everything it asks for", async () => {
    open((url) => {
      if (url in SITE) return new Response(SITE[url]());
      const { origin, pathname, searchParams } = new URL(url);
      expect(origin + pathname).toBe("https://api.syosetu.com/novelapi/api/");
      return Response.json([{ allcount: 1 }, { ncode: "N1", title: searchParams.get("word") }]);
    });
    expect((await searchBooks("山")).map((book) => book.title)).toEqual(["山"]);
    expect(await fetchBookContent(BOOK)).toBe("山の話。");
    const { novels } = await searchNovels("山 & 川 + 100%");
    expect(novels[0].title).toBe("山 & 川 + 100%");
    const [list] = await fetchTableOfContents("n1");
    expect(list.chapters.map(({ number }) => number)).toEqual([1, 2]);
    expect(await fetchChapterText("n1", 2)).toBe("川の話。");
    expect(await fetchChapterText("n2", 0)).toBe("海の話。");
  });

  it("says that Syosetu does not let it open novels", async () => {
    open(() => new Response(null, { status: 403 }));
    await expect(fetchTableOfContents("n1")).rejects.toThrow(NOVELS_REFUSED);
    await expect(fetchChapterText("n1", 1)).rejects.toThrow(NOVELS_REFUSED);
    // Of any other failure it says what that was.
    await expect(searchNovels("山")).rejects.toThrow("Syosetu API error: 403");
    open(() => new Response(null, { status: 503 }));
    await expect(fetchTableOfContents("n1")).rejects.toThrow("Failed to fetch ToC page 1: 503");
  });
});

it("leaves the other addresses of the website alone", async () => {
  expect(headersOf(await website("/api/health/x"))).toEqual([null, null]);
  for (const address of ["/", "/reader/browse", "/reader/novel-syosetu?ncode=n1"]) {
    expect(await (await website(address)).text()).toBe(INDEX);
  }
});
