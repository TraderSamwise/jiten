import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => ((globalThis as any).__DEV__ = false));

import { stubXhr } from "@/test/xhr-over-fetch";
import { fetchChapterText, fetchTableOfContents, searchNovels } from "./syosetu-api";

const ORIGIN = "https://ncode.syosetu.com/";
const page = (body: string) =>
  `<!DOCTYPE html>\n<html lang="ja">\n<body>\n${body}\n</body>\n</html>`;
const text = (lines: string) => `<div class="js-novel-text p-novel__text">\n${lines}\n</div>`;
const volume = (title: string) => `<div class="p-eplist__chapter-title">${title}</div>\n`;
const chapter = (number: number, title: string) =>
  `<div class="p-eplist__sublist">\n<a href="/n1/${number}/" class="p-eplist__subtitle">\n${title}\n</a>\n</div>\n`;
const datedChapter = (number: number, title: string, published: string, revised?: string) =>
  chapter(number, title).replace(
    "</a>\n",
    `</a>\n\n<div class="p-eplist__update">\n${published}\n${
      revised ? `<span title="${revised} 改稿">（<u>改</u>）</span>` : ""
    }\n</div>\n`,
  );
const next = (number: number) => `<a href="/n1/?p=${number}" class="c-pager__item">次へ</a>\n`;

/** What each path of the site answers; any other is a 404. */
function site(pages: Record<string, string>) {
  const fetch = vi.fn(async (url: string) => {
    const html = pages[url.slice(ORIGIN.length)];
    return new Response(html ?? page("エラー"), { status: html === undefined ? 404 : 200 });
  });
  vi.stubGlobal("fetch", fetch);
  return fetch;
}
beforeEach(stubXhr);
afterEach(() => vi.unstubAllGlobals());

describe("fetchChapterText", () => {
  it("keeps the lines, and writes a reading as one", async () => {
    site({
      "n1/2/": page(
        text(
          '<p id="L1">山&amp;川。</p>\n<p id="L2"><br /></p>\n' +
            '<p id="L3">その<ruby>者達<rp>(</rp><rt>ヤツラ</rt><rp>)</rp></ruby>は&lt;来た&gt;。</p>',
        ) + '<div class="js-novel-text p-novel__text p-novel__text--afterword">後書き</div>',
      ),
    });
    expect(await fetchChapterText("n1", 2)).toBe("山&川。\n\n\nその｜者達《ヤツラ》は<来た>。");
  });

  it("refuses a page that was cut off", async () => {
    const whole = page(text("<p>山の話。</p>"));
    site({ "n1/1/": whole.slice(0, -20) });
    await expect(fetchChapterText("n1", 1)).rejects.toThrow("cut off");
  });

  it("has no text for a page that is not a chapter", async () => {
    site({ "n1/1/": page("ただいまメンテナンス中です。") });
    expect(await fetchChapterText("n1", 1)).toBe("");
  });
});

describe("fetchTableOfContents", () => {
  it("puts chapters under their volume, also on the next page", async () => {
    site({
      "n1/": page(volume("第一章 A&amp;B") + chapter(1, "山 &lt;一&gt;") + next(2)),
      "n1/?p=2": page(chapter(2, "川") + volume("第二章") + chapter(3, "海")),
    });
    expect(await fetchTableOfContents("n1")).toEqual([
      {
        volumeTitle: "第一章 A&B",
        chapters: [
          { number: 1, title: "山 <一>" },
          { number: 2, title: "川" },
        ],
      },
      { volumeTitle: "第二章", chapters: [{ number: 3, title: "海" }] },
    ]);
  });

  it("says since when a chapter has its number, and when it was last revised", async () => {
    site({
      "n1/": page(
        datedChapter(1, "山", "2026/01/01 08:59", "2026/03/01 09:00") +
          datedChapter(2, "川", "2026/02/01 09:00"),
      ).replace("</body>", next(2) + "</body>"),
      "n1/?p=2": page(
        datedChapter(3, "海", "2026/01/02 09:00") + datedChapter(4, "空", "2026/02/02 09:00"),
      ),
    });
    const [{ chapters }] = await fetchTableOfContents("n1");
    // The second was put in before the third, which was there already.
    expect(chapters).toEqual([
      {
        number: 1,
        title: "山",
        numberedAt: "2025-12-31T23:59:00.000Z",
        revisedAt: "2026-03-01T00:00:00.000Z",
      },
      { number: 2, title: "川", numberedAt: "2026-02-01T00:00:00.000Z" },
      { number: 3, title: "海", numberedAt: "2026-02-01T00:00:00.000Z" },
      { number: 4, title: "空", numberedAt: "2026-02-02T00:00:00.000Z" },
    ]);
  });

  it("does not pass off part of the list as all of it", async () => {
    const first = page(chapter(1, "山") + next(2));
    site({ "n1/": first, "n1/?p=2": page("ただいまメンテナンス中です。") });
    await expect(fetchTableOfContents("n1")).rejects.toThrow("does not have a list");
    site({ "n1/": first, "n1/?p=2": page(chapter(2, "川") + chapter(3, "海")).slice(0, 200) });
    await expect(fetchTableOfContents("n1")).rejects.toThrow("cut off");
    site({ "n1/": first });
    await expect(fetchTableOfContents("n1")).rejects.toThrow("404");
  });

  it("lists a story in one part, whose text can then be fetched", async () => {
    site({ "n1/": page('<h1 class="p-novel__title">猫&amp;犬</h1>\n' + text("<p>猫の話。</p>")) });
    const [{ chapters }] = await fetchTableOfContents("n1");
    expect(chapters).toEqual([{ number: 0, title: "猫&犬" }]);
    expect(await fetchChapterText("n1", chapters[0].number)).toBe("猫の話。");
  });
});

describe("searchNovels", () => {
  it("tells a finished novel from one that goes on", async () => {
    const novel = { ncode: "N1AA", title: "山", writer: "川", general_all_no: 3 };
    vi.stubGlobal("fetch", async () =>
      Response.json([{ allcount: 2 }, { ...novel, end: 0 }, { ...novel, end: 1 }]),
    );
    const { novels } = await searchNovels("山");
    expect(novels.map((found) => found.isComplete)).toEqual([true, false]);
  });

  it("asks for the best rated first, and says how many there are", async () => {
    const fetch = vi.fn(async (_url: string) =>
      Response.json([{ allcount: 42 }, { ncode: "N9669BK", title: "無職転生" }]),
    );
    vi.stubGlobal("fetch", fetch);
    expect(await searchNovels("無職転生")).toMatchObject({
      novels: [{ ncode: "n9669bk" }],
      total: 42,
    });
    expect(decodeURIComponent(fetch.mock.lastCall![0])).toContain("order=hyoka");
  });

  it("tells no match from an answer that is none", async () => {
    vi.stubGlobal("fetch", async () => Response.json([{ allcount: 0 }]));
    expect(await searchNovels("山")).toEqual({ novels: [], total: 0 });
    vi.stubGlobal("fetch", async () => Response.json({ error: "busy" }));
    await expect(searchNovels("山")).rejects.toThrow("Syosetu");
  });
});
