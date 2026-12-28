import Encoding from "encoding-japanese";
import { strToU8, zipSync } from "fflate";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { stubXhr } from "@/test/xhr-over-fetch";

vi.hoisted(() => ((globalThis as any).__DEV__ = false));

const PAGE_URL = "https://www.aozora.gr.jp/cards/000001/files/1_2.html";
const OLD_URL = "https://www.aozora.gr.jp/cards/000001/files/1.html";
const sjis = (text: string) =>
  new Uint8Array(Encoding.convert(Encoding.stringToCode(text), { to: "SJIS", from: "UNICODE" }));

const TEXT =
  '<br />\r\n<div class="jisage_8" style="margin-left: 8em"><h4 class="naka-midashi">一</h4></div>\r\n' +
  "　<ruby><rb>山</rb><rp>（</rp><rt>やま</rt><rp>）</rp></ruby>の話。<br />\r\n" +
  '<div class="chitsuki_1">（終）</div>';
const PAGE =
  '<html xml:lang="ja" >\r\n<head><title>山</title></head>\r\n<body>\r\n<h1 class="title">山</h1>\r\n' +
  `<div id="contents" style="display:none"></div><div class="main_text">${TEXT}</div>\r\n` +
  '<div class="bibliographical_information">\r\n底本：「山」<br />\r\n</div>\r\n</body>\r\n</html>\r\n';

/** What follows the colophon. */
const TAIL =
  '<div class="notation_notes">\r\n●表記について<br />\r\n</div>\r\n<div id="card">\r\n●図書カード' +
  '<script type="text/javascript">goLibCard();</script>\r\n</div>';

let api: typeof import("./aozora-api");
beforeEach(async () => {
  stubXhr();
  vi.resetModules();
  api = await import("./aozora-api");
});
afterEach(() => vi.unstubAllGlobals());

const answer = (body: Uint8Array | string, status = 200) =>
  vi.stubGlobal("fetch", async () => new Response(body as BodyInit, { status }));

describe("fetchBookContent", () => {
  it("takes the text out of a page", async () => {
    answer(sjis(PAGE));
    expect(await api.fetchBookContent(PAGE_URL)).toBe(TEXT);
  });

  it("refuses a page that was cut off, wherever that was", async () => {
    const page = sjis(PAGE);
    const end = sjis(
      PAGE.slice(0, PAGE.indexOf('<div class="bibliographical_information"')),
    ).length;
    for (let length = 0; length <= end; length += 7) {
      answer(page.slice(0, length));
      await expect(api.fetchBookContent(PAGE_URL), `${length} bytes`).rejects.toThrow("cut off");
    }
  });

  it("takes all of the text when no colophon follows it", async () => {
    answer(sjis(PAGE.replace(/<div class="bibliographical_information">[\s\S]*?<\/div>/, TAIL)));
    const content = await api.fetchBookContent(PAGE_URL);
    expect(content.startsWith(TEXT)).toBe(true);
    expect(content.slice(TEXT.length)).not.toMatch(/[^\s<>/div]/);
  });

  it("refuses a page that is not the book", async () => {
    answer("<html><body><h1>Sign in to this network</h1></body></html>");
    await expect(api.fetchBookContent(PAGE_URL)).rejects.toThrow("does not have the text");
    answer(PAGE.replace(TEXT, "<br />\r\n"));
    await expect(api.fetchBookContent(PAGE_URL)).rejects.toThrow("does not have the text");
    answer(sjis(PAGE), 503);
    await expect(api.fetchBookContent(PAGE_URL)).rejects.toThrow("503");
  });

  it("reads a book on another site in UTF-8, without its scripts", async () => {
    answer(
      '\ufeff<html><body bgcolor="#FFFFFF"><script>var n = 1;</script><p>山の話。</p>' +
        "<style>p { color: red }</style><!-- 広告 --></body></html>",
    );
    expect(await api.fetchBookContent("http://example.com/yama.html")).toBe("<p>山の話。</p>");
  });

  it("reads a page older than the converter, without its head", async () => {
    answer(
      sjis(
        "<HTML>\n<HEAD>\n<TITLE>山</TITLE>\n<STYLE>\n<!--\nh1 { font-size: 14pt }\n-->\n</STYLE>\n</HEAD>\n" +
          '<BODY BGCOLOR="#FFFFFF">\n<H1>山</H1>\n山の話。<BR>\n</BODY>\n</HTML>\n',
      ),
    );
    expect(await api.fetchBookContent(OLD_URL)).toBe("<H1>山</H1>\n山の話。<BR>");
  });
});

describe("searchBooks", () => {
  function row(
    id: string,
    title: string,
    subtitle: string,
    last: string,
    role: string,
    first = "",
  ) {
    const cols = Array<string>(55).fill("");
    Object.assign(cols, {
      0: id,
      1: title,
      4: subtitle,
      15: last,
      16: first,
      23: role,
      50: PAGE_URL,
    });
    return cols.map((col) => `"${col}"`).join(",");
  }
  const catalog = zipSync({
    "list.csv": strToU8(
      [
        row("作品ID", "作品名", "副題", "姓", "役割フラグ"),
        row("000001", "駅馬車", "", "吉田", "翻訳者"),
        row("000001", "駅馬車", "", "アーヴィング", "著者"),
        row("000002", "捕物控", "金色の処女", "野村", "著者"),
        row("000003", "捕物控", "振袖源太", "野村", "著者"),
      ].join("\r\n"),
    ),
  });

  it("names the author, not the translator, and finds a book by either", async () => {
    answer(catalog);
    for (const query of ["アーヴィング", "吉田"]) {
      const [book] = await api.searchBooks(query);
      expect(api.getAuthorName(book)).toBe("アーヴィング");
    }
  });

  it("tells the books of a series apart", async () => {
    answer(catalog);
    const titles = (await api.searchBooks("捕物控")).map((book) => book.title);
    expect(titles).toEqual(["捕物控　金色の処女", "捕物控　振袖源太"]);
  });

  describe("on a catalog of many books", () => {
    const people = [
      ["夏目", "漱石", ["坊っちゃん", "門", "門のある家"]],
      ["芥川", "竜之介", ["羅生門"]],
      ["森", "鴎外", ["雁", "國文學の話"]],
      ["宮沢", "賢治", ["銀河鉄道の夜", "ＡＢＣの歌"]],
    ] as const;
    const rows = Array.from({ length: 60 }, (_, i) =>
      row(`${i + 1}`, `門前の話${i}`, "", "山田", "著者"),
    );
    for (const [last, first, titles] of people)
      for (const title of titles)
        rows.push(row(`${rows.length + 1}`, title, "", last, "著者", first));
    const many = zipSync({
      "list.csv": strToU8([row("作品ID", "", "", "", ""), ...rows].join("\n")),
    });
    const titles = async (query: string) =>
      (await api.searchBooks(query)).map((book) => book.title);
    beforeEach(() => answer(many));

    it("lists all that match: the title itself, then titles that begin so, then others", async () => {
      const found = await titles("門");
      expect(found).toHaveLength(63);
      expect(found[0]).toBe("門");
      expect(found.slice(1, 62).every((title) => title.startsWith("門"))).toBe(true);
      expect(found[62]).toBe("羅生門");
    });

    it.each([
      ["夏目 漱石", 3],
      ["夏目　漱石", 3],
      ["漱石 夏目", 3],
      ["芥川龍之介", 1],
      ["芥川竜之介", 1],
      ["森鷗外", 2],
      ["森鴎外", 2],
      ["宮澤賢治", 2],
      ["宮沢 賢治", 2],
    ])("finds the books of %s", async (query, count) => {
      expect(await titles(query)).toHaveLength(count);
    });

    it("takes each word for the title or the author", async () => {
      for (const query of ["夏目漱石 門", "門　夏目漱石", "門 漱石"])
        expect(await titles(query)).toEqual(["門", "門のある家"]);
      expect(await titles("賢治 門")).toEqual([]);
    });

    it("reads old and new kanji, and wide and narrow letters, alike", async () => {
      expect(await titles("国文学")).toEqual(["國文學の話"]);
      expect(await titles("銀河鐵道")).toEqual(["銀河鉄道の夜"]);
      expect(await titles("abc")).toEqual(["ＡＢＣの歌"]);
    });
  });

  it("puts the title itself first though it is written in parts", async () => {
    const parts = [
      row("1", "野村捕物控", "金色の処女の話", "野村", "著者"),
      row("2", "捕物控", "金色の処女", "野村", "著者"),
    ];
    answer(zipSync({ "list.csv": strToU8([row("作品ID", "", "", "", ""), ...parts].join("\n")) }));
    for (const query of ["捕物控 金色の処女", "捕物控金色の処女", "野村 捕物控 金色の処女"])
      expect((await api.searchBooks(query))[0].bookId).toBe(2);
  });

  describe("with names and titles in several parts", () => {
    const found = async (query: string) =>
      (await api.searchBooks(query)).map(({ bookId }) => bookId);
    beforeEach(() => {
      const books = [
        row("1", "不思議の国", "", "キャロル", "著者", "ルイス"),
        row("2", "夜間飛行", "", "サン＝テグジュペリ", "著者", "アントワーヌ・ド"),
        row("3", "家なき子", "", "マロ", "著者", "エクトール・アンリ"),
        row("4", "家", "01 （上）", "島崎", "著者", "藤村"),
        row("5", "家", "02 （下）", "島崎", "著者", "藤村"),
        row("6", "家", "", "長谷川", "著者", "時雨"),
        row("7", "かき・みかん・かにの話", "", "豊島", "著者", "与志雄"),
        row("8", "かき・みかん・かに", "", "豊島", "著者", "与志雄"),
      ];
      const header = row("作品ID", "", "", "", "");
      answer(zipSync({ "list.csv": strToU8([header, ...books].join("\n")) }));
    });

    it.each([
      ["ルイス・キャロル", 1],
      ["ルイス･キャロル", 1],
      ["ルイス キャロル", 1],
      ["サン＝テグジュペリ", 2],
      ["サン=テグジュペリ", 2],
      ["サン゠テグジュペリ", 2],
      ["サン・テグジュペリ", 2],
      ["アントワーヌ・ド・サン＝テグジュペリ", 2],
      ["エクトール・アンリ・マロ", 3],
    ])("finds the author by the name %s", async (query, id) => {
      expect(await found(query)).toEqual([id]);
    });

    it("puts a title first that has a dot in it, with the dot or without", async () => {
      for (const query of ["かき・みかん・かに", "かき みかん かに", "かきみかんかに"])
        expect(await found(query)).toEqual([8, 7]);
    });

    it("puts the volumes of a title before titles that only begin so", async () => {
      expect(await found("家")).toEqual([6, 4, 5, 3]);
      expect(await found("島崎藤村 家")).toEqual([4, 5]);
    });

    it("finds nothing for a dot alone", async () => {
      expect(await found("・")).toEqual([]);
    });
  });

  it("downloads the catalog once for searches made while it loads", async () => {
    const fetch = vi.fn(async () => new Response(catalog as BodyInit));
    vi.stubGlobal("fetch", fetch);
    await Promise.all([api.searchBooks("駅"), api.searchBooks("捕物")]);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("asks again after a catalog that was cut off", async () => {
    answer(catalog.slice(0, catalog.length / 2));
    await expect(api.searchBooks("駅")).rejects.toThrow();
    answer(catalog);
    expect(await api.searchBooks("駅")).toHaveLength(1);
  });
});
