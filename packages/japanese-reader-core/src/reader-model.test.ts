import { describe, expect, test } from "vitest";
import { STARTER_BOOK_CONTENT } from "../../../lib/starter-book-content";
import { parseAozoraToHtml, plainTextToHtml } from "./aozora-parser";
import {
  barsNotCounted,
  parseBookContent,
  parseStoredBook,
  sliceContent,
  visibleTextLength,
  type BookFormat,
} from "./reader-model";

const TEXTS: [string, BookFormat, string][] = [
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
];

/** Up to what length a paragraph or sentence is kept whole: none, some of these, and all. */
const CASES = [0, 5, undefined].flatMap((longest) =>
  TEXTS.map(([name, format, text]) => ({ name, format, text, longest })),
);

/** A blank slice is no part of the page either, so none is smaller than two characters here. */
describe.each(CASES)("a slice of $name, whole up to $longest", ({ format, text, longest }) => {
  const model = parseBookContent(text, format);
  const toHtml = (part: string) =>
    format === "aozora" ? parseAozoraToHtml(part, { strip: false }) : plainTextToHtml(part);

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

test("a word keeps its emphasis note when the cut is between them", () => {
  const model = parseBookContent(
    "は※［＃「x」］《が》［＃「※」に傍点］とつうや［＃「つうや」に傍点］は",
    "aozora",
  );
  expect(sliceContent(model, 0, 2, 0).text).toBe("は※［＃「x」］《が》［＃「※」に傍点］");
  expect(sliceContent(model, 3, 3, 0).text).toBe("つうや［＃「つうや」に傍点］");
  expect(sliceContent(model, 6, 1, 0).text).toBe("は");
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

describe("the bars a version before JTN-72 did not count", () => {
  // It counted 犬猫と山猫 / a|b / 鳥魚虫, 11 characters.
  const model = parseBookContent("犬|猫と｜山猫《やまねこ》\na|b\n鳥|魚｜虫《むし》", "aozora");

  test.each([
    ["none, at the start of the text", 0, 0],
    ["none, inside the words up to the reading, as the slice began before the bar", 4, 0],
    ["one, after the reading", 5, 1],
    ["no more for a bar in a line with no reading", 9, 1],
    ["all, at the end", 11, 2],
    ["all, in the whole book", Infinity, 2],
  ])("%s", (_name, start, bars) => {
    expect(barsNotCounted(model, start)).toBe(bars);
  });

  test("none of a line whose blank end it began in, as the slice began with the line", () => {
    const ends = parseBookContent("犬|猫《ねこ》|鳥|魚《さかな》　\n虫", "aozora");
    expect([3, 4, 5].map((start) => barsNotCounted(ends, start))).toEqual([0, 0, 1]);
  });

  test("none in a book without notation", () => {
    expect(barsNotCounted(parseBookContent("犬|猫|《鳥》", "plain"))).toBe(0);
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
    const parts = partsOf((sentence + said).repeat(300), "aozora", 500);
    expect(parts.length).toBeGreaterThan(10);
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
    const parts = partsOf(sentence.repeat(600), "aozora", 497);
    expect(parts.length).toBeGreaterThan(3);
    for (const part of parts) expect(part).toMatch(whole);
  });

  test("ends anywhere in a paragraph without sentences", () => {
    const parts = partsOf("鳥".repeat(5000), "plain", 500);
    expect(parts.map((part) => part.length)).toEqual(Array(10).fill(500));
  });
});
