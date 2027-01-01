/** Words where a book has a picture: they count in no place, and come once wherever the text is cut. */
import { describe, expect, it } from "vitest";
import { bookTextToHtml } from "./aozora-parser";
import { pictureIn } from "./book-notation";
import { placeNow } from "./former-places";
import { parseStoredBook, sliceContent, visibleTextLength } from "./reader-model";

const wordsOn = (html: string) =>
  [...html.matchAll(/data-words="([^"]*)"/g)].map(([, words]) => words);
const textOn = (html: string) => html.replace(/<rt>.*?<\/rt>|<[^>]*>/g, "");

describe("the note on a picture", () => {
  it.each([
    ["［＃挿絵（fig1.png、横320×縦240）入る］", ""],
    ["［＃湯島聖堂の図（fig42_01.png、横200×縦300）入る］", "湯島聖堂の図"],
    ["［＃「第一図」のキャプション付きの図（fig3.png）入る］", "第一図"],
    ["［＃家系図入る］", "家系図"],
    ["［＃図入る］", ""],
  ])("%s says %j", (note, words) => expect(pictureIn(note)).toBe(words));

  it.each([
    "［＃３字下げ］",
    "［＃「一」が入る］",
    "［＃ここに空白入る］",
    "［＃改ページ］",
    undefined,
  ])("%s is on no picture", (note) => expect(pictureIn(note)).toBeNull());
});

describe("a book of a file", () => {
  const PICTURE = "［＃「鼻の略図」のキャプション付きの図（fig1.png、横3×縦4）入る］";
  const show = (raw: string) => bookTextToHtml(parseStoredBook("import", raw).rawText, "aozora");

  it("says where a picture is, and with what on it", () => {
    const html = show(`吾輩は猫である。\n${PICTURE}\n名前はまだ無い。［＃挿絵（fig2.png）入る］`);
    expect(wordsOn(html)).toEqual(["[picture: 鼻の略図]", "[picture]"]);
    expect(html).toContain('role="img" aria-label="picture: 鼻の略図"');
    expect(textOn(html)).toBe("吾輩は猫である。名前はまだ無い。");
  });

  it("keeps what is said of it within the attribute", () => {
    const html = show(`文。\n［＃"><b onclick="x">&の図（a.png）入る］`);
    expect(html).not.toContain("<b");
    expect(html).toContain(
      'data-words="[picture: &quot;&gt;&lt;b onclick=&quot;x&quot;&gt;&amp;の図]"',
    );
  });

  const P = "［＃挿絵（fig1.png）入る］";
  const LONG = "長い文がここにある。".repeat(120);
  const TEXTS = {
    "between lines": `一行目。\n${P}\n二行目。`,
    "two in a row, and blank lines": `一行目。\n\n${P}\n\n${P}\n\n二行目。`,
    "before the text of a line": `一行目。\n${P}　二行目。`,
    "after the text of a line": `一行目。${P}\n二行目。`,
    "after the text of a line, and on the next": `一行目。${P}\n${P}\n二行目。`,
    "within a line": `一行${P}目。\n二行目。`,
    "within a long line": `${LONG}${P}${LONG}\n二行目。`,
    "first and last in the book": `${P}\n一行目。\n二行目。\n${P}`,
    "in a block": `一行目。\n［＃ここから２字下げ］\n中。\n${P}\n中。\n［＃ここで字下げ終わり］\n二行目。`,
  };
  it.each(Object.entries(TEXTS))("has each once wherever it is cut: %s", (_, raw) => {
    const model = parseStoredBook("import", raw);
    const shown = (from: number, length: number) =>
      bookTextToHtml(sliceContent(model, from, length).text, "aozora");
    const all = wordsOn(shown(0, model.totalChars)).length;
    expect(all).toBe(raw.split(P).length - 1);
    for (let place = 1; place < model.totalChars; place++) {
      const before = sliceContent(model, 0, place);
      const after = sliceContent(model, before.endChar, model.totalChars);
      const sides = [before, after].map(({ text }) => bookTextToHtml(text, "aozora"));
      expect({ place, n: sides.flatMap(wordsOn).length }).toEqual({ place, n: all });
      expect(sides.map(textOn).join("")).toBe(textOn(shown(0, model.totalChars)));
    }
  });

  it.each(Object.entries(TEXTS))("leaves the length and the saved places alone: %s", (_, raw) => {
    const model = parseStoredBook("import", raw);
    const without = parseStoredBook("import", raw.replaceAll(P, "［＃注記］"));
    expect(model.totalChars).toBe(without.totalChars);
    const saved = { charOffset: 5, totalChars: without.totalChars };
    expect(placeNow(model, "import", raw, saved, 0)).toBe(5);
  });
});

describe("a download", () => {
  const IMG =
    '<img class="illustration" width="3" height="4" src="fig1.png" alt="「鼻の略図」のキャプション付きの図" />';
  const ANY = '<img class="illustration" src="fig2.png" alt="挿絵" />';
  const PAGE = (img: string, word: string) =>
    `<div class="main_text">吾輩は${word}である。<br />\n${img}<br />\n<div class="jisage_2" style="margin-left: 2em">名前はまだ無い。<br />\n${img}</div>\n終わり。</div>`;

  it("with ruby of its own says so in its markup", () => {
    const raw = PAGE(IMG, "<ruby><rb>猫</rb><rt>ねこ</rt></ruby>");
    const model = parseStoredBook("aozora", raw);
    expect(wordsOn(model.rawText)).toEqual(Array(2).fill("[picture: 鼻の略図]"));
    expect(model.rawText).not.toContain("<img");
    const without = parseStoredBook("aozora", raw.replaceAll(IMG, ""));
    expect(visibleTextLength(model.rawText)).toBe(without.totalChars);
  });

  it("without ruby keeps its layout and its length too", () => {
    for (const [img, words] of [
      [IMG, "[picture: 鼻の略図]"],
      [ANY, "[picture]"],
    ]) {
      const model = parseStoredBook("aozora", PAGE(img, "猫"));
      const html = bookTextToHtml(model.rawText, "aozora");
      expect(wordsOn(html)).toEqual([words, words]);
      expect(html).toContain("margin-inline-start");
      expect(model.totalChars).toBe(parseStoredBook("aozora", PAGE("", "猫")).totalChars);
    }
  });

  it("still shows a gaiji as its character", () => {
    const gaiji = '<img class="gaiji" alt="※(「口＋它」、第3水準1-14-88)" src="1-14-88.png" />';
    const model = parseStoredBook("aozora", PAGE(gaiji, "<ruby><rb>猫</rb><rt>ねこ</rt></ruby>"));
    expect(wordsOn(model.rawText)).toEqual([]);
    expect(model.rawText).toContain("咜");
  });
});
