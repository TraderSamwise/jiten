/**
 * Every fixture here is real wikitext from the English Wiktionary's "Glyph
 * origin" section for that kanji, pasted unedited. Three of them are the
 * defects the first pass had: a gloss that swallowed its own glyph, and two
 * image captions that rendered as prose.
 */
import { describe, expect, it } from "vitest";

import { firstSentences, wikitextToPlain } from "./wikitext";

describe("rendering a glyph origin", () => {
  it("names both halves of a phono-semantic compound", () => {
    expect(
      wikitextToPlain("{{Han etym}}\n{{Han compound|水|每|c1=s|c2=p|alt1=氵|t1=water|ls=psc}}."),
    ).toBe("Phono-semantic compound: semantic 氵 (water) + phonetic 每.");
  });

  it("keeps the glyph a shorthand link points at, not only its gloss", () => {
    // 間. The bug: och-l's second parameter is the gloss, and reading it as an
    // alternative spelling left "Variant form of space, gap with moon replaced
    // by day" — every character gone from a sentence about characters.
    expect(
      wikitextToPlain(
        "{{Han etym}}\nVariant form of {{och-l|閒|space, gap}} with {{och-l|*月|moon}} replaced by {{och-l|*日|day}}.",
      ),
    ).toBe("Variant form of 閒 (space, gap) with 月 (moon) replaced by 日 (day).");
  });

  it("reads a language-first link the other way round", () => {
    expect(wikitextToPlain("Compare {{m|zh|鹿|t=deer}} and {{l|zh|口}}.")).toBe(
      "Compare 鹿 (deer) and 口.",
    );
  });

  it("drops an image and its caption", () => {
    // 虫: the caption is not prose about the glyph, and it led the entry.
    expect(
      wikitextToPlain(
        "[[File:Britannica Rattlesnake.jpg|thumb|120px|A venomous snake, from which this character originated.]]\n{{Han etyl}}\n{{liushu|p}}: a snake.",
      ),
    ).toBe("Pictogram: a snake.");
  });

  it("drops an image whose caption nests a template and a link", () => {
    // 車. A naive bracket match stops at the inner ]] and leaks the rest.
    expect(
      wikitextToPlain(
        "[[File:x.svg|class=skin-invert-image|thumb|right|Chariots and the Bronze Script of {{zh-l|*車}} in [[Guangdong]]]]\n{{liushu|p}} – a carriage.",
      ),
    ).toBe("Pictogram – a carriage.");
  });

  it("drops a footnote whole", () => {
    expect(
      wikitextToPlain(
        "{{liushu|p}} – a horse.<ref>{{cite-web |title=Evolution}}</ref> Later, dots.",
      ),
    ).toBe("Pictogram – a horse. Later, dots.");
  });

  it("lowercases the type when the template says to", () => {
    expect(wikitextToPlain("also {{liushu|ic|adj=yes|nocap=y}}: {{zh-l|*雨}}.")).toBe(
      "also ideogrammic compound: 雨.",
    );
  });

  it("says what a simplification came from", () => {
    expect(wikitextToPlain("{{Han simp|氣|f=米|t=㐅}} in the 1946 {{w|Tōyō kanji}} list.")).toBe(
      "Simplified from 氣 (米 → 㐅) in the 1946 Tōyō kanji list.",
    );
  });

  it("drops a template it does not know rather than printing it", () => {
    expect(
      wikitextToPlain("{{etystub|zh|ancient glyph form images}}\n{{liushu|p}}: a snake."),
    ).toBe("Pictogram: a snake.");
  });

  it("never leaks markup from unbalanced braces", () => {
    const out = wikitextToPlain("{{liushu|p}} – a tree {{broken");
    expect(out).not.toContain("{{");
    expect(out).not.toContain("}}");
  });

  it("unwraps links and emphasis", () => {
    expect(wikitextToPlain("See [[sun|the sun]] and [[moon]], per ''Shuowen''.")).toBe(
      "See the sun and moon, per Shuowen.",
    );
  });

  it("keeps a list's lead-in with its items", () => {
    // 小: the lead-in alone ("Two possible interpretations:") says nothing.
    const plain = wikitextToPlain(
      "Two possible interpretations:\n* {{liushu|i}} – three small dots.\n* {{liushu|p}} – three granules of sand.",
    );
    expect(firstSentences(plain, 200)).toBe(
      "Two possible interpretations: Ideogram – three small dots. Pictogram – three granules of sand.",
    );
  });
});

describe("what the 3,000 frames have besides", () => {
  it.each([
    [
      "穴, 尖: entities",
      "{{liushu|p}}&mdash;an entrance to a cave. {{Han compound|小|t1=small|大|t2=large}} &ndash; from small to large&nbsp;.",
      "Pictogram—an entrance to a cave. Compound: 小 (small) + 大 (large) – from small to large.",
    ],
    [
      "或: single braces in a template",
      "{{Han compound|戈|〇|c1=s|c2=p|ls=psc|t2=circle|tr=*wˤək|tr2=={圓} *wən}}<ref>謝明文.“或”字補說[J].出土文献研究</ref>",
      "Phono-semantic compound: semantic 戈 + phonetic 〇 (circle)",
    ],
    [
      "龍: a table",
      '{{Han etyl}}\n{| class="wikitable floatright" style="text-align:center;"\n|+ Late Shang bronze inscriptions\n|-\n| [[File:龍-金文1.svg|90px]]<br>JC 01119\n|}\n{{liushu|p}} – a sacred creature.',
      "Pictogram – a sacred creature.",
    ],
    [
      "業: a link to a website",
      '* {{liushu|p}} – [https://commons.wikimedia.org/wiki/File:Bells.jpg a beam from which bells hang].<ref name="漢多">[https://humanum.arts.cuhk.edu.hk 漢語]</ref>\n{{reflist}}',
      "Pictogram – a beam from which bells hang.",
    ],
    [
      "血, 法: a quotation, and what introduces it",
      "{{Han compound|一|皿|t1=drop of blood|t2=container|ls=ic}} - used to refer to killing animals:<ref>{{R:yue:Hanzi}}</ref>\n{{zh-x|在\\才{zài}  血 室|to be in the '''hall'''|CL-PC|ref=''{{w|Jiaguwen Heji}}'' #41091}}\nLater, {{m|zh|廌}} was omitted.",
      "Ideogrammic compound: 一 (drop of blood) + 皿 (container) - used to refer to killing animals.\nLater, 廌 was omitted.",
    ],
    [
      "鴎: a Japanese link, whose second parameter is the reading",
      "{{w|Extended shinjitai}} form of {{ja-l|鷗|かもめ|gull}}.",
      "Extended shinjitai form of 鷗 (gull).",
    ],
    [
      "虔: a source within the sentence",
      "According to {{zh-ref|Li Xueqin (2012)}}, it is {{och-l|虍}}.",
      "According to Li Xueqin (2012), it is 虍.",
    ],
    [
      "徹: a character without a simplified form",
      "Replaced {{m|zh|又//|tr=-}} with {{m|zh|攵//}}.",
      "Replaced 又 with 攵.",
    ],
    [
      "晶: three times the same",
      "{{liushu|3}}: {{zh-etym-triple|日|sun}}.",
      "Ideogrammic compound: Triplication of 日 (sun).",
    ],
    [
      "鰯: a borrowing",
      "{{obor|zh|ja|鰯|tr=iwashi|t=sardine}}.",
      "Orthographic borrowing from Japanese 鰯 (sardine).",
    ],
    [
      "叶: the name of a language",
      "In Northern {{cog|wuu|-}} they are homophones.",
      "In Northern Wu they are homophones.",
    ],
  ])("%s", (_, wikitext, plain) => expect(wikitextToPlain(wikitext)).toBe(plain));

  it("ends before a sentence that would have a hole, and goes on in the next paragraph", () => {
    // 礼, 金: the picture is the word that is missing.
    expect(
      wikitextToPlain(
        "Originally 示; a variant. Recorded as [[File:x.svg|text-bottom|30px]]. From there it spread.\nLater 礼.",
      ),
    ).toBe("Originally 示; a variant.\nLater 礼.");
    expect(wikitextToPlain("{{liushu|p}} of {{some-new-template|x}}.")).toBe("");
    // Beside the text it is no part of it.
    expect(wikitextToPlain("{{liushu|p}} [[File:x.svg|thumb|right|A field]] – a field.")).toBe(
      "Pictogram – a field.",
    );
  });
});

describe("shortening it for a card", () => {
  it("leaves a short entry alone", () => {
    expect(firstSentences("Pictogram: a gate.", 200)).toBe("Pictogram: a gate.");
  });

  it("cuts on a sentence boundary", () => {
    const text = "Pictogram: a snake. The character originally meant a venomous snake entirely.";
    expect(firstSentences(text, 40)).toBe("Pictogram: a snake.");
  });

  it("never cuts a word in half when no sentence ends in time", () => {
    const out = firstSentences("Pictogrammatic representation of an extremely long mane", 20);
    expect(out).toBe("Pictogrammatic…");
  });
});
