import { describe, expect, it } from "vitest";

import {
  aozoraXhtmlToText,
  noteBlockLines,
  noteFormatting,
  parseAozoraToHtml,
  showAozoraMarkup,
} from "./aozora-parser";
import { describedCharacter } from "./gaiji";
import {
  characterBehind,
  textOfLineBefore,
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

describe("noteFormatting", () => {
  const noted = (xhtml: string) => aozoraXhtmlToText(noteFormatting(xhtml));
  const gaiji = '<img src="a.png" alt="※(「目＋爭」、第3水準1-88-85)" class="gaiji" />';

  it.each([
    ["dots", '<em class="white_circle">犬</em>と', "犬［＃「犬」に傍点］と"],
    ["dots before 2010", '<strong class="SESAME_DOT">犬</strong>', "犬［＃「犬」に傍点］"],
    ["a side line", '<em class="underline_wave">犬</em>', "犬［＃「犬」に傍線］"],
    ["one on the left", '<em class="overline_solid">犬</em>', "犬［＃「犬」の左に傍線］"],
    [
      "dots on more than a line, and on the space in it",
      '<em class="sesame_dot">犬　<br />\n　猫 </em>',
      "犬［＃「犬」に傍点］　\n\n　猫［＃「猫」に傍点］ ",
    ],
    [
      "dots on a gaiji",
      `<em class="sesame_dot">${gaiji}る</em>`,
      "※［＃「目＋爭」、第3水準1-88-85］る［＃「※［＃「目＋爭」、第3水準1-88-85］る」に傍点］",
    ],
    [
      "each line of a block, after the space it begins with",
      '<div class="jisage_2" style="margin-left: 2em">\n　一<br />\n<br />\n二</div>\n三',
      "\n　［＃2字下げ］一\n\n\n\n［＃2字下げ］二\n三",
    ],
    [
      "a block in a block",
      '<div class="jisage_2"><div class="chitsuki_3">一</div>\n二</div>',
      "［＃2字下げ］［＃地から3字上げ］一\n［＃2字下げ］二",
    ],
    [
      "a line of a block that begins with a gaiji",
      `<div class="jisage_2"><h4>${gaiji}る</h4></div>`,
      "［＃2字下げ］※［＃「目＋爭」、第3水準1-88-85］る",
    ],
    [
      "one that begins with dots on a gaiji",
      `<div class="chitsuki_1"><em class="sesame_dot">${gaiji}</em>る</div>`,
      "［＃地から1字上げ］※［＃「目＋爭」、第3水準1-88-85］" +
        "［＃「※［＃「目＋爭」、第3水準1-88-85］」に傍点］る",
    ],
    [
      "a block with others in it that are not noted",
      `<div class="jisage_2">${"<div>".repeat(6)}一${"</div>".repeat(6)}\n二</div>\n三`,
      "［＃2字下げ］一\n［＃2字下げ］二\n三",
    ],
    ["the end of a line", '一。<div class="chitsuki_0">終</div>', "一。［＃地付き］終"],
    ["a tag on two lines", '<div class="jisage_2"\nstyle="x">一</div>', "［＃2字下げ］一"],
  ])("notes %s", (_name, xhtml, text) => {
    expect(noted(xhtml)).toBe(text);
  });

  it.each([
    "<em>犬</em><strong>猫</strong>",
    '<div class="x">犬</div></div><h3>猫</h3>',
    '<div class="jisage_2">\n　<br />\n</div>',
    '<em class="sesame_dot"> </em>',
    // A note that quotes this would end at the bracket in it.
    '<em class="sesame_dot">］犬［</em>',
  ])("adds nothing to %j", (xhtml) => {
    expect(noted(xhtml)).toBe(aozoraXhtmlToText(xhtml));
  });

  it.each([
    '<em class="',
    "<div ",
    '<em class="sesame_dot">犬',
    '<div class="jisage_1">犬',
    "<em\n",
    "犬\n",
  ])(
    "reads %j many times over in a moment",
    (part) => {
      expect(noteFormatting(part.repeat(3_000)).length).toBeGreaterThan(0);
    },
    5_000,
  );
});

describe("noteBlockLines", () => {
  /** What each line has got in front of its text, for a line that begins with あ, い and so on. */
  const added = (lines: string[]) =>
    noteBlockLines(lines.join("\n"))
      .split("\n")
      .filter((line) => /[ぁ-お]$/.test(line));

  it.each([
    [
      "each line of a block, and none after it",
      ["あ", "［＃ここから２字下げ］", "い", "　う", "［＃ここで字下げ終わり］", "え"],
      ["あ", "［＃２字下げ］い", "［＃２字下げ］　う", "え"],
    ],
    [
      "lines with the next block of a kind in place of the one before",
      [
        "［＃ここから２字下げ］",
        "あ",
        "［＃ここから４字下げ］",
        "い",
        "［＃ここで字下げ終わり］",
        "う",
      ],
      ["［＃２字下げ］あ", "［＃４字下げ］い", "う"],
    ],
    [
      "blocks of two kinds in each other",
      [
        "［＃ここから２字下げ］",
        "［＃ここから地から３字上げ］",
        "あ",
        "［＃ここで字上げ終わり］",
        "い",
      ].concat(["［＃ここで字下げ終わり］", "う"]),
      ["［＃２字下げ］［＃地から３字上げ］あ", "［＃２字下げ］い", "う"],
    ],
    [
      "nothing for a block that never ends, which still ends the one before",
      ["［＃ここから２字下げ］", "あ", "［＃ここから４字下げ］", "い"],
      ["［＃２字下げ］あ", "い"],
    ],
    [
      "lines that hang, also with more in the note",
      [
        "［＃ここから改行天付き、折り返して１字下げ］",
        "あ",
        "［＃ここから６字下げ、折り返して７字下げ、２１字詰め］",
      ].concat(["い", "［＃ここで字下げ終わり］"]),
      ["［＃改行天付き、折り返して１字下げ］あ", "［＃６字下げ、折り返して７字下げ］い"],
    ],
    [
      "none for a note that is broken in two, and the ones after it as they are",
      [
        "［＃ここから３字下げ、",
        "折り返して５字下げ］",
        "あ",
        "［＃ここから２字下げ］",
        "い",
      ].concat(["［＃ここで字下げ", "終わり］", "う", "［＃ここで２字下げ終わり］", "え"]),
      ["あ", "［＃２字下げ］い", "［＃２字下げ］う", "え"],
    ],
    [
      "nothing for a number that no book has",
      [`［＃ここから${"1".repeat(4)}字下げ］`, "あ", "［＃ここで字下げ終わり］"],
      ["あ"],
    ],
    [
      "a block on the line of its text",
      ["［＃ここから２字下げ］あ", "い［＃ここで字下げ終わり］", "う"],
      ["［＃ここから２字下げ］［＃２字下げ］あ", "う"],
    ],
    [
      "blocks that it does not know, not at all",
      ["［＃ここから横組み］", "あ", "［＃ここで横組み終わり］", "［＃ここから太字］", "い"],
      ["あ", "い"],
    ],
  ])("notes %s", (_name, lines, expected) => {
    expect(added(lines)).toEqual(expected);
  });

  it("leaves lines without text as they are", () => {
    const text = "［＃ここから２字下げ］\n\n　\n［＃改ページ］\nあ\n［＃ここで字下げ終わり］";
    expect(noteBlockLines(text)).toBe(text.replace("あ", "［＃２字下げ］あ"));
  });

  it("reads many blocks in a moment", () => {
    const text = "［＃ここから２字下げ］\nあ\n".repeat(50_000);
    expect(noteBlockLines(text).length).toBeLessThan(text.length * 2);
  }, 5_000);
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
    [
      "another picture has words for it",
      '一<img class="illustration" src="a.png" alt="図" />',
      '一<span class="picture" role="img" aria-label="picture" data-words="[picture]"></span>',
    ],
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

describe("characterBehind", () => {
  it.each([
    ["今日は雨", "雨"],
    ["今日は", ""],
    ["今日は</b></i>雨", "雨"],
    ["今日は<ruby>雨<rt>あめ</rt></ruby>", "雨"],
    ["<ruby>今日は<rp>（</rp><rt>こんにちは</rt><rp>）</rp></ruby>雨", "雨"],
    ["今日は<img src='a.png'>雨", "雨"],
    ["今日は<!-- a note -->雨", "雨"],
    ["今日は&#x3002;", "。"],
    ["今日は&amp;", "&"],
    ["今日は & 雨", " &"],
    ["今日は　<b> 雨</b>", " 雨"],
    ["<p>今日は </p><p>雨", " \n"],
    ["今日は&nbsp;<br>雨", " \n"],
    ["今日は ", " "],
    ["今日は𠮷", "𠮷"],
    ["今日は<br />雨", "\n"],
    ["今日は</p><p>雨", "\n"],
    ["<div>今日は</div>雨", "\n"],
    ["今日は<h4>雨</h4>", "\n"],
    ["今日は</b></li><li>雨", "\n"],
    ["今日は\n雨", "\n"],
  ])("in %s", (html, expected) => {
    expect(characterBehind(html, html.indexOf("は") + 1)).toBe(expected);
  });
});

describe("textOfLineBefore", () => {
  it.each([
    ["これ|は", "これ"],
    ["<b>これ</b>|は", "これ"],
    ["<ruby>点<rt>てん</rt></ruby>|は", "点"],
    ["<ruby>点<rp>（</rp><rt><span>てん</span></rt><rp>）</rp></ruby>|は", "点"],
    ["これ<br />|は", ""],
    ["<h4>これ</h4><p>|は", ""],
    ["「これ&gt;|は", "「これ>"],
  ])("in %s", (html, expected) => {
    expect(textOfLineBefore(html.replace("|", ""), html.indexOf("|"))).toBe(expected);
  });
});
