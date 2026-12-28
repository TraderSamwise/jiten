/**
 * JTN-38: text that spells out `&` or `<` reaches the furigana code escaped, and
 * has to be read there as the characters it stands for.
 */
import { parseAozoraToHtml, plainTextToHtml } from "@tradersamwise/jiten-reader-core";
import { describe, expect, it } from "vitest";
import {
  applyFuriganaPinsToSourceRuby,
  applyFuriganaToHtml,
  defaultReaderFuriganaSettings,
  extractSurfacesFromHtml,
  type FuriganaEntry,
  type ReaderFuriganaSettings,
} from "./furigana";

const allKanji = { all: true, chars: new Set<string>() };
const LEVELS = { n5: true, n4: true, n3: true, n2: true, n1: true, nonJouyou: true };
const settings: ReaderFuriganaSettings = {
  ...defaultReaderFuriganaSettings,
  ruleLevels: { ...defaultReaderFuriganaSettings.ruleLevels, matchAnyKanji: LEVELS },
};

const entry = (reading: string, kanjiPartLen: number): FuriganaEntry =>
  ({ reading, kanjiPartLen, wordJlpt: 5 }) as FuriganaEntry;

/** Only a surface the extraction offers can be resolved, so the map is cut to those. */
function render(text: string, words: Record<string, FuriganaEntry>, pins = new Map()) {
  const html = plainTextToHtml(text);
  const offered = new Set(extractSurfacesFromHtml(html, allKanji));
  const map = new Map(Object.entries(words).filter(([surface]) => offered.has(surface)));
  return applyFuriganaToHtml(html, map, allKanji, { ...settings, pins });
}

describe("furigana over text that spells out markup", () => {
  const words = { 杏子: entry("あんず", 2) };
  const ruby = "<ruby>杏子<rt>あんず</rt></ruby>";

  it.each([
    ["杏子&amp;杏子", `<p>${ruby}&amp;amp;${ruby}</p>`],
    ["杏子&杏子;", `<p>${ruby}&amp;${ruby};</p>`],
    ["１<杏子", `<p>１&lt;${ruby}</p>`],
    ["<杏子>の杏子", `<p>&lt;${ruby}&gt;の${ruby}</p>`],
    ["<b>杏子</b>", `<p>&lt;b&gt;${ruby}&lt;/b&gt;</p>`],
  ])("reads every word of %s", (text, expected) => {
    expect(render(text, words)).toBe(expected);
  });

  it("offers a surface across an ampersand as the text has it", () => {
    const surfaces = extractSurfacesFromHtml(plainTextToHtml("衣&食;"), allKanji);
    expect(surfaces).toContain("衣&食;");
    expect(surfaces.join("")).not.toContain("amp");
  });

  it("keeps the ampersand of a matched word escaped", () => {
    expect(render("衣&食", { "衣&食": entry("いしょく", 3) })).toBe(
      "<p><ruby>衣&amp;食<rt>いしょく</rt></ruby></p>",
    );
    expect(render("衣&食", {}, new Map([["衣&食", "いしょく"]]))).toBe(
      "<p><ruby>衣&amp;食<rt>いしょく</rt></ruby></p>",
    );
  });

  it("finds a pinned run that begins with an ampersand", () => {
    expect(render("衣&食", {}, new Map([["&食", "しょく"]]))).toBe(
      "<p>衣<ruby>&amp;食<rt>しょく</rt></ruby></p>",
    );
  });

  it("counts an ampersand once in a word whose reading is turned off", () => {
    const off = { ...entry("いしょく", 3), isName: true };
    expect(render("衣&食猫", { "衣&食": off, 猫: entry("ねこ", 1) })).toBe(
      "<p>衣&amp;食<ruby>猫<rt>ねこ</rt></ruby></p>",
    );
  });

  it("finds a pinned run in ruby the text supplied", () => {
    const html = parseAozoraToHtml("｜衣&食《ころも》", { strip: false });
    expect(html).toBe("<p><ruby>衣&amp;食<rt>ころも</rt></ruby></p>");
    expect(applyFuriganaPinsToSourceRuby(html, new Map([["衣&食", "いしょく"]]))).toBe(
      "<p><ruby>衣&amp;食<rt>いしょく</rt></ruby></p>",
    );
  });
});
