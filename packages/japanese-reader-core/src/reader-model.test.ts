import { describe, expect, test } from "vitest";
import { parseAozoraToHtml, plainTextToHtml } from "./aozora-parser";
import {
  parseBookContent,
  placeBeforeBarsCounted,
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

/** A blank slice is no part of the page either, so none is smaller than two characters here. */
describe.each(TEXTS)("a slice of %s", (_name, format, text) => {
  const model = parseBookContent(text, format);
  const toHtml = (part: string) =>
    format === "aozora" ? parseAozoraToHtml(part, { strip: false }) : plainTextToHtml(part);

  test("holds as many characters on the page as it says, wherever it is cut", () => {
    for (let start = 0; start < model.totalChars; start++) {
      for (let budget = 2; start + budget <= model.totalChars; budget++) {
        const slice = sliceContent(model, start, budget);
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
      const slice = sliceContent(model, start, 2);
      expect(slice.charOffset).toBeLessThanOrEqual(start);
      expect(slice.endChar).toBeGreaterThanOrEqual(Math.min(start + 2, model.totalChars));
    }
  });

  test("goes on where the one before it ended, whatever their size", () => {
    for (let budget = 2; budget <= model.totalChars; budget++) {
      let read = "";
      for (let at = 0; at < model.totalChars; ) {
        const slice = sliceContent(model, at, budget);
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
    const slice = sliceContent(model, place, budget);
    expect(slice.charOffset).toBeLessThanOrEqual(place);
    expect(slice.endChar).toBeGreaterThan(place);
  }
});

test("a described character stays with its reading, whichever side of it is cut", () => {
  const model = parseBookContent("山｜外※［＃「x」］《が》あい", "aozora");
  expect(sliceContent(model, 0, 3)).toMatchObject({ charOffset: 0, endChar: 3 });
  expect(sliceContent(model, 3, 1)).toMatchObject({ charOffset: 3, endChar: 4, text: "あ" });
});

test("a word keeps its emphasis note when the cut is between them", () => {
  const model = parseBookContent(
    "は※［＃「x」］《が》［＃「※」に傍点］とつうや［＃「つうや」に傍点］は",
    "aozora",
  );
  expect(sliceContent(model, 0, 2).text).toBe("は※［＃「x」］《が》［＃「※」に傍点］");
  expect(sliceContent(model, 3, 3).text).toBe("つうや［＃「つうや」に傍点］");
  expect(sliceContent(model, 6, 1).text).toBe("は");
});

test("a group is one word however long", () => {
  const model = parseBookContent(`犬|${"鳥".repeat(500)}《とり》と猫`, "aozora");
  expect(sliceContent(model, 300, 100)).toMatchObject({ charOffset: 1, endChar: 501 });
});

test("only the last of many bars belongs to the word", () => {
  const model = parseBookContent(`犬${"|鳥".repeat(500)}《とり》と猫`, "aozora");
  expect(model.totalChars).toBe(1002);
  expect(sliceContent(model, 300, 100)).toMatchObject({ charOffset: 300, endChar: 400 });
  expect(sliceContent(model, 999, 1).text).toBe("|鳥《とり》");
});

describe("a place saved when a bar before any reading was not counted", () => {
  // On the page: 犬|猫と山猫 / a|b / 鳥|魚
  const model = parseBookContent("犬|猫と｜山猫《やまねこ》\na|b\n鳥|魚｜虫《むし》", "aozora");
  const shown = "犬|猫と山猫a|b鳥|魚虫";
  const before = "犬猫と山猫a|b鳥魚虫";

  test("is at the same character", () => {
    expect(model.totalChars).toBe(shown.length);
    for (const char of before) {
      const place = placeBeforeBarsCounted(model, before.indexOf(char), before.length);
      // An uncounted bar opened with the character after it, and still does.
      expect(shown.slice(place!).replace(/^\|/, "")[0], char).toBe(char === "|" ? "b" : char);
    }
    expect(placeBeforeBarsCounted(model, before.length, before.length)).toBe(shown.length);
  });

  test("is told by the length the book had", () => {
    expect(placeBeforeBarsCounted(model, 3, shown.length)).toBeNull();
    expect(placeBeforeBarsCounted(model, 3, 0)).toBeNull();
    const noBars = parseBookContent("犬《いぬ》と猫", "aozora");
    expect(placeBeforeBarsCounted(noBars, 2, noBars.totalChars)).toBeNull();
  });
});
