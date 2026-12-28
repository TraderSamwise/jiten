import { describe, expect, test } from "vitest";
import { parseAozoraToHtml, plainTextToHtml } from "./aozora-parser";
import { parseBookContent, sliceContent, visibleTextLength, type BookFormat } from "./reader-model";

const TEXTS: [string, BookFormat, string][] = [
  ["indented lines", "plain", "　　一\n\n　犬と猫。\n  \n    鳥 と魚　\n　\n　　　　虫。  \n終"],
  ["one long indent", "plain", `犬\n${"　".repeat(30)}猫\n終`],
  [
    "ruby notation",
    "aozora",
    "［＃５字下げ］一［＃「一」は中見出し］\n\n　坐《すわ》って｜山猫《やまねこ》と\n" +
      "　　｜お母《かあ》さん　\n｜右《みぎ》\n　犬《いぬ》　\n　　左《ひだり》",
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
