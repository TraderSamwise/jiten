import { strToU8, zipSync } from "fflate";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => ((globalThis as any).__DEV__ = true));
vi.mock("react-native", () => ({ Platform: { OS: "web" } }));

import { fetchBookContent, searchBooks } from "@/lib/aozora-api";
import { fetchChapterText, searchNovels } from "@/lib/syosetu-api";
import { app } from "@/server/app";
import { stubXhr } from "@/test/xhr-over-fetch";

const upstream = vi.fn<(url: string) => Promise<Response>>();
const headersOf = ({ headers }: Response) => [
  headers.get("content-security-policy"),
  headers.get("x-content-type-options"),
];
const AS_DATA = ["sandbox", "nosniff"];

/** The address that vercel.json rewrites a /proxy/ path to. */
const rewritten = (path: string) => {
  const [, route, rest] = path.match(/^\/proxy\/([^/]+)\/(.*)$/)!;
  return `/api/proxy?route=${route}&path=${rest.replace("?", "&")}`;
};
const FORMS: [string, (path: string) => string][] = [
  ["/proxy/:route/*", (path) => path],
  ["/api/proxy", rewritten],
];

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

describe.each(FORMS)("%s", (_name, address) => {
  it("serves a page as data", async () => {
    upstream.mockResolvedValue(
      new Response("<p>猫</p>", { headers: { "content-type": "text/html" } }),
    );
    const answer = await app.request(address("/proxy/syosetu/n1/1/"));
    expect(upstream.mock.lastCall![0]).toBe("https://ncode.syosetu.com/n1/1/");
    expect(answer.status).toBe(200);
    expect(answer.headers.get("content-type")).toBe("text/html");
    expect(await answer.text()).toBe("<p>猫</p>");
    expect(headersOf(answer)).toEqual(AS_DATA);
  });

  it("keeps its own headers over those of the site", async () => {
    const headers = { "content-security-policy": "default-src *", "x-content-type-options": "x" };
    upstream.mockResolvedValue(new Response("猫", { headers }));
    expect(headersOf(await app.request(address("/proxy/aozora/a.html")))).toEqual(AS_DATA);
  });

  it("serves errors as data too", async () => {
    upstream.mockResolvedValueOnce(new Response("<p>404</p>", { status: 404 }));
    upstream.mockRejectedValueOnce(new Error("no answer"));
    for (const [path, status] of [
      ["/proxy/aozora/gone.html", 404],
      ["/proxy/aozora/down.html", 502],
      ["/proxy/unknown/a.html", 404],
    ] as const) {
      const answer = await app.request(address(path));
      expect([answer.status, ...headersOf(answer)]).toEqual([status, ...AS_DATA]);
    }
  });

  it("still gives the app its downloads", async () => {
    const row = (id: string, title: string) =>
      Object.assign(Array(55).fill(""), { 0: id, 1: title }).join(",");
    const text = "<br />\r\n山の話。<br />";
    const site: Record<string, BodyInit> = {
      "https://www.aozora.gr.jp/index_pages/list_person_all_extended_utf8.zip": zipSync({
        "list.csv": strToU8([row("id", "title"), row("1", "山")].join("\r\n")),
      }) as BodyInit,
      "https://www.aozora.gr.jp/cards/000001/files/1_2.html":
        `<html><body><div class="main_text">${text}</div>\r\n` +
        '<div class="bibliographical_information"></div></body></html>',
      "https://ncode.syosetu.com/n1/1/":
        '<html><body><div class="js-novel-text p-novel__text"><p>川の話。</p></div></body></html>',
    };
    const origin = "http://localhost:3001";
    vi.stubGlobal("fetch", async (url: string) => {
      if (url.startsWith(origin)) return app.request(address(url.slice(origin.length)));
      if (url.startsWith("https://api.syosetu.com/novelapi/api/?")) {
        const title = new URL(url).searchParams.get("word");
        return Response.json([{ allcount: 1 }, { ncode: "N1", title }]);
      }
      return new Response(site[url]);
    });

    expect((await searchBooks("山")).map((book) => book.title)).toEqual(["山"]);
    const page = "https://www.aozora.gr.jp/cards/000001/files/1_2.html";
    expect(await fetchBookContent(page)).toBe(text);
    expect(await fetchChapterText("n1", 1)).toBe("川の話。");
    expect((await searchNovels("山 & 川")).map((novel) => novel.title)).toEqual(["山 & 川"]);
  });
});

it("leaves the other answers of the server alone", async () => {
  expect(headersOf(await app.request("/api/health"))).toEqual([null, null]);
});
