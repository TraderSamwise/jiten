import { describe, expect, test, vi } from "vitest";
import { STARTER_BOOK_CONTENT } from "../../../lib/starter-book-content";
import { bookTextToHtml } from "./aozora-parser";
import { hasReadings, readLine, textOf, type TextFormat } from "./book-notation";
import { lengthBeforeBars, placeNow } from "./former-places";
import {
  parseBookContent,
  parseStoredBook,
  sliceContent,
  visibleTextLength,
  type BookFormat,
} from "./reader-model";

const TEXTS: [string, TextFormat, string][] = [
  ["indented lines", "plain", "　　一\n\n　犬と猫。\n  \n    鳥 と魚　\n　\n　　　　虫。  \n終"],
  ["one long indent", "plain", `犬\n${"　".repeat(30)}猫\n終`],
  [
    "ruby notation",
    "aozora",
    "［＃５字下げ］一［＃「一」は中見出し］\n\n　坐《すわ》って｜山猫《やまねこ》と\n" +
      "　　｜お母《かあ》さん　\n｜右《みぎ》\n　犬《いぬ》　\n　　左《ひだり》",
  ],
  [
    "lines of only an indent and a note",
    "aozora",
    "　［＃ここから］\n　　［＃改行］\n犬《いぬ》\n　　［＃図］\n　　［＃「図」は太字］　猫",
  ],
  [
    "bars that mark no word",
    "aozora",
    "犬|猫と｜山猫《やまねこ》\n　|A|B|\n｜東｜西《にし》|南［＃「南」に傍点］|北《きた》|",
  ],
  [
    "brackets that are no reading",
    "aozora",
    "彼は《技》を使い、《》と〇《火》と《終\n《題》\n　※《注》と｜《力》。［＃終わらない",
  ],
  [
    "a page break in a line of text",
    "aozora",
    "犬。［＃改ページ］猫。\n　[#改ページ]\n終［＃改ページ］",
  ],
  [
    "notes on the layout",
    "aozora",
    "　［＃2字下げ］犬と猫［＃「犬と猫」に傍点］。［＃地付き］終\n" +
      "［＃2字下げ］［＃地から3字上げ］鳥の巣［＃「鳥の巣」の左に傍線］　\n［＃地付き］\n虫",
  ],
  [
    "text from a web page",
    "marked",
    "技能《鑑定》で｜山猫《やまねこ》を《見》た。\n　|犬《いぬ》［＃「犬」に傍点］\n｜《力》と｜右《みぎ》　",
  ],
];

describe("an imported text with blocks", () => {
  const text =
    "　犬と猫。\n［＃ここから２字下げ］\n　｜山猫《やまねこ》が、\n鳥［＃「鳥」に傍点］を\n\n" +
    "［＃ここから１字下げ、折り返して３字下げ］\n見た。\n［＃ここで字下げ終わり］\n終わり。\n";
  const plain = text.replace(/［＃ここ[^］]*］/g, "");
  const model = parseStoredBook("import", text);

  test("has their layout on each line", () => {
    const html = bookTextToHtml(model.rawText, "aozora");
    expect(html.match(/margin-inline-start: min\(2em, 50%\)/g)).toHaveLength(2);
    expect(html.match(/min\(3em, 50%\); text-indent: max\(-2em, -50%\)">見た/g)).toHaveLength(1);
    expect(html).toContain("<p>終わり。</p>");
  });

  test("is counted, and has its old places, as without them", () => {
    const without = parseStoredBook("import", plain);
    expect(model.totalChars).toBe(without.totalChars);
    for (const totalChars of [model.totalChars + 5, model.totalChars - 2, model.totalChars])
      for (let charOffset = 0; charOffset <= totalChars; charOffset++)
        expect(placeNow(model, "import", text, { charOffset, totalChars }, 4)).toBe(
          placeNow(without, "import", plain, { charOffset, totalChars }, 4),
        );
  });
});

/** Bits of notation in every order, whole and broken. The same ones each time. */
test("text of any kind is counted as the page counts it, wherever it is cut", () => {
  const BITS = [..."犬あ《》｜|［＃］※　\n「。」<&;"].concat(
    [
      "《いぬ》",
      "※［＃「x」］",
      "※［＃「石」、U+25954］",
      "［＃「［あ］」は見出し］",
      "「［」",
      "［＃「あ」に傍点］",
      "［＃改ページ］",
      "［＃3字下げ］",
    ],
    ["［＃字下げ終わり］", "[#改ページ]", "\0", "𠮟", "&amp;", "<b>"],
  );
  let seed = 1;
  const random = (below: number) => (seed = (seed * 48271) % 2147483647) % below;
  for (let i = 0; i < 3000; i++) {
    const text = Array.from({ length: 2 + random(14) }, () => BITS[random(BITS.length)]).join("");
    const format = (["aozora", "marked", "plain"] as const)[i % 3];
    const model = parseBookContent(text, format);
    const at = random(model.totalChars + 1);
    const longest = [0, 1, 3, 1000][random(4)];
    const slice = sliceContent(model, at, 2 + random(6), longest);
    const shown = (part: string) => visibleTextLength(bookTextToHtml(part, format));
    expect(shown(text), `${format}: ${text}`).toBe(model.totalChars);
    expect(shown(slice.text), `${format} at ${at}: ${text}`).toBe(slice.endChar - slice.charOffset);
    expect(slice.charOffset).toBeLessThanOrEqual(at);
    const next = sliceContent(model, slice.endChar, 2, longest);
    expect(next.charOffset, `${format} from ${at} on: ${text}`).toBe(slice.endChar);
  }
});

/** What a note takes with it is missing on the page and in the count alike. */
test("no note takes text with it, whatever it quotes of the text before it", () => {
  const BITS = ["あ", "本文", "。", "［", "］", "「", "」", "［え］", "※［＃「石」、U+25954］"];
  const ENDS = [
    "はママ］",
    "に傍点］",
    "は底本では「う」］",
    "は底本では「う］」］",
    "は中見出し］",
  ];
  let seed = 1;
  const random = (below: number) => (seed = (seed * 48271) % 2147483647) % below;
  for (let i = 0; i < 5000; i++) {
    let text = "";
    let expected = "";
    let hasLoneMark = false;
    for (let part = 0; part < 3; part++) {
      const bits = Array.from({ length: 1 + random(4) }, () => BITS[random(BITS.length)]);
      const quoted = bits.slice(random(bits.length));
      const end = ENDS[random(ENDS.length)];
      text += `${bits.join("")}［＃「${quoted.join("")}」${end}`;
      expected += bits.join("").replace(/※［.*?］/g, "𥥔");
      hasLoneMark ||= end.includes("う］") || quoted.some((bit) => /^[［］「」]$/.test(bit));
    }
    const shown = textOf(readLine(text, "aozora"));
    if (!hasLoneMark) expect(shown, text).toBe(expected);
    let found = 0;
    for (const unit of shown) if (expected.startsWith(unit, found)) found += unit.length;
    expect(found, `${text} shows ${shown}`).toBe(expected.length);
  }
});

test("a long run of kanji is read in one go", () => {
  const model = parseBookContent(`猫《ねこ》${"鳥".repeat(200_000)}`, "aozora");
  expect(model.totalChars).toBe(200_001);
}, 5_000);

/** Up to what length a paragraph or sentence is kept whole: none, some of these, and all. */
const CASES = [0, 5, undefined].flatMap((longest) =>
  TEXTS.map(([name, format, text]) => ({ name, format, text, longest })),
);

/** A blank slice is no part of the page either, so none is smaller than two characters here. */
describe.each(CASES)("a slice of $name, whole up to $longest", ({ format, text, longest }) => {
  const model = parseBookContent(text, format);
  const toHtml = (part: string) => bookTextToHtml(part, format);

  test("holds as many characters on the page as it says, wherever it is cut", () => {
    for (let start = 0; start < model.totalChars; start++) {
      for (let budget = 2; start + budget <= model.totalChars; budget++) {
        const slice = sliceContent(model, start, budget, longest);
        expect(visibleTextLength(toHtml(slice.text)), `${start}+${budget}: ${slice.text}`).toBe(
          slice.endChar - slice.charOffset,
        );
      }
    }
  });

  test("is counted as the page counts it", () => {
    expect(model.totalChars).toBe(visibleTextLength(toHtml(text)));
  });

  test("holds what was asked for, and starts and ends no nearer", () => {
    for (let start = 0; start < model.totalChars; start++) {
      const slice = sliceContent(model, start, 2, longest);
      expect(slice.charOffset).toBeLessThanOrEqual(start);
      expect(slice.endChar).toBeGreaterThanOrEqual(Math.min(start + 2, model.totalChars));
    }
  });

  test("goes on where the one before it ended, whatever their size", () => {
    for (let budget = 2; budget <= model.totalChars; budget++) {
      let read = "";
      for (let at = 0; at < model.totalChars; ) {
        const slice = sliceContent(model, at, budget, longest);
        expect(slice.charOffset, `the slice at ${at} starts there`).toBe(at);
        expect(slice.endChar, `the slice at ${at} gets further`).toBeGreaterThan(at);
        read += slice.text;
        at = slice.endChar;
      }
      expect(toHtml(read).replace(/<\/?p>/g, "")).toBe(toHtml(text).replace(/<\/?p>/g, ""));
    }
  });
});

test.each([
  ["a reading that opens a line with a blank end", "犬\n《か》　\n猫", 1],
  ["a note between a bar and its reading", "山｜外※［＃「x」］《が》あ", 1],
  ["two bars before one reading", "犬\n｜犬｜《か》　\n猫", 2],
])("a cut at %s is found", (_name, text, place) => {
  const model = parseBookContent(text, "aozora");
  for (const budget of [1, 400]) {
    const slice = sliceContent(model, place, budget, 0);
    expect(slice.charOffset).toBeLessThanOrEqual(place);
    expect(slice.endChar).toBeGreaterThan(place);
  }
});

test("a described character stays with its reading, whichever side of it is cut", () => {
  const model = parseBookContent("山｜外※［＃「x」］《が》あい", "aozora");
  expect(sliceContent(model, 0, 3, 0)).toMatchObject({ charOffset: 0, endChar: 3 });
  expect(sliceContent(model, 3, 1, 0)).toMatchObject({ charOffset: 3, endChar: 4, text: "あ" });
});

test("a gaiji of two units is never cut in half", () => {
  const gaiji = "※［＃「石」、U+25954］";
  const model = parseBookContent(`あ${gaiji}い`, "aozora");
  expect(sliceContent(model, 0, 2, 0)).toMatchObject({ text: `あ${gaiji}`, endChar: 3 });
  expect(sliceContent(model, 2, 2, 0)).toMatchObject({ text: `${gaiji}い`, charOffset: 1 });
});

test.each(["plain", "aozora"] as const)(
  "a kanji of two units is never cut in half, and still counts as two: %s",
  (format) => {
    const model = parseBookContent("あ𠮟るい", format);
    expect(model.totalChars).toBe(5);
    expect(sliceContent(model, 0, 2, 0)).toEqual({ text: "あ𠮟", charOffset: 0, endChar: 3 });
    expect(sliceContent(model, 2, 2, 0)).toEqual({ text: "𠮟る", charOffset: 1, endChar: 4 });
    expect(sliceContent(model, 3, 1, 0)).toEqual({ text: "る", charOffset: 3, endChar: 4 });
  },
);

test("a word keeps its emphasis note when the cut is between them", () => {
  const model = parseBookContent(
    "は※［＃「x」］《が》［＃「※」に傍点］とつうや［＃「つうや」に傍点］は",
    "aozora",
  );
  expect(sliceContent(model, 0, 2, 0).text).toBe("は※［＃「x」］《が》［＃「※」に傍点］");
  expect(sliceContent(model, 3, 3, 0).text).toBe("つうや［＃「つうや」に傍点］");
  expect(sliceContent(model, 6, 1, 0).text).toBe("は");
});

test("a word with dots that is cut in two is all there, without them", () => {
  const model = parseBookContent("あ動物園［＃「動物園」に傍点］い", "aozora");
  const [first, second] = [sliceContent(model, 0, 3, 0), sliceContent(model, 3, 2, 0)];
  expect(bookTextToHtml(first.text, "aozora")).toBe("<p>あ動物</p>");
  expect(bookTextToHtml(second.text, "aozora")).toBe("<p>園い</p>");
});

describe("an Aozora download without ruby", () => {
  const layout =
    '　<em class="sesame_dot">犬</em>と猫。<br />\r\n<div class="jisage_2">　鳥。</div>\r\n' +
    '<div class="chitsuki_1">終</div>\r\n';
  const withoutLayout = layout.replace(/<\/?(?:em|div)[^>]*>/g, "");
  const note = '<span class="notes">［＃改ページ］</span><br />\r\n';
  const header = `題<br />\r\n${"-".repeat(55)}<br />\r\n：ルビ<br />\r\n${"-".repeat(55)}<br />\r\n`;
  const html = ({ rawText, format }: ReturnType<typeof parseStoredBook>) =>
    bookTextToHtml(rawText, format as TextFormat);
  const text = (xhtml: string) => html(parseStoredBook("aozora", xhtml)).replace(/<[^>]*>/g, "");

  test("has its layout", () => {
    const shown = html(parseStoredBook("aozora", layout));
    expect(shown).toContain('<em class="bouten">犬</em>');
    expect(shown).toContain('margin-inline-start: min(2em, 50%)">　鳥。</p>');
    expect(shown).toContain('margin-inline-end: min(1em, 50%)">終</p>');
  });

  // What is taken off the start of a text moves every place in it.
  test.each([
    ["keeps the space it begins with", "", "　犬"],
    ["loses that space, as it always has, if it has notes", "", "犬", note],
    ["loses what Aozora puts before the text as well", header, "犬", note],
  ])("%s", (_name, before, start, after = "") => {
    const [now, then] = [layout, withoutLayout].map((part) => before + part + after);
    expect(text(now).startsWith(start)).toBe(true);
    expect(text(now)).toBe(text(then));
    expect(parseStoredBook("aozora", now).totalChars).toBe(
      parseStoredBook("aozora", then).totalChars,
    );
  });

  const gaiji = '<img src="a.png" alt="※(「目＋爭」、第3水準1-88-85)" class="gaiji" />';
  test.each([
    [
      "what is a reading",
      '<em class="sesame_dot">犬</em>《いぬ》と猫',
      "<ruby>犬<rt>いぬ</rt></ruby>と猫",
    ],
    ["a character, though not the length", `<em class="sesame_dot">${gaiji}※</em>です`, "睜※です"],
  ])("goes without where a note would change %s", (_name, xhtml, shown) => {
    expect(html(parseStoredBook("aozora", xhtml))).toBe(`<p>${shown}</p>`);
  });

  test("with blocks that do not close grows with its length alone", () => {
    const { rawText } = parseStoredBook(
      "aozora",
      '<div class="jisage_1">'.repeat(2_000) + "犬<br />\n".repeat(2_000),
    );
    expect(rawText.length).toBeLessThan(2_000 * 40);
  });

  test("has its old places where they would be without its layout", () => {
    const [now, then] = [layout, withoutLayout].map((part) => note + part.repeat(5));
    const model = parseStoredBook("aozora", now);
    for (const totalChars of [then.length, model.totalChars + 9, model.totalChars - 3])
      for (let charOffset = 0; charOffset < totalChars; charOffset++)
        expect(placeNow(model, "aozora", now, { charOffset, totalChars }, 5)).toBe(
          placeNow(parseStoredBook("aozora", then), "aozora", then, { charOffset, totalChars }, 5),
        );
  });
});

test.each([
  ["犬《いぬ》", "aozora", true],
  ["｜犬《いぬ》", "marked", true],
  ["犬［＃「犬」に傍点］と※［＃「石」、U+25954］", "aozora", false],
  ["彼は《技》を", "aozora", false],
  ["犬［＃「犬」に傍点］は《技》を", "aozora", false],
  ["犬《いぬ》", "marked", false],
  ["犬《いぬ》", "plain", false],
] as const)("%s, read as %s: has a reading %s", (text, format, has) => {
  expect(hasReadings(text, format)).toBe(has);
});

test("a group is one word however long", () => {
  const model = parseBookContent(`犬|${"鳥".repeat(500)}《とり》と猫`, "aozora");
  expect(sliceContent(model, 300, 100, 0)).toMatchObject({ charOffset: 1, endChar: 501 });
});

test("only the last of many bars belongs to the word", () => {
  const model = parseBookContent(`犬${"|鳥".repeat(500)}《とり》と猫`, "aozora");
  expect(model.totalChars).toBe(1002);
  expect(sliceContent(model, 300, 100, 0)).toMatchObject({ charOffset: 300, endChar: 400 });
  expect(sliceContent(model, 999, 1, 0).text).toBe("|鳥《とり》");
});

/** Hermes, which runs the app on a phone, gives the groups of `matchAll()` no names. */
test("readings are found without names for the groups", () => {
  const lines = TEXTS.flatMap(([, format, text]) =>
    text.split("\n").map((line) => ({ line, format })),
  );
  const read = () => lines.map(({ line, format }) => readLine(line, format));
  const pieces = read();
  expect(pieces.flat().some(({ reading }) => reading)).toBe(true);
  const matchAll = String.prototype.matchAll;
  const spy = vi.spyOn(String.prototype, "matchAll").mockImplementation(function* (
    this: string,
    pattern: RegExp,
  ) {
    for (const match of matchAll.call(this, pattern))
      yield Object.assign(match, { groups: undefined });
  } as typeof matchAll);
  const onPhone = read();
  spy.mockRestore();
  expect(onPhone).toEqual(pieces);
});

describe("a place that an earlier version saved", () => {
  /** Where it is now, if the slice of then began right there or `window` before it. */
  const now = (
    text: string,
    charOffset: number,
    totalChars: number,
    window = 0,
    source = "import",
  ) => placeNow(parseStoredBook(source, text), source, text, { charOffset, totalChars }, window);

  test.each([
    ["an indent, in an article", "article", "　｜山猫《やまねこ》がいた。\n終"],
    [
      "what looks like Aozora's header",
      "article",
      `題\n${"-".repeat(55)}\n：ルビ\n${"-".repeat(55)}\n《名》。`,
    ],
    ["lines of only a name in brackets", "import", "《第一話》\n《出会い》\n本文。"],
    ["such a line, in a chapter", "syosetu", "《第一話》\n本文。"],
  ])("a book that was never opened starts at its start, before %s", (_name, source, text) => {
    expect(now(text, 0, 0, 0, source)).toBe(0);
  });

  test.each([
    ["import", "坐《すわ》って｜山猫《やまねこ》と\n\n犬。右|堀田原《ほったはら》"],
    ["article", "　坐って｜山猫《やまねこ》と《犬》。\n｜右《みぎ》"],
  ])("on a phone that took no reading for one, in an %s", (source, text) => {
    const model = parseStoredBook(source, text);
    const written = text.replaceAll("\n", "");
    const places = [...written].map((_, place) => now(text, place, written.length, 0, source));
    const shown = text.replace(/[｜|](?=.+?《)|《[^》犬]+》|\n/g, "");
    expect(model.totalChars).toBe(shown.length);
    // Each character that the page shows has its place, and a reading that of its word's end.
    for (const [place, character] of [...written].entries())
      if (!/[｜|《》]/.test(character) && shown[places[place]] !== character)
        expect(written.slice(0, place)).toMatch(/《[^》]*$/);
    expect(places).toEqual([...places].sort((a, b) => a - b));
    expect(now(text, written.length, written.length, 0, source)).toBe(shown.length);
  });

  test("in the middle of a line, in a text whose tags were taken for markup then", () => {
    const text = "<ruby>犬<rt>いぬ</rt></ruby>が来た。<br />それから帰った。<br />猫";
    const then = { charOffset: "犬が来た。それから".length, totalChars: visibleTextLength(text) };
    const model = parseStoredBook("import", text);
    expect(placeNow(model, "import", text, then, 5)).toBe(text.indexOf("帰"));
  });

  test("at a line of only a name in brackets, which the slice of then began with", () => {
    // It counted nothing in the second line, and the page showed it.
    const text = "本文。\n《名》\n終わり。\n".repeat(20);
    expect(now(text, 7 * 4 + 3, 7 * 20)).toBe(10 * 4 + 3);
    expect(now(text, 7 * 4 + 3 + 2, 7 * 20, 2)).toBe(10 * 4 + 3 + 2);
  });

  test("in a long paragraph, which the slice of then took in whole", () => {
    const line = `${"彼は《技》を使う。".repeat(20)}\n`;
    // Two sentences into the third line; the page had shown the names in it.
    expect(now(line.repeat(5), 120 * 2 + 18, 120 * 5)).toBe(180 * 2 + 18);
  });

  describe("in an Aozora book with ruby, as before JTN-143, when its notes were shown", () => {
    const note = '<span class="notes">［＃改ページ］</span>';
    const line = `${note}<br /><ruby><rb>猫</rb><rp>（</rp><rt>ねこ</rt><rp>）</rp></ruby>と犬。`;
    const text = line.repeat(20);
    // The page counted the brackets around a reading, and still does.
    const [then, today] = ["［＃改ページ］猫（）と犬。".length, "猫（）と犬。".length];

    test.each([
      ["after the notes before it", then * 10 + 7 + 4, today * 10 + 4],
      ["in a note, which is gone", then * 10 + 3, today * 10],
      ["at the end", then * 20, today * 20],
    ])("%s", (_name, place, expected) => {
      expect(lengthBeforeBars("aozora", text)).toBe(then * 20);
      expect(now(text, place, then * 20, 0, "aozora")).toBe(expected);
      expect(now(text, place, 0, 0, "aozora")).toBe(expected);
      // As the page counted it since, which can differ a little from the count here.
      expect(now(text, expected, today * 20 + 1, 0, "aozora")).toBe(expected);
    });
  });

  test("in a download whose only notation is a gaiji, of which nothing was taken off", () => {
    const gaiji = '<img class="gaiji" alt="※(「石」、U+25954)" />';
    const text = `　一の番。<br />\n${`犬と${gaiji}。<br />\n`.repeat(20)}底本：「あ」<br />\n入力：い`;
    const model = parseStoredBook("aozora", text);
    // ※ was one character, and what is there now is two units.
    const [first, line] = ["　一の番。".length, "犬と※。".length];
    const then = first + line * 20 + "底本：「あ」入力：い".length;
    expect(model.rawText.startsWith("　一の番。")).toBe(true);
    expect(model.totalChars).toBe(then + 20);
    expect(now(text, first + line * 12, then, 0, "aozora")).toBe(first + (line + 1) * 12);
    expect(now(text, then, then, 0, "aozora")).toBe(then + 20);
  });

  test("in the count of then, which took part of a note in a note for text", () => {
    const line = "山※［＃「石」、U+25954］［＃「※［＃「石」、U+25954］」に傍点］だ。\n";
    // It counted 山※」に傍点］だ。, and today it is 山𥥔だ。 with a kanji of two units.
    expect(now(line.repeat(10), 9 * 5, 9 * 10)).toBe(5 * 5);
  });

  describe("without the bars before a reading, as before JTN-72", () => {
    // It counted 犬猫と山猫 / a|b / 鳥魚虫, 11 characters.
    const text = "犬|猫と｜山猫《やまねこ》\na|b\n鳥|魚｜虫《むし》";

    test.each([
      ["at the start of the text", 0, 0],
      ["inside the words up to the reading, as the slice began before the bar", 4, 0],
      ["after the reading", 5, 1],
      ["in a line with no reading", 9, 1],
      ["at the end", 11, 2],
    ])("%s", (_name, place, bars) => {
      expect(lengthBeforeBars("import", text)).toBe(11);
      expect(now(text, place, 11)).toBe(place + bars);
    });

    test("in the blank end of a line, where the slice began with the line", () => {
      const ends = "犬|猫《ねこ》|鳥|魚《さかな》　\n虫";
      expect([3, 4, 5].map((place) => now(ends, place, 6) - place)).toEqual([0, 0, 1]);
    });

    test("in a book without notation", () => {
      expect(lengthBeforeBars("import", "犬|猫|鳥")).toBe(5);
    });
  });

  describe("without the brackets that are no reading, as before JTN-141", () => {
    // It counted 彼はを使う。 for each line, and the page showed all twelve characters.
    const line = "彼は《技の名》を使う。\n";
    const text = line.repeat(50);

    test("after them, by what the page had counted since its slice began", () => {
      expect(now(text, 6 * 20, 6 * 50)).toBe(11 * 20);
      expect(now(text, 6 * 20 + 3, 6 * 50, 3)).toBe(11 * 20 + 3);
      expect(now(text, 6 * 20 + 7, 6 * 50, 7)).toBe(11 * 20 + 7);
    });

    test("in a chapter, where some of them were shown as a reading", () => {
      const chapter = "固有技能《鑑定》を使う。\n".repeat(50);
      // Four characters of the bracket are on the page now, and were not then.
      expect(now(chapter, 8 * 20 + 6, 8 * 50, 6, "syosetu")).toBe(12 * 20 + 10);
    });

    test("in an article that was taken for a file of Aozora's", () => {
      const article = "題《名》\n本文。\n底本：本の名";
      expect(now(article, 3, 4, 0, "article")).toBe(6);
    });
  });
});

describe("a part of a book", () => {
  const partsOf = (text: string, format: BookFormat, budget: number) => {
    const model = parseBookContent(text, format);
    const parts: string[] = [];
    for (let at = 0; at < model.totalChars; ) {
      const slice = sliceContent(model, at, budget);
      expect(slice.charOffset).toBe(at);
      parts.push(slice.text);
      at = slice.endChar;
    }
    return parts;
  };

  test("holds whole paragraphs of the starter book, however large the page", () => {
    const { rawText, format, totalChars } = parseStoredBook("import", STARTER_BOOK_CONTENT);
    for (const budget of [351, 516, 864, 990, 1590, 3018, 6903]) {
      const parts = partsOf(rawText, format, budget);
      expect(parts.length).toBeLessThanOrEqual(Math.ceil(totalChars / budget));
      expect(parts.join("")).toBe(rawText);
      for (const part of parts.slice(0, -1)) expect(part.at(-1)).toBe("\n");
    }
  });

  test("starts with a whole paragraph wherever the book is opened", () => {
    const model = parseStoredBook("import", STARTER_BOOK_CONTENT);
    for (let place = 1; place < model.totalChars; place += 7) {
      const { text, charOffset, endChar } = sliceContent(model, place, 516);
      expect(charOffset).toBeLessThanOrEqual(place);
      expect(endChar).toBeGreaterThanOrEqual(Math.min(place + 516, model.totalChars));
      // After a heading, whose note is not counted, it starts with the line break.
      const before = model.rawText.slice(0, model.rawText.indexOf(text));
      expect(before === "" || before.endsWith("\n") || text.startsWith("\n")).toBe(true);
    }
  });

  test("ends between sentences in a paragraph too long to be held whole", () => {
    const sentence = "「行くか？」と｜庄太郎《しょうたろう》が云った。［＃「云った。」に傍点］";
    const said = "「止せ。危い！！」と女が云った。";
    const parts = partsOf((sentence + said).repeat(600), "aozora", 500);
    expect(parts.length).toBeGreaterThan(5);
    for (const part of parts) {
      expect(part).toMatch(/^「(行くか|止せ|危い)|^危い/);
      expect(part).toMatch(/(云った。(［＃「云った。」に傍点］)?|止せ。)$/);
    }
  });

  test.each([
    ["runs of stops", "「行くか！？」と「止せ！！」と云う。", /^「行くか.*と云う。$/],
    ["other brackets", "“行くよ。”と彼は云う。", /^“.*と彼は云う。$/],
    ["nothing but talk", "「行くよと彼は云うのだ。」", /^「.*」$/],
    ["a note after each sentence", "彼が云う。［＃「云う。」に傍点］", /^彼.*傍点］$/],
    ["a stop inside a ruby group", "｜あ。い《あい》う。", /^｜あ.*う。$/],
  ])("ends where a sentence does in %s", (_what, sentence, whole) => {
    const parts = partsOf(sentence.repeat(1500), "aozora", 497);
    expect(parts.length).toBeGreaterThan(2);
    for (const part of parts) expect(part).toMatch(whole);
  });

  test("does not end inside a name in brackets", () => {
    const parts = partsOf("《行け！》と彼は《技！》を出す。".repeat(600), "aozora", 497);
    for (const part of parts) expect(part).toMatch(/^《行け.*出す。$/);
  });

  test("ends anywhere in a paragraph without sentences", () => {
    const parts = partsOf("鳥".repeat(7000), "plain", 500);
    expect(parts.map((part) => part.length)).toEqual([3000, 3000, 1000]);
    // But in no character or word.
    const words = partsOf(
      `${"鳥".repeat(2999)}𠮷と${"犬".repeat(2996)}｜山猫《やまねこ》。`,
      "aozora",
      500,
    );
    expect(words.map((part) => part.slice(0, 2))).toEqual(["鳥鳥", "𠮷", "｜山"]);
  });

  test("is as long as a paragraph of 3,000 characters, wherever that is opened", () => {
    const line = `　${"犬が来た。".repeat(600)}`.slice(0, 3000);
    const model = parseBookContent(`始め。\n${line}\n終わり。`, "plain");
    for (let place = 4; place < 3000; place += 311)
      expect(sliceContent(model, place, 2)).toEqual({
        text: `${line}\n`,
        charOffset: 3,
        endChar: 3003,
      });
  });

  test.each([
    ["sentences", "一匹の犬が来た。「猫か？」「そうだ。」と｜山猫《やまねこ》は云う。"],
    ["readings alone", "山猫《やまねこ》と犬《いぬ》"],
    ["blanks", `犬。${"　".repeat(40)}猫。`],
  ])("has one set of cuts in a longer paragraph of %s, however it is reached", (_, bit) => {
    const model = parseBookContent(`始め。\n　${bit.repeat(1000)}\n終わり。`, "aozora");
    const cuts = [0];
    while (cuts[cuts.length - 1] < model.totalChars)
      cuts.push(sliceContent(model, cuts[cuts.length - 1], 1).endChar);
    expect(cuts.length).toBeGreaterThan(4);
    for (const [i, cut] of cuts.slice(1).entries()) expect(cut - cuts[i]).toBeLessThanOrEqual(3000);
    for (let place = 1; place < model.totalChars; place += 97) {
      const { charOffset, endChar } = sliceContent(model, place, 1 + ((place * 7) % 4000));
      expect(cuts, `opened at ${place}`).toEqual(expect.arrayContaining([charOffset, endChar]));
    }
    // And the page shows the same lines, in one piece or in many.
    const shown = (from: number, to: number) =>
      bookTextToHtml(sliceContent(model, from, to - from).text, "aozora");
    const parts = cuts.slice(1).map((cut, i) => shown(cuts[i], cut));
    expect(shown(0, model.totalChars)).toBe(parts.join(""));
    expect(shown(cuts[1], cuts[3])).toBe(parts.slice(1, 3).join(""));
  });
});

describe("markup is cut where the page shows nothing of it", () => {
  const ruby = "<ruby><rb>犬</rb><rp>（</rp><rt>いぬ</rt><rp>）</rp></ruby>";
  const cutsOf = (html: string) => {
    const { lines } = parseBookContent(html, "html");
    return lines.map(({ index }) => html.slice(index, index + 4));
  };
  /** All of a book, as the page gets it one piece after the other. */
  function piecesOf(html: string, size: number) {
    const model = parseBookContent(html, "html");
    const pieces = [];
    for (let at = 0; at < model.totalChars; at = pieces[pieces.length - 1].endChar) {
      pieces.push(sliceContent(model, at, size));
      expect(pieces[pieces.length - 1].charOffset).toBe(at);
    }
    return pieces;
  }

  test("at the start of a line, and the line before ends with something to see", () => {
    expect(cutsOf("一行目<br />\n二行目<br />\n三行目")).toEqual(["\n二行目", "\n三行目"]);
    // A page knows by the last character that shows that it has come to the end.
    expect(cutsOf(`一<br />\n<br />\n二${ruby}<br />\n三`)).toEqual(["\n<br"]);
    expect(cutsOf("一　<br />二&nbsp;<br />三")).toEqual([]);
    // What has no place, such as a blank line, comes with the text after it.
    expect(cutsOf("<h3>一</h3><br /><br />二")).toEqual(["<br "]);
  });

  test("and a character written as its number counts as it does on a page", () => {
    const html = "<ruby>犬<rt>いぬ</rt></ruby>&#x20BB7;&#134071;&#60;&amp;<br />\n二";
    const model = parseStoredBook("aozora", html);
    expect(model.rawText).toBe("<ruby>犬<rt>いぬ</rt></ruby>𠮷𠮷&#60;&amp;<br />\n二");
    expect(model.totalChars).toBe("犬𠮷𠮷<&\n二".length);
    // Places were measured on the page before too, though the length was not.
    const then = { charOffset: 8, totalChars: model.totalChars - 2 };
    expect(placeNow(model, "aozora", html, then, 0)).toBe(8);
  });

  test.each([
    '<b class="&#34; title=&#x22;犬">猫</b>',
    '<b class="&#62;犬&#60;i">猫</b>',
    "犬&#151;&#133;&#146;猫",
    "&#0;&#xD842;&#x110000;猫",
  ])("and any other number stays as it is written: %s", (written) => {
    const html = `<ruby>犬<rt>いぬ</rt></ruby>${written}`;
    expect(parseStoredBook("aozora", html).rawText).toBe(html);
  });

  test("whatever a badly written page leaves open or closes twice", () => {
    expect(cutsOf("<p>一<br />\n二<p>三<br />\n四")).toEqual(["\n二<p", "\n四"]);
    expect(piecesOf("<p>一<br />\n二<p>三<br />\n四", 4)[1].text).toBe("<p>\n四");
    expect(cutsOf("一</h4>続く<br />二")).toEqual(["二"]);
    expect(piecesOf("<div />一<br />二", 1)[1].text).toBe("<div />二");
    // Nothing is behind it, so it is no piece.
    expect(cutsOf("一<br />二<br /><br />")).toEqual(["二<br"]);
  });

  test("and never within a line, however long it is", () => {
    const html = `${"長".repeat(3000)}<br />\n短い<br />\n${"長".repeat(3000)}`;
    const model = parseBookContent(html, "html");
    expect(sliceContent(model, 1500, 10)).toMatchObject({ charOffset: 0, endChar: 3000 });
    expect(sliceContent(model, 3001, 10)).toMatchObject({ charOffset: 3000, endChar: 6004 });
  });

  test("a block goes on in the next piece, without the indent of its first line", () => {
    const block = '<div class="burasage" style="margin-inline-start: 1em; text-indent: -1em">';
    const [first, second] = piecesOf(`${block}一<br />\n<b>二<br />\n三</b></div>四`, 1);
    expect(first.text).toBe(`${block}一<br /></div>`);
    const goesOn = '<div class="burasage" style="margin-inline-start: 1em; ">';
    expect(second.text).toBe(`${goesOn}\n<b>二<br /></b></div>`);
  });

  test.each([
    ["a frame", '<div class="keigakomi" style="border: 1px">', "</div>"],
    ["a table", "<table><tr><td>", "</td></tr></table>"],
    ["a list", "<ul><li>", "</li></ul>"],
  ])("%s stays in one piece", (_, start, end) => {
    const html = `一<br />\n${start}二<br />\n三<br />\n四${end}五<br />\n六`;
    const [, { text }] = piecesOf(html, 1);
    expect(text).toContain(`${start}二<br />\n三<br />\n四${end}`);
  });

  test("the pieces together are the book, and count as it does", () => {
    const html = Array.from({ length: 60 }, (_, i) =>
      [
        `　${"あ".repeat(i % 7)}${ruby}が&amp;来た。<br />\n`,
        `<div class="jisage_3">${ruby}<br />\n二行目${i}<br />\n</div>`,
        `<h3 class="o-midashi">第${i}章</h3><br />\n`,
        `<br />\n${ruby}<br />\n`,
      ].at(i % 4),
    ).join("");
    const model = parseBookContent(html, "html");
    for (const size of [1, 7, 50]) {
      const pieces = piecesOf(html, size);
      for (const { text, charOffset, endChar } of pieces)
        expect(visibleTextLength(text)).toBe(endChar - charOffset);
      const withoutBlocks = (text: string) => text.replace(/<\/?div[^>]*>/g, "");
      expect(withoutBlocks(pieces.map(({ text }) => text).join(""))).toBe(withoutBlocks(html));
      expect(pieces[pieces.length - 1].endChar).toBe(model.totalChars);
    }
  });
});
