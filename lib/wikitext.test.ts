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
      "伝: a borrowing that the page puts into words",
      "From {{bor|zh|ja|伝}}.",
      "From Japanese 伝.",
    ],
    ["武: a date", "By the King ({{defdate|597 {{BC}}}}).", "By the King (597 BC)."],
    ["万: nobody knows", "{{unk|zh}}. A name.", "Unknown. A name."],
    [
      "拝: a link to a part of a page",
      "{{Han simp|拜#Japanese|f=手#Japanese|t=扌#Japanese}}; see [[拜#Japanese]].",
      "Simplified from 拜 (手 → 扌); see 拜.",
    ],
    [
      "余: a small letter within the sentence, and a capital where one begins",
      "Later {{Han phonetically borrowed}}. {{liushu|p|nocap=y}}.",
      "Later phonetically borrowed. Pictogram.",
    ],
    [
      "叶: the name of a language",
      "In Northern {{cog|wuu|-}} they are homophones.",
      "In Northern Wu they are homophones.",
    ],
    [
      "弥: the marks around a title",
      "Found in the ''Yupian''{{lw|zh|pref=《|s:玉篇 (四庫全書本)/卷29|玉篇|suf=》}}, as {{m|zh|彌//}}.",
      "Found in the Yupian《玉篇》, as 彌.",
    ],
    [
      "云: a character borrowed for another word",
      "{{liushu|p}}: clouds.\n\n{{jiajie|雲|to say|sc=雨|scm=rain}}\n\nNow both.",
      "Pictogram: clouds.\nPhonetic borrowing – the character was subsequently borrowed for a near-homophone meaning “to say”, and the original meaning came to be represented by 雲, through the addition of a semantic component 雨 (rain).\nNow both.",
    ],
    [
      "必: one that nothing was added to",
      "{{jiajie|柲|must}}",
      "Phonetic borrowing – the character was subsequently borrowed for a near-homophone meaning “must”, and the original meaning came to be represented by 柲.",
    ],
    [
      "礼: where it is recorded, with a picture of it",
      "Based on an ancient form of {{m|zh|禮//|tr=-}} recorded in [[w:Shuowen Jiezi|''Shuowen'']] as [[File:禮-ancient.svg|text-bottom|30px]]. In [[regular script]], later.",
      "Based on an ancient form of 禮 recorded in Shuowen. In regular script, later.",
    ],
    [
      "貞: a bracket with pictures that the page does not close",
      "Thus getting {{m|zh|鼑//}} (oracle bone script [[File:貞-oracle-3.svg|30px]]; bronze script [[File:貞-bronze.svg|30px]]. The bottom was stylized.",
      "Thus getting 鼑. The bottom was stylized.",
    ],
  ])("%s", (_, wikitext, plain) => expect(wikitextToPlain(wikitext)).toBe(plain));

  it("ends before a sentence that would have a hole, as what follows can speak of it", () => {
    // 武: "This" would be the wrong sentence.
    expect(
      wikitextToPlain(
        "{{liushu|ic}}: an army.\nIt is read as {{some-new-template|x}}.\nThis was likely a misinterpretation.",
      ),
    ).toBe("Ideogrammic compound: an army.");
    // 礼: the picture is the word that is missing.
    expect(
      wikitextToPlain(
        "Originally 示; a variant. Recorded as [[File:x.svg|text-bottom|30px]]. It spread.",
      ),
    ).toBe("Originally 示; a variant.");
    expect(wikitextToPlain("{{liushu|p}} of {{some-new-template|x}}.")).toBe("");
  });

  it.each([
    "It is recorded in Shuowen as 禮 and as [[File:x.svg|30px]]. Next.",
    "First recorded in Shuowen, it was later written as [[File:x.svg|30px]]. Next.",
    "Thus 鼑 (oracle [[File:x.svg|30px]], cf. 貝. The bottom changed.",
    "Thus 鼑 (see [[File:x.svg|30px]], cf. 鼎 (ding)) was made.",
  ])("does not do without the picture in: %s", (wikitext) =>
    expect(wikitextToPlain(`A variant. ${wikitext}`)).toBe("A variant."),
  );

  it("takes a quotation within a sentence for a hole, and a banner for nothing", () => {
    // 民
    expect(
      wikitextToPlain(
        "{{Han etyl}} {{liushu|p}} {{och-l|民|the people}}: an eye. The Shiji has {{zh-x|視眩眠|dizzy}}, while others do not.",
      ),
    ).toBe("Pictogram 民 (the people): an eye.");
  });

  it("takes no word that every object has for a kind", () => {
    expect(wikitextToPlain("A field. {{liushu|constructor|nocap=y}}.")).toBe("A field.");
  });

  it("does without a picture beside the text, or in brackets", () => {
    expect(wikitextToPlain("{{liushu|p}} [[File:x.svg|thumb|right|A field]] – a field.")).toBe(
      "Pictogram – a field.",
    );
    // 貞
    expect(
      wikitextToPlain("{{liushu|p}} - a ding (oracle bone script [[File:貞.svg|30px]]). Borrowed."),
    ).toBe("Pictogram - a ding. Borrowed.");
  });

  it("is done in a moment with a page that somebody has spoiled", () => {
    const start = performance.now();
    const parts = [
      "[https:",
      "[[",
      "[[a|",
      "{{",
      "{{a|",
      "{{x}}",
      "}}",
      "{|\n",
      "<ref>",
      "[[File:",
    ];
    parts.push("]]", "(", ")", " ", "\uFFFC", ". ", ":\n", "&#x", "''");
    for (const part of parts) wikitextToPlain(part.repeat(20_000));
    // One, then many of a second, and many of a third: where two repeats meet in an expression.
    for (const a of parts)
      for (const b of ["{{x}}", " ", "(", "[["])
        wikitextToPlain("a" + b.repeat(2_000) + a + parts.map((c) => c.repeat(200)).join(a));
    wikitextToPlain("a" + " ".repeat(10_000) + "(" + "{{x}}".repeat(1_990));
    expect(performance.now() - start).toBeLessThan(20_000);
  }, 60_000);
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
