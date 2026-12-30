import { describe, expect, it } from "vitest";

import { aozoraXhtmlToText, parseAozoraToHtml, showAozoraMarkup } from "./aozora-parser";
import { describedCharacter } from "./gaiji";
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

  it("describes a gaiji as Aozora's text does, and drops an illustration", () => {
    const gaiji = `<img src="../../../gaiji/1-94/1-94-50.png" alt="※(「魚＋覃」、第3水準1-94-50)" class="gaiji" />`;
    expect(aozoraXhtmlToText(`鮪と${gaiji}<img class="illustration" src="a.png" />。`)).toBe(
      "鮪と※［＃「魚＋覃」、第3水準1-94-50］。",
    );
  });
});

describe("describedCharacter", () => {
  it.each([
    ["［＃「目＋爭」、第3水準1-88-85］", "睜"],
    ["［＃「廴＋囘」、第4水準2-12-11］", "𢌞"],
    ["［＃感嘆符疑問符、1-8-78］", "⁉"],
    ["［＃始め二重山括弧、1-1-52］", "《"],
    ["［＃「穴かんむり／石」、U+25954、165-12］", "𥥔"],
    ["［＃「口＋它」、470-10］", "※"],
    ["［＃「口＋它」、165-1-12］", "※"],
    ["［＃「口＋它」、U+FFFFFF］", "※"],
    ["［＃「口＋它」、U+110000］", "※"],
    ["［＃「口＋它」、U+0041］", "※"],
    ["［＃「口＋它」、U+009F］", "※"],
    ["［＃「口＋它」、U+D800］", "※"],
    ["［＃「口＋它」、U+FDD0］", "※"],
    ["［＃「口＋它」、U+FFFF］", "※"],
    ["［＃「口＋它」、U+2FFFE］", "※"],
    ["［＃「口＋它」、1-99-99］", "※"],
    ["", "※"],
  ])("%s is %s", (note, character) => {
    expect(describedCharacter(note)).toBe(character);
  });
});

describe("showAozoraMarkup", () => {
  const note = (text: string) => `<span class="notes">［＃${text}］</span>`;
  const ruby = (word: string) => `<ruby><rb>${word}</rb><rp>（</rp><rt>よみ</rt><rp>）</rp></ruby>`;
  const gaiji =
    '<img src="../../../gaiji/1-88/1-88-85.png" alt="※(「目＋爭」、第3水準1-88-85)" class="gaiji" />';

  it.each([
    ["a gaiji is its character", ruby(gaiji), ruby("睜")],
    ["so is one that only a note describes", `墓※${note("「石」、U+25954、1-2")}。`, "墓𥥔。"],
    [
      "also in a word with a reading, which the notes come after",
      `${ruby("墓※と※")}${note("「石」、U+25954、1-2")}${note("「目＋爭」、第3水準1-88-85")}`,
      ruby("墓𥥔と睜"),
    ],
    [
      "but not the one in a correction",
      `${ruby("墓※")}${note("「墓」は底本では「睜、U+775C」")}`,
      ruby("墓※"),
    ],
    [
      "other notes are gone",
      `一${note("改ページ")}<br />二${note(`「${gaiji}」はママ`)}`,
      "一<br />二",
    ],
    [
      "also one with a note in it",
      `一※${note("「石」、U+25954、1-2")}${note(`「※${note("「石」、U+25954、1-2")}」に「二」の注記`)}三`,
      "一𥥔三",
    ],
    [
      "a word whose ruby has no end takes no notes from one after it",
      `<ruby>※<rt>よみ</rt>と${ruby("※")}${note("「石」、U+25954、1-2")}`,
      `<ruby>※<rt>よみ</rt>と${ruby("𥥔")}`,
    ],
    ["and so are other pictures", '一<img class="illustration" src="a.png" alt="図" />', "一"],
    [
      "blank lines at the end are gone, but not what they counted",
      "一<br />\n<br />\n二<br />\n<br>\n　<BR />\n",
      "一<br />\n<br />\n二\n\n　\n",
    ],
    [
      "nothing else at the end is",
      '一<br />\n<div style="border: solid 1px"><br />\n<br /></div><br />\n<br />',
      '一<br />\n<div style="border: solid 1px"><br />\n<br /></div>\n',
    ],
    ["nor are those after a rule", "一<br />\n<hr /><br />\n", "一<br />\n<hr /><br />\n"],
    ["also one in a block", "一<div><hr /></div><br />\n", "一<div><hr /></div><br />\n"],
    ["but those after what a rule comes before are", "一<hr />二<br />\n", "一<hr />二\n"],
  ])("%s", (_name, html, shown) => {
    expect(showAozoraMarkup(html)).toBe(shown);
  });

  it.each([
    ["an indent", "jisage_3", "margin-left: 3em", "margin-inline-start: min(3em, 50%)"],
    [
      "text set to the end of the line",
      "chitsuki_4",
      "text-align:right; margin-right: 4em",
      "text-align: end; margin-inline-end: min(4em, 50%)",
    ],
    [
      "an indent of all lines but the first",
      "burasage",
      "margin-left: 1.5em; text-indent: -1.5em;",
      "margin-inline-start: min(1.5em, 50%); text-indent: max(-1.5em, -50%);",
    ],
    [
      "a first line with a larger indent",
      "burasage",
      "margin-left: 5em; text-indent: 10em;",
      "margin-inline-start: min(5em, 50%); text-indent: min(10em, 25%);",
    ],
    ["short lines", "jizume_17", "width: 17em", "max-inline-size: 17em"],
  ])("%s is along the line", (_name, name, style, shown) => {
    expect(showAozoraMarkup(`<div class="${name}" style="${style}">一</div>`)).toBe(
      `<div class="${name}" style="${shown}">一</div>`,
    );
  });

  it.each([
    ["em", "sesame_dot"],
    ["em", "white_sesame_dot"],
    ["em", "black_circle"],
    ["em", "white_circle"],
    ["em", "black_up-pointing_triangle"],
    ["em", "white_up-pointing_triangle"],
    ["em", "bullseye"],
    ["em", "fisheye"],
    ["em", "saltire"],
    ["em", "sesame_dot_after"],
    ["strong", "SESAME_DOT"],
  ])("gives <%s class=%j> the dots of an imported text", (tag, name) => {
    const dots = /class="[^"]*"/.exec(parseAozoraToHtml("犬［＃「犬」に傍点］"))![0];
    expect(showAozoraMarkup(`<${tag} class="${name}">犬</${tag}>`)).toBe(
      `<${tag} ${dots}>犬</${tag}>`,
    );
  });

  it("leaves other emphasis as it is", () => {
    const html = '<em class="underline_wave">一</em><em>二</em><span class="bullseye">三</span>';
    expect(showAozoraMarkup(html)).toBe(html);
  });

  it("leaves the style of anything else as it is", () => {
    const html =
      '<div style="margin-left: 3em">一</div><span class="jisage_3" style="margin-left: 3em">二</span>' +
      '<div class="keigakomi" style="border: solid 1px">margin-left: 3em</div><hr style="width: 9em" />三';
    expect(showAozoraMarkup(html)).toBe(html);
  });

  it("indents a line as the note on it in Aozora's text does", () => {
    const styleOf = (html: string) => /margin-inline-start: [^";]*/.exec(html)?.[0];
    const download = showAozoraMarkup('<div class="jisage_5" style="margin-left: 5em">一</div>');
    expect(styleOf(download)).toBeDefined();
    expect(styleOf(parseAozoraToHtml("［＃５字下げ］一"))).toBe(styleOf(download));
  });

  it.each(["U+003C", "U+0026", "U+003E"])("no character of markup comes from %s", (code) => {
    const picture = `<img class="gaiji" alt="※(「石」、${code})" />`;
    for (const gaiji of [picture, `※${note(`「石」、${code}`)}`, `${ruby("※")}${note(code)}`])
      expect(showAozoraMarkup(`${gaiji}svg onload=x`)).toMatch(/※.*svg onload=x$/);
  });

  it("reads many words with no end in a moment", () => {
    const html = "<ruby>石<rt>いし".repeat(20_000);
    expect(showAozoraMarkup(html)).toBe(html);
  }, 5_000);

  it("reads many blank lines in a moment", () => {
    const blank = "<br />\n".repeat(100_000);
    expect(showAozoraMarkup(`${blank}一${blank}`)).toBe(`${blank}一${"\n".repeat(100_000)}`);
  }, 5_000);
});
