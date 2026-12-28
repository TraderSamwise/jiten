import { describe, expect, it } from "vitest";

import { aozoraXhtmlToText } from "./aozora-parser";
import { decodeHtmlEntities, escapeHtmlText, htmlToText } from "./html-text";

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
