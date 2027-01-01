export const NOTICES_URL =
  "https://github.com/TraderSamwise/jiten/blob/master/THIRD_PARTY_NOTICES.md";

export interface Credit {
  /** As THIRD_PARTY_NOTICES.md has it, which has to say the same of each. */
  source: string;
  text: string;
  licence?: string;
  url: string;
}

/** What Settings shows. EDRDG and Kanjium ask for a page inside the app, and say what goes there. */
export const CREDITS: Credit[] = [
  {
    source: "EDRDG",
    text: "Words, names, kanji and their parts are from the JMdict/EDICT, JMnedict, KANJIDIC2 and KRADFILE dictionary files. These files are the property of the Electronic Dictionary Research and Development Group (EDRDG), and are used in conformance with the Group's licence.",
    licence: "CC BY-SA 4.0",
    url: "https://www.edrdg.org/edrdg/licence.html",
  },
  {
    source: "KanjiVG",
    text: "Stroke order from KanjiVG, copyright © 2009-2026 Ulrich Apel.",
    licence: "CC BY-SA 3.0",
    url: "https://kanjivg.tagaini.net/",
  },
  {
    source: "Kanjium",
    text: "The pitch accent notation was provided by Uros O. through the free database Kanjium.",
    licence: "CC BY-SA 4.0",
    url: "https://github.com/mifunetoshiro/kanjium",
  },
  {
    source: "Wiktionary",
    text: "Kanji origins from the English Wiktionary, shortened, and the counters of some nouns.",
    licence: "CC BY-SA 4.0",
    url: "https://en.wiktionary.org/",
  },
  {
    source: "Japanese Wikipedia",
    text: "The counters of some nouns are from the article 助数詞 of the Japanese Wikipedia.",
    licence: "CC BY-SA 4.0",
    url: "https://ja.wikipedia.org/wiki/%E5%8A%A9%E6%95%B0%E8%A9%9E",
  },
  {
    source: "WordNet",
    text: "English synonyms from WordNet. WordNet 3.1 Copyright 2011 by Princeton University. All rights reserved.",
    url: "https://wordnet.princeton.edu/",
  },
  {
    source: "Jonathan Waller",
    text: "JLPT levels are based on the lists of Jonathan Waller, corrected, and extended with word frequencies from JPDB.",
    licence: "CC BY-SA 4.0",
    url: "https://github.com/mjuhanne/yomichan-jlpt-vocab",
  },
  {
    source: "Wikidata",
    text: "How often a name is read a given way was counted in Wikidata.",
    licence: "CC BY-SA 4.0",
    url: "https://www.wikidata.org/",
  },
  {
    source: "Tatoeba",
    text: "How often a word is used, and how often a form in kana, was counted in the Japanese sentences of Tatoeba and their index.",
    licence: "CC BY 2.0 FR",
    url: "https://tatoeba.org/",
  },
  {
    source: "Google Cloud Text-to-Speech",
    text: "Word audio is synthetic, made with Google Cloud Text-to-Speech.",
    url: "https://cloud.google.com/terms",
  },
  {
    source: "Aozora Bunko",
    text: "Books from the library Aozora Bunko (青空文庫).",
    url: "https://www.aozora.gr.jp/",
  },
  {
    source: "Space Mono",
    text: "The font Space Mono, copyright 2016 Google Inc.",
    licence: "SIL Open Font License 1.1",
    url: "https://scripts.sil.org/OFL",
  },
];
