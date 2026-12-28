import { describe, expect, it } from "vitest";

import { aozoraXhtmlToText, parseAozoraToHtml } from "./aozora-parser";
import {
  decodeHtmlEntities,
  escapeHtmlText,
  htmlToText,
  keepBookMarkup,
  rubyToNotation,
  webPageToText,
} from "./html-text";

describe("escapeHtmlText", () => {
  it("is undone by decoding, whatever the text spells out", () => {
    for (const text of ["犬 & 猫", "&amp;", "&amp;lt;", "<b>猫</b>", "a < b > c", "&#12354;"]) {
      expect(decodeHtmlEntities(escapeHtmlText(text))).toBe(text);
    }
  });
});

describe("decodeHtmlEntities", () => {
  it("decodes named and numeric entities once", () => {
    expect(decodeHtmlEntities("&lt;&gt;&quot;&apos;&nbsp;")).toBe("<>\"'\u00a0");
    expect(decodeHtmlEntities("&#12354;&#x3042;&#X20B9F;")).toBe("ああ𠮟");
    expect(decodeHtmlEntities("&amp;lt;")).toBe("&lt;");
  });

  it("leaves what it does not know as written", () => {
    for (const text of ["&hearts;", "&constructor;", "&#0;", "&#x110000;", "A&B;", "& amp;"]) {
      expect(decodeHtmlEntities(text)).toBe(text);
    }
  });
});

describe("htmlToText", () => {
  it("breaks lines at <br> and keeps only text", () => {
    expect(htmlToText('一<br />二<BR>三<em class="x">四</em>&amp;五')).toBe("一\n二\n三四&五");
  });

  it("does not take an escaped tag for a tag", () => {
    expect(htmlToText("&lt;b&gt;猫&lt;/b&gt;")).toBe("<b>猫</b>");
  });
});

describe("rubyToNotation", () => {
  it.each([
    ["with brackets", "<ruby>猫<rp>(</rp><rt>ねこ</rt><rp>)</rp></ruby>", "｜猫《ねこ》"],
    [
      "one for each character",
      "<ruby>日<rt>に</rt>本<rt>ほん</rt></ruby>",
      "｜日《に》｜本《ほん》",
    ],
    [
      "words first",
      "<ruby><rb>日</rb><rb>本</rb><rt>に</rt><rt>ほん</rt></ruby>",
      "｜日本《にほん》",
    ],
    ["with text after it", "<ruby>食<rt>た</rt>べる</ruby>", "｜食《た》べる"],
    ["with no reading", "<ruby>猫<rt></rt></ruby>", "猫"],
    ["with no word", "<ruby><rt>ねこ</rt></ruby>", ""],
    ["on a word in brackets", "<ruby>《猫》<rt>ねこ</rt></ruby>", "《猫》"],
    ["on escaped text", "<ruby>A&amp;B<rt>エービー</rt></ruby>", "｜A&amp;B《エービー》"],
  ])("writes a reading %s", (_name, html, text) => {
    expect(rubyToNotation(`前${html}後`)).toBe(`前${text}後`);
  });

  it("is ruby again in the reader, also after a bar in the text", () => {
    const text = htmlToText(rubyToNotation("犬 | 猫、<ruby>食<rt>た</rt></ruby>べる"));
    expect(parseAozoraToHtml(text)).toBe("<p>犬 | 猫、<ruby>食<rt>た</rt></ruby>べる</p>");
  });
});

describe("webPageToText", () => {
  it("keeps the lines apart", () => {
    expect(
      webPageToText("<div><h1>題</h1><p>一。</p><p>二。<br>三。</p><ul><li>四</li></ul></div>"),
    ).toBe("題\n\n一。\n\n二。\n三。\n\n四");
    expect(webPageToText("<table><tr><td>猫</td><td>cat</td></tr></table>")).toBe("猫 cat");
    expect(webPageToText("<pre>一\n  二</pre>")).toBe("一\n二");
  });

  it("does not break a line where only the source does", () => {
    expect(webPageToText("<p>\n  長い\n  文。\n  An English\n  line.\n</p>")).toBe(
      "長い文。 An English line.",
    );
  });

  it("shows markup that the text spells out, and nothing of a script", () => {
    expect(webPageToText("<script>let a;</script><p>&lt;b&gt;と書く</p><!-- <p>x</p> -->")).toBe(
      "<b>と書く",
    );
  });

  it("keeps the space a paragraph begins with", () => {
    expect(webPageToText("<p>　一。</p>\n<p>　二。</p>")).toBe("　一。\n\n　二。");
  });
});

describe("keepBookMarkup", () => {
  it("leaves an Aozora book as it is", () => {
    const book =
      '<div class="jisage_2" style="margin-left: 2em"><h4 class="naka-midashi">一</h4></div>\r\n' +
      "<ruby><rb>親方</rb><rp>（</rp><rt>おやかた</rt><rp>）</rp></ruby>と&amp;<br />\r\n" +
      '<img src="../../../gaiji/1-94/1-94-50.png" alt="※(「魚＋覃」)" class="gaiji" />' +
      '<em class="sesame_dot">犬</em><span dir="ltr">12</span>';
    expect(keepBookMarkup(book)).toBe(book);
  });

  it("drops other tags and attributes, and keeps the text in them", () => {
    expect(keepBookMarkup('<a class="x" id="page" href="#">一</a><button>二</button>')).toBe(
      '<a class="x">一</a>二',
    );
    expect(keepBookMarkup("<P title=\"x\" class='y'>一</P><!-- 二 -->三")).toBe("<P>一</P>三");
  });

  it("escapes a less-than that opens no tag", () => {
    expect(keepBookMarkup('1 < 2<img alt="a<b" />')).toBe('1 &lt; 2<img alt="a&lt;b" />');
  });
});

describe("aozoraXhtmlToText", () => {
  it("leaves the text edition as it is", () => {
    const text = "坐《すわ》って\r\n［＃２字下げ］第一夜\n";
    expect(aozoraXhtmlToText(text)).toBe(text);
  });

  it("marks a gaiji and drops an illustration", () => {
    const gaiji = `<img src="../../../gaiji/1-94/1-94-50.png" alt="※(「魚＋覃」、第3水準1-94-50)" class="gaiji" />`;
    expect(aozoraXhtmlToText(`鮪と${gaiji}<img class="illustration" src="a.png" />。`)).toBe(
      "鮪と※。",
    );
  });
});
