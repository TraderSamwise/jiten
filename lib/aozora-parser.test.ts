/**
 * Aozora Bunko parser tests.
 *
 * Tests conversion of Aozora markup to HTML with ruby/furigana annotations.
 * Also tests plain text handling and markup detection.
 */

import { describe, test, expect } from "vitest";
import {
  hasAozoraMarkup,
  noteBlockLines,
  parseAozoraToHtml,
  plainTextToHtml,
  shownLength,
  visibleTextLength,
} from "@tradersamwise/jiten-reader-core";

// ═══════════════════════════════════════════════════════════════════
// 1. RUBY ANNOTATIONS (FURIGANA)
// ═══════════════════════════════════════════════════════════════════

describe("Ruby annotations", () => {
  test("basic kanji with furigana: 漢字《かんじ》", () => {
    const html = parseAozoraToHtml("漢字《かんじ》");
    expect(html).toContain("<ruby>漢字<rt>かんじ</rt></ruby>");
  });

  test("explicit delimiter: ｜難読語《なんどくご》", () => {
    const html = parseAozoraToHtml("｜難読語《なんどくご》");
    expect(html).toContain("<ruby>難読語<rt>なんどくご</rt></ruby>");
  });

  test("explicit delimiter with half-width pipe: |難読語《なんどくご》", () => {
    const html = parseAozoraToHtml("|難読語《なんどくご》");
    expect(html).toContain("<ruby>難読語<rt>なんどくご</rt></ruby>");
  });

  test.each([
    ["a described character", "眼を※［＃「目＋爭」、第3水準1-88-85］《みは》って", "睜", "みは"],
    ["one after a kanji", "と躊※［＃「足へん＋厨」］《ちゅうちょ》する", "躊※", "ちゅうちょ"],
    ["two of them", "と※［＃「口＋它」］※［＃「口＋它」］《たた》と", "※※", "たた"],
    ["a repeated kanji", "と人々《ひとびと》は", "人々", "ひとびと"],
    ["a kanji outside the basic plane", "と𠮟《しか》る", "𠮟", "しか"],
  ])("a reading on %s, with no delimiter", (_name, text, base, reading) => {
    const html = parseAozoraToHtml(text);
    expect(html).toContain(`<ruby>${base}<rt>${reading}</rt></ruby>`);
    expect(html).not.toMatch(/[《》［］]/);
    expect(visibleTextLength(html)).toBe(shownLength(text, "aozora"));
  });

  test("brackets after anything but kanji are not a reading", () => {
    const text = "彼は《スキル》を使う。《源氏物語》※《注意》ＨＰ《１００》〇《火球》";
    expect(parseAozoraToHtml(text)).toBe(`<p>${text}</p>`);
  });

  test("multiple rubies in one line", () => {
    const html = parseAozoraToHtml("私《わたし》は猫《ねこ》である");
    expect(html).toContain("<ruby>私<rt>わたし</rt></ruby>");
    expect(html).toContain("<ruby>猫<rt>ねこ</rt></ruby>");
    expect(html).toContain("は");
    expect(html).toContain("である");
  });

  test("longer kanji compound: 紫陽花《あじさい》", () => {
    const html = parseAozoraToHtml("紫陽花《あじさい》");
    expect(html).toContain("<ruby>紫陽花<rt>あじさい</rt></ruby>");
  });

  test("single kanji: 道《みち》", () => {
    const html = parseAozoraToHtml("道《みち》");
    expect(html).toContain("<ruby>道<rt>みち</rt></ruby>");
  });

  test("ruby with katakana reading: 珈琲《コーヒー》", () => {
    const html = parseAozoraToHtml("珈琲《コーヒー》");
    expect(html).toContain("<ruby>珈琲<rt>コーヒー</rt></ruby>");
  });

  test("explicit delimiter for mixed kanji-kana: ｜お母さん《おかあさん》", () => {
    const html = parseAozoraToHtml("｜お母さん《おかあさん》");
    expect(html).toContain("<ruby>お母さん<rt>おかあさん</rt></ruby>");
  });
});

// ═══════════════════════════════════════════════════════════════════
// 2. EMPHASIS (BOUTEN)
// ═══════════════════════════════════════════════════════════════════

describe("Emphasis dots (bouten)", () => {
  const dots = (word: string) => `<em class="bouten">${word}</em>`;

  test("a note puts dots on the word before it, which is shown once", () => {
    expect(parseAozoraToHtml("これは重要［＃「重要」に傍点］な事だ")).toBe(
      `<p>これは${dots("重要")}な事だ</p>`,
    );
  });

  test("multiple bouten in one text", () => {
    expect(
      parseAozoraToHtml("絶対［＃「絶対」に傍点］に必要<［＃「必要<」に傍点］です、絶対に"),
    ).toBe(`<p>${dots("絶対")}に${dots("必要&lt;")}です、絶対に</p>`);
  });

  test("a note that quotes a described character puts dots on it, and is not shown", () => {
    const gaiji = "※［＃「目＋爭」、第3水準1-88-85］";
    expect(parseAozoraToHtml(`眼を${gaiji}る［＃「${gaiji}る」に傍点］と`)).toBe(
      `<p>眼を${dots("睜る")}と</p>`,
    );
    expect(parseAozoraToHtml(`山${gaiji}［＃「${gaiji}」に「（節）」の注記］。`)).toBe(
      "<p>山睜。</p>",
    );
  });

  test.each([
    ["text in brackets", "［第一章］［＃「［第一章］」は中見出し］あ", "［第一章］あ"],
    ["a gaiji", "石［＃「※［＃「石」、U+25954］」に傍点］あ", "石あ"],
    ["an opening bracket", "［中略［＃「［中略」はママ］本文です。］終", "［中略本文です。］終"],
    ["a bracket, not in quotes", "あ［＃［はママ］い［う］え", "あい［う］え"],
  ])("a note that quotes %s is not shown, and what follows is", (_name, text, shown) => {
    expect(parseAozoraToHtml(text)).toBe(`<p>${shown}</p>`);
  });

  /** The tail of a note on the page is a small fault, and text of the book gone is not. */
  test.each([
    [
      "［中略［＃「［中略」はママ］本文です。後略］［＃「後略］」はママ］終わり",
      "［中略本文です。後略］」はママ］終わり",
    ],
    [
      "［七月［＃「［七月」は底本では「七月」］に山へ行った。八月］［＃「八月］」は底本では「八月」］。",
      "［七月に山へ行った。八月］」は底本では「八月」］。",
    ],
    ["［「あ」と言う［＃「［「あ」と」はママ］本文。］終わり", "［「あ」と言う本文。］終わり"],
    ["［［あ［＃「［［あ」はママ］本文］］終わり", "［［あ本文］］終わり"],
    ["［＃行頭の「はママ］はい」と［＃「え」はママ］終わり", "はい」と終わり"],
  ])("a note takes no text with it: %s", (text, shown) => {
    expect(parseAozoraToHtml(text)).toBe(`<p>${shown}</p>`);
  });

  test.each(["に傍点", "に白丸傍点", "の左にばつ傍点", "に傍線", "の左に波線"])(
    "a note with its word elsewhere adds nothing: %s",
    (kind) => {
      expect(parseAozoraToHtml(`［＃「重要」${kind}］な事だ`)).toBe("<p>な事だ</p>");
      expect(parseAozoraToHtml(`重要な［＃「重要」${kind}］事だ`)).toBe("<p>重要な事だ</p>");
    },
  );

  test.each(
    ["", "白ゴマ", "丸", "白丸", "黒三角", "白三角", "二重丸", "蛇の目", "ばつ"].flatMap((kind) => [
      `に${kind}傍点`,
      `の左に${kind}傍点`,
    ]),
  )("every kind is shown as the one dot: %s", (kind) => {
    expect(parseAozoraToHtml(`犬［＃「犬」${kind}］と`)).toBe(`<p>${dots("犬")}と</p>`);
  });

  test.each(["傍線", "二重傍線", "鎖線", "破線", "波線"])("a side line is one: %s", (kind) => {
    const line = (name: string) => `<p><em class="${name}">犬</em>と</p>`;
    expect(parseAozoraToHtml(`犬［＃「犬」に${kind}］と`)).toBe(line("underline_solid"));
    expect(parseAozoraToHtml(`犬［＃「犬」の左に${kind}］と`)).toBe(line("overline_solid"));
  });

  test("a note with a reading in it leaves no half of a ruby tag", () => {
    expect(parseAozoraToHtml("｜私［＃「あ《い》」に傍点］と漢字")).toBe("<p>｜私と漢字</p>");
    expect(parseAozoraToHtml("｜私あ《い》［＃「あ《い》」に傍点］と")).toBe(
      "<p><ruby>私あ<rt>い</rt></ruby>と</p>",
    );
    expect(parseAozoraToHtml("漢《かん》は［＃「ん》は」に傍点］と")).toBe(
      "<p><ruby>漢<rt>かん</rt></ruby>はと</p>",
    );
  });
});

// ═══════════════════════════════════════════════════════════════════
// 3. INDENT ANNOTATIONS
// ═══════════════════════════════════════════════════════════════════

describe("Indent annotations", () => {
  test.each(["3", "３"])("indent of %s characters, on every line of the paragraph", (n) => {
    expect(parseAozoraToHtml(`［＃${n}字下げ］インデントされたテキスト`)).toBe(
      '<p><span style="display: block; margin-inline-start: min(3em, 50%)">' +
        "インデントされたテキスト</p>",
    );
  });

  test.each([
    ["［＃３字下げ、折り返して５字下げ］犬", "min(5em, 50%); text-indent: max(-2em, -50%)"],
    ["［＃改行天付き、折り返して１字下げ］犬", "min(1em, 50%); text-indent: max(-1em, -50%)"],
    ["［＃９字下げ、折り返して２字下げ］犬", "min(2em, 50%); text-indent: min(7em, 25%)"],
  ])("the first line of a paragraph can have its own indent: %s", (text, style) => {
    expect(parseAozoraToHtml(text)).toBe(
      `<p><span style="display: block; margin-inline-start: ${style}">犬</p>`,
    );
  });

  test("dots on the space a line begins with stay in an indented block", () => {
    const text = "［＃ここから２字下げ］\n　犬［＃「　犬」に傍点］\n［＃ここで字下げ終わり］";
    expect(parseAozoraToHtml(noteBlockLines(text))).toContain('<em class="bouten">　犬</em>');
  });

  describe("a line that is all a heading", () => {
    const parts = (text: string) => parseAozoraToHtml(noteBlockLines(text), { strip: false });

    test.each([
      ["大", "o-midashi"],
      ["中", "naka-midashi"],
      ["小", "ko-midashi"],
    ])("has the class of a download's: %s", (size, name) => {
      const heading = `<p class="${name}">第一章</p>`;
      expect(parts(`第一章［＃「第一章」は${size}見出し］`)).toBe(heading);
      expect(parts(`［＃${size}見出し］第一章［＃${size}見出し終わり］`)).toBe(heading);
      expect(
        parts(`［＃ここから${size}見出し］\n第一章\n［＃ここで${size}見出し終わり］\n犬。`),
      ).toBe(`<p></p>${heading}<p></p><p>犬。</p>`);
    });

    test("also with an indent, a reading and dots", () => {
      const html = parts(
        "［＃３字下げ］山猫《やまねこ》の巣［＃「巣」に傍点］［＃「山猫の巣」は中見出し］",
      );
      expect(html).toMatch(/^<p class="naka-midashi"><span style="display: block; margin/);
      expect(html).toContain("<ruby>山猫<rt>やまねこ</rt></ruby>の<em");
    });

    test.each([
      ["大", "1.71em"],
      ["中", "2em"],
      ["小", "2.41em"],
    ])("is indented by characters of the text, whatever its own size: %s", (size, indent) => {
      expect(parts(`［＃２字下げ］犬［＃「犬」は${size}見出し］`)).toContain(`min(${indent}, 50%)`);
      expect(parts(`［＃地から２字上げ］犬［＃「犬」は${size}見出し］`)).toContain(
        `margin-inline-end: min(${indent}, 50%)`,
      );
    });

    test.each([
      ["a heading that is a part of its line", "註［＃「註」は大見出し］（本文が続く。）"],
      ["one in the line, 窓見出し", "註［＃「註」は窓大見出し］"],
      ["one that goes on, 同行見出し", "［＃同行中見出し］一［＃同行中見出し終わり］本文。"],
      ["a line without text", "　［＃大見出し］［＃大見出し終わり］"],
      ["a heading over lines that never ends", "［＃ここから大見出し］\n犬。\n猫。"],
      ["a note whose words are not there", "犬［＃「猫」は大見出し］"],
    ])("but not %s", (_name, text) => {
      expect(parts(text)).not.toContain("class=");
    });

    test("is read in a moment with many notes", () => {
      expect(parts("［＃大見出し］犬［＃大見出し終わり］".repeat(20_000))).not.toContain("class=");
    }, 5_000);
  });

  test("a note inside a line does not break it", () => {
    expect(parseAozoraToHtml("前［＃３字下げ］後")).toBe(
      '<p>前<span style="margin-inline-start: min(3em, 50%)">後</p>',
    );
  });

  test("an indent is not closed by the end of one before it", () => {
    expect(parseAozoraToHtml("［＃字下げ終わり］［＃３字下げ］犬")).toBe(
      '<p></span><span style="display: block; margin-inline-start: min(3em, 50%)">犬</p>',
    );
  });

  test("an indent takes the space with it that the line begins with", () => {
    expect(parseAozoraToHtml("　［＃３字下げ］犬", { strip: false })).toBe(
      '<p><span style="display: block; margin-inline-start: min(3em, 50%)">　犬</p>',
    );
  });

  test.each([
    ["［＃地付き］終", "0"],
    ["［＃地から２字上げ］終", "2"],
    ["犬。［＃地から２字上げ］終", "2"],
    [`［＃地から${"９".repeat(40)}字上げ］終`, "9".repeat(40)],
  ])("text at the end of a line, with room for at most half of it: %s", (text, room) => {
    const [before, after] = text.split(/［.*］/);
    expect(parseAozoraToHtml(text)).toBe(
      `<p>${before}<span style="display: block; text-align: end; ` +
        `margin-inline-end: min(${room}em, 50%)">${after}</p>`,
    );
  });

  test("text at the end of a line has the space with it that it begins with", () => {
    expect(parseAozoraToHtml("　［＃地付き］終", { strip: false })).toBe(
      '<p><span style="display: block; text-align: end; ' +
        'margin-inline-end: min(0em, 50%)">　終</p>',
    );
  });

  test("many notes on one line are read in a moment", () => {
    const notes = "［＃３字下げ］［＃地付き］".repeat(5_000);
    expect(parseAozoraToHtml(notes)).toContain("<span");
  }, 5_000);

  test("indent end marker", () => {
    const html = parseAozoraToHtml("テキスト［＃字下げ終わり］");
    expect(html).toContain("</span>");
  });
});

// ═══════════════════════════════════════════════════════════════════
// 4. PAGE BREAKS
// ═══════════════════════════════════════════════════════════════════

describe("Page breaks", () => {
  test("full-width page break marker", () => {
    const html = parseAozoraToHtml("前のページ\n\n［＃改ページ］\n\n次のページ");
    expect(html).toContain('<div class="page-break"></div>');
    expect(html).toContain("前のページ");
    expect(html).toContain("次のページ");
  });

  test("a page break keeps the text of its line", () => {
    expect(parseAozoraToHtml("前の文。［＃改ページ］　次の文")).toBe(
      '<p>前の文。</p><div class="page-break"></div><p>　次の文</p>',
    );
  });

  test("half-width page break marker", () => {
    const html = parseAozoraToHtml("[#改ページ]");
    expect(html).toContain('<div class="page-break"></div>');
  });
});

// ═══════════════════════════════════════════════════════════════════
// 5. HEADER/FOOTER STRIPPING
// ═══════════════════════════════════════════════════════════════════

describe("Header and footer stripping", () => {
  test("strips Aozora header between separators", () => {
    const text = [
      "タイトル",
      "著者名",
      "-------------------------------------------------------",
      "【テキスト中に現れる記号について】",
      "《》：ルビ",
      "-------------------------------------------------------",
      "本文がここから始まる",
    ].join("\n");
    const html = parseAozoraToHtml(text);
    expect(html).not.toContain("テキスト中に現れる記号について");
    expect(html).toContain("本文がここから始まる");
  });

  test("strips bibliographic footer", () => {
    const text = "本文テキスト\n\n底本：「何かの本」出版社、2000年";
    const html = parseAozoraToHtml(text);
    expect(html).toContain("本文テキスト");
    expect(html).not.toContain("底本：");
  });

  test("keeps all of a text that is not from Aozora", () => {
    const rule = "-".repeat(60);
    const text = [
      "第一場《だいいちば》",
      rule,
      "第二場",
      rule,
      "第三場",
      "底本：という語がある。",
      "",
      "この底本：は続く。",
      "",
      "終わり",
    ].join("\n");
    const html = parseAozoraToHtml(text);
    for (const line of ["第二場", "第三場", "という語がある。", "は続く。", "終わり"]) {
      expect(html).toContain(line);
    }
    expect(html).toContain("<ruby>第一場<rt>だいいちば</rt></ruby>");
  });

  test("text without header/footer is preserved", () => {
    const text = "普通のテキストです。";
    const html = parseAozoraToHtml(text);
    expect(html).toContain("普通のテキストです。");
  });
});

// ═══════════════════════════════════════════════════════════════════
// 6. PARAGRAPH HANDLING
// ═══════════════════════════════════════════════════════════════════

describe("Paragraph handling", () => {
  test("wraps text in <p> tags", () => {
    const html = parseAozoraToHtml("テスト文章です。");
    expect(html).toContain("<p>");
    expect(html).toContain("</p>");
  });

  test("blank lines create separate paragraphs", () => {
    const html = parseAozoraToHtml("第一段落\n\n第二段落");
    const pCount = (html.match(/<p>/g) || []).length;
    expect(pCount).toBe(2);
  });

  test("consecutive lines are separate paragraphs", () => {
    const html = parseAozoraToHtml("一行目\n二行目");
    const pCount = (html.match(/<p>/g) || []).length;
    expect(pCount).toBe(2);
    expect(html).toContain("<p>一行目</p>");
    expect(html).toContain("<p>二行目</p>");
  });

  test("blank lines only do not produce empty paragraphs", () => {
    const html = parseAozoraToHtml("\n\n\n\n");
    expect(html).not.toContain("<p>");
  });
});

// ═══════════════════════════════════════════════════════════════════
// 7. HEADING AND UNKNOWN ANNOTATION STRIPPING
// ═══════════════════════════════════════════════════════════════════

describe("Annotation stripping", () => {
  test("heading annotations are removed", () => {
    const html = parseAozoraToHtml("タイトル［＃「タイトル」は大見出し］");
    expect(html).not.toContain("見出し");
    expect(html).toContain("タイトル");
  });

  test("unknown annotations are stripped", () => {
    const html = parseAozoraToHtml("テキスト［＃太字終わり］続き");
    expect(html).not.toContain("［＃");
    expect(html).not.toContain("太字終わり");
    expect(html).toContain("テキスト");
    expect(html).toContain("続き");
  });
});

// ═══════════════════════════════════════════════════════════════════
// 8. CRLF HANDLING
// ═══════════════════════════════════════════════════════════════════

describe("Line ending handling", () => {
  test("handles CRLF line endings", () => {
    const html = parseAozoraToHtml("一行目\r\n\r\n二行目");
    const pCount = (html.match(/<p>/g) || []).length;
    expect(pCount).toBe(2);
  });

  test("handles LF line endings", () => {
    const html = parseAozoraToHtml("一行目\n\n二行目");
    const pCount = (html.match(/<p>/g) || []).length;
    expect(pCount).toBe(2);
  });
});

// ═══════════════════════════════════════════════════════════════════
// 9. PLAIN TEXT CONVERSION
// ═══════════════════════════════════════════════════════════════════

describe("plainTextToHtml", () => {
  test("wraps paragraphs in <p> tags", () => {
    const html = plainTextToHtml("段落一\n\n段落二");
    expect(html).toContain("<p>段落一</p>");
    expect(html).toContain("<p>段落二</p>");
  });

  test("each line becomes its own paragraph", () => {
    const html = plainTextToHtml("一行目\n二行目");
    expect(html).toContain("<p>一行目</p>");
    expect(html).toContain("<p>二行目</p>");
  });

  test("filters out empty paragraphs", () => {
    const html = plainTextToHtml("テキスト\n\n\n\n他のテキスト");
    expect(html).not.toContain("<p></p>");
  });

  test("handles single paragraph", () => {
    const html = plainTextToHtml("単一の段落です。");
    expect(html).toBe("<p>単一の段落です。</p>");
  });

  test("handles empty input", () => {
    const html = plainTextToHtml("");
    expect(html).toBe("");
  });
});

// ═══════════════════════════════════════════════════════════════════
// 10. MARKUP DETECTION
// ═══════════════════════════════════════════════════════════════════

describe("hasAozoraMarkup", () => {
  test("detects ruby annotations", () => {
    expect(hasAozoraMarkup("漢字《かんじ》")).toBe(true);
  });

  test("detects annotation markers", () => {
    expect(hasAozoraMarkup("テキスト［＃改ページ］")).toBe(true);
  });

  test("plain text returns false", () => {
    expect(hasAozoraMarkup("普通のテキストです。")).toBe(false);
  });

  test("English text returns false", () => {
    expect(hasAozoraMarkup("Hello world")).toBe(false);
  });

  test("empty string returns false", () => {
    expect(hasAozoraMarkup("")).toBe(false);
  });
});

// ═══════════════════════════════════════════════════════════════════
// 11. REALISTIC AOZORA TEXT
// ═══════════════════════════════════════════════════════════════════

describe("Realistic Aozora text", () => {
  test("parses a passage from Natsume Soseki style", () => {
    const text = [
      "吾輩《わがはい》は猫《ねこ》である。名前《なまえ》はまだ無《な》い。",
      "",
      "どこで生《う》まれたかとんと見当《けんとう》がつかぬ。",
    ].join("\n");

    const html = parseAozoraToHtml(text);
    expect(html).toContain("<ruby>吾輩<rt>わがはい</rt></ruby>");
    expect(html).toContain("<ruby>猫<rt>ねこ</rt></ruby>");
    expect(html).toContain("<ruby>名前<rt>なまえ</rt></ruby>");
    expect(html).toContain("<ruby>無<rt>な</rt></ruby>");
    expect(html).toContain("<ruby>生<rt>う</rt></ruby>");
    expect(html).toContain("<ruby>見当<rt>けんとう</rt></ruby>");
    expect(html).toContain("は");
    expect(html).toContain("である。");

    // Should be two paragraphs
    const pCount = (html.match(/<p>/g) || []).length;
    expect(pCount).toBe(2);
  });

  test("parses mixed markup correctly", () => {
    const text = "｜彼女《かのじょ》は静か［＃「静か」に傍点］に微笑《ほほえ》んだ。";
    const html = parseAozoraToHtml(text);
    expect(html).toContain("<ruby>彼女<rt>かのじょ</rt></ruby>");
    expect(html).toContain('<em class="bouten">静か</em>');
    expect(html).toContain("<ruby>微笑<rt>ほほえ</rt></ruby>");
  });

  test("full document with header, body, footer", () => {
    const text = [
      "吾輩は猫である",
      "夏目漱石",
      "-------------------------------------------------------",
      "【テキスト中に現れる記号について】",
      "《》：ルビ",
      "-------------------------------------------------------",
      "",
      "吾輩《わがはい》は猫《ねこ》である。",
      "",
      "名前《なまえ》はまだ無い。",
      "",
      "底本：「吾輩は猫である」岩波書店",
    ].join("\n");

    const html = parseAozoraToHtml(text);

    // Header should be stripped
    expect(html).not.toContain("テキスト中に現れる記号について");
    // Footer should be stripped
    expect(html).not.toContain("底本：");
    // Body should be preserved with ruby
    expect(html).toContain("<ruby>吾輩<rt>わがはい</rt></ruby>");
    expect(html).toContain("<ruby>猫<rt>ねこ</rt></ruby>");
    expect(html).toContain("<ruby>名前<rt>なまえ</rt></ruby>");
  });
});

describe("hasAozoraMarkup", () => {
  test.each([
    ["駅《えき》", true],
    ["《》《", false],
    ["《》》", false],
    ["《\n》", true],
    ["《》と《a》", true],
    ["》《", false],
    ["《《a", false],
    ["［＃改ページ］", true],
    ["［#", false],
  ])("%j: %s", (text, has) => expect(hasAozoraMarkup(text)).toBe(has));

  test("does not go through the text again for each 《 that never ends", () => {
    const start = performance.now();
    expect(hasAozoraMarkup("彼は《言った。\n".repeat(200_000))).toBe(false);
    expect(performance.now() - start).toBeLessThan(1000);
  });
});
