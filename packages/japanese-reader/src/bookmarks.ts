import {
  type ReaderKanjiCharacter,
  BREAKS_LINE,
  classifyReaderReadingPattern,
  characterBehind,
  decodeHtmlEntities,
  isInsidePair,
  isJapaneseTextAt,
  isKanjiAt,
  wordInNewForms,
} from "@tradersamwise/jiten-reader-core";

import { toHiragana } from "wanakana";

import type { ReaderSqlDb } from "./backend";
import { givingWay } from "./give-way";
import { ANY_TYPE_MASK, SURU_NOUN_REASON, deinflect, posTagsToTypeMask } from "./deinflect";
import { counterAtStart, cutsNumberedWord } from "./counts";
import { readingOfForm } from "./furigana";
import { getKanjiBatchAsync } from "./furigana-db";
import { goesPastNoun } from "./noun-before-particle";
import { NUMERAL } from "./numerals";
import { comparableReading } from "./old-kana";
import {
  fullSpelling,
  isByFullSpelling,
  isNounInstead,
  nounBeforeSuru,
  nounsEndingIn,
  withoutShortRivals,
} from "./short-okurigana";
import { isNoFormHere } from "./form-in-place";
import { nounsBeforeToru, TE_ORU_REASON } from "./te-oru";
import { mayBeSuffixAndMore } from "./suffix-behind-noun";
import { makeWordBoundaries } from "./word-boundaries";
import type { ReaderBookmarkMembership } from "./types";
import {
  bareKunReadings,
  entriesMeantBy,
  entryInflects,
  isClearlyFormOf,
  isPhraseAsWritten,
  isRatherNoun,
} from "./usage";
import {
  BEFORE_TOO_MUCH,
  endsInsideChan,
  isGreeting,
  isSeveralWordsHere,
  isSeveralWordsInKana,
  lengthsOfIruKa,
  mataAndWord,
  mayBeCutBehindLetter,
  mayBeSeveralWords,
  takesFromZaruWoEnai,
  withoutWordAndParticle,
} from "./word-and-particle";

const BATCH_SIZE = 500;
/** What a run of text can have in front that makes its first kanji the end of a noun: ％, or 旋 as an entity. */
const MAY_END_NOUN = /[\p{Script=Han}ァ-ヺーA-Za-zＡ-Ｚａ-ｚ0-9０-９%％]/u;
const MAX_SURFACE_LENGTH = 10;

/**
 * What a ruby holds besides its text: the reading, and the `<rp>` brackets no
 * browser shows. The page's `textWalker` skips the same two.
 */
function opensRubyNote(html: string, at: number): boolean {
  return /^<r[tp][ >]/.test(html.slice(at, at + 4));
}

function closesRubyNote(html: string, at: number): boolean {
  return /^<\/r[tp]>/.test(html.slice(at, at + 5));
}

/** Dots over a word are for emphasis, 言葉《・・》, and say nothing about how it is read. */
const HAS_KANA = /[ぁ-ゖァ-ヺ]/;

/**
 * One run of visible Japanese characters, and where each of them starts in
 * the HTML. The indices are what lets a placement be rendered back into the
 * markup it came from.
 */
interface VisibleRun {
  chars: string[];
  at: number[];
  ruby: Ruby[];
  /** The character in front of it in the same block, the ％ of 10％減, or nothing. */
  inFront: string;
}

/** A reading that the page shows over some characters of a run. */
interface Ruby {
  start: number;
  length: number;
  reading: string;
}

/**
 * The visible text, as runs of Japanese characters that a word could span.
 *
 * A run stops at a non-Japanese character and at the end of a block, because
 * no word crosses either. `<rt>` and `<rp>` are skipped — neither is text on
 * the page — and an entity ends a run, because the character it renders as is
 * not one this scanner can see.
 */
function extractVisibleRuns(html: string): VisibleRun[] {
  const runs: VisibleRun[] = [];
  let run: string[] = [];
  let at: number[] = [];
  let ruby: Ruby[] = [];
  /** The character before this place, and the one that was before the run when it began. */
  let before = "";
  let inFront = "";
  let noteDepth = 0;
  /** Where in the run the characters begin that the next `<rt>` is over, and what it has said so far. */
  let baseStart: number | null = null;
  let reading: string | null = null;
  /** お of お金, which is of the word and its reading, though only 金 has one over it. */
  let front = "";
  /** The reading before, in the same `<ruby>`. */
  let last: Ruby | null = null;
  let i = 0;

  const endRun = () => {
    if (run.length > 0) runs.push({ chars: run, at, ruby, inFront });
    run = [];
    at = [];
    ruby = [];
    baseStart = null;
  };

  while (i < html.length) {
    const ch = html[i];
    if (ch === "<") {
      if (html.startsWith("</p>", i) || html.startsWith("</div>", i)) {
        endRun();
      }
      if (BREAKS_LINE.test(/^<\/?([a-z][a-z0-9]*)/i.exec(html.slice(i, i + 12))?.[1] ?? "")) {
        before = "";
      }
      if (html.startsWith("<ruby", i)) {
        front = /^<ruby data-front="([^"]*)"/.exec(html.slice(i, i + 40))?.[1] ?? "";
        // With a mark between them, as ・ is, the kana are of another run.
        baseStart = front.length > run.length ? null : run.length - front.length;
        last = null;
      }
      if (html.startsWith("</ruby>", i)) baseStart = null;
      if (opensRubyNote(html, i)) {
        if (html.startsWith("<rt", i)) reading = "";
        const close = html.indexOf(">", i);
        i = close >= 0 ? close + 1 : i + 1;
        noteDepth++;
        continue;
      }
      if (closesRubyNote(html, i)) {
        if (reading !== null && baseStart !== null) {
          const said = front + decodeHtmlEntities(reading).replace(/\s/g, "");
          front = "";
          if (HAS_KANA.test(said) && run.length > baseStart) {
            last = { start: baseStart, length: run.length - baseStart, reading: said };
            ruby.push(last);
          } else if (HAS_KANA.test(said) && last && last.start + last.length === baseStart) {
            // <rb>東</rb><rb>京</rb><rt>とう</rt><rt>きょう</rt>
            last.reading += said;
          }
          baseStart = run.length;
        }
        reading = null;
        i += 5;
        noteDepth = Math.max(0, noteDepth - 1);
        continue;
      }
      const close = html.indexOf(">", i);
      i = close >= 0 ? close + 1 : i + 1;
      continue;
    }
    if (noteDepth > 0) {
      if (reading !== null) reading += ch;
      i++;
      continue;
    }
    if (ch === "&") {
      const semi = html.indexOf(";", i);
      if (semi >= 0 && semi - i <= 8) {
        endRun();
        before = [...decodeHtmlEntities(html.slice(i, semi + 1))].at(-1) ?? "";
        i = semi + 1;
        continue;
      }
    }
    if (!isJapaneseTextAt(html, i)) {
      endRun();
      before = ch;
      i++;
      continue;
    }
    if (run.length === 0) inFront = before;
    run.push(ch);
    at.push(i);
    i++;
  }
  endRun();

  return runs;
}

async function extractBookmarkCandidateSurfaces(runs: VisibleRun[]): Promise<Set<string>> {
  const giveWay = givingWay();
  const surfaces = new Set<string>();
  for (const { chars } of runs) {
    await giveWay();
    for (let i = 0; i < chars.length; i++) {
      const end = Math.min(chars.length, i + MAX_SURFACE_LENGTH);
      for (let j = i + 1; j <= end; j++) surfaces.add(chars.slice(i, j).join(""));
    }
  }
  return surfaces;
}

type BookmarkSurfaceRow = {
  text: string;
  entry_id: number;
};

type KanjiFormRow = {
  entry_id: number;
  text: string;
  common: number;
  tags: string | null;
};

type EntryRow = {
  id: number;
  common: number;
  jlpt_level: number | null;
};

type SenseRow = {
  entry_id: number;
  part_of_speech: string | null;
  misc: string | null;
};

/** What `usage.ts` asks about an entry. */
interface PageEntry {
  id: number;
  common: boolean;
  jlptLevel: number | null;
  kanji: { text: string; common: boolean }[];
  kana: { text: string }[];
  senses: { partOfSpeech: string[]; misc: string | null }[];
}

/** `senses.part_of_speech` and `kanji.tags` are both JSON arrays of tags. */
function readPosTags(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((tag): tag is string => typeof tag === "string")
      : [];
  } catch {
    return [];
  }
}

/** Or half of one, as the runs are read by code unit and hold no other pairs. */
function isKanjiChar(ch: string): boolean {
  return ch[0] === "々" || /^[\ud840-\udfff]/.test(ch) || isKanjiAt(ch, 0);
}

/** A one-character stretch that is no word at all still has to be crossed. */
const UNKNOWN_CHAR_SCORE = -1;

/**
 * The kana strings that are grammar far more often than they are the word the
 * dictionary spells with those kanji: the formal nouns (形式名詞) and the
 * particles and conjunctions that happen to have a kanji form.
 *
 * A kana match of an entry the dictionary writes in kanji used to be dropped
 * outright, so that a bookmarked 事 would not light up every こと, or 殻 every
 * から. That caught the whole language with it: a reader who saves ふすま,
 * よほど, せいぜい or くくる got no highlight at all, because kana is simply how
 * those words are written.
 *
 * `uk` cannot sort them — 事 carries it and 襖 does not — so the class is named
 * here instead. It is closed and short, and the test file holds a guard for
 * every member. Ordinary nouns that merely appear in kana sometimes (ひと, なか,
 * まえ) are deliberately absent: they mean the noun when a page writes them,
 * and the ambiguity check in the accept loop covers the rest.
 */
const GRAMMATICALISED_KANA: ReadonlySet<string> = new Set([
  // Formal nouns.
  "こと",
  "もの",
  "とき",
  "ところ",
  "わけ",
  "ため",
  "ほう",
  "うち",
  "まま",
  "とおり",
  "はず",
  "ゆえ",
  "かぎり",
  "よう",
  // Particles and conjunctions with a kanji form nobody writes.
  "から",
  "まで",
  "ほど",
  "など",
  "だけ",
  "ばかり",
  "くらい",
  "ぐらい",
  "より",
  "しか",
  "さえ",
  "こそ",
  "ながら",
  "のに",
  "ので",
]);

/**
 * The kana readings among `wordRows` that are purely Sino-Japanese.
 *
 * A word written bare in kana is evidence the page means it only when kana is
 * a way that word is written. For a kun reading it is — 俺/おれ, 襖/ふすま,
 * 親父/おやじ, 入る/はいる are all ordinary spellings. An on reading is not: it
 * is a two-mora syllable shared with half the language, so 過渡 lights up every
 * か+と, 茶 every ては contraction, 労 every volitional ろう and 内科 every
 * ない+か. Measured over bocchan: this is the whole of the junk the kana gate
 * let through, and it costs none of the words a reader actually saved.
 *
 * What it does not catch is a kun reading that is also a boundary — 宝/たから
 * over た+から, 高/だか over だ+か. Those need the line read as a whole, which
 * is the analyzer the tap side is waiting for too.
 */
function findOnyomiOnlyKanaReadings(
  kanjiByLiteral: Map<string, ReaderKanjiCharacter>,
  wordRows: Map<string, { entryId: number; via: "kanji" | "kana" }[]>,
  entryIdsWithKanji: ReadonlySet<number>,
  entryKanjiForms: ReadonlyMap<number, string[]>,
): Set<string> {
  const onyomiOnly = new Set<string>();
  for (const [reading, rows] of wordRows) {
    for (const { entryId, via } of rows) {
      if (via !== "kana" || !entryIdsWithKanji.has(entryId)) continue;
      const forms = entryKanjiForms.get(entryId) ?? [];
      if (forms.length === 0) continue;
      // Every spelling has to be on-reading. One kun spelling and the kana is
      // a way the word is written. Plain, as せいぜい and だんだん are written so.
      const everyFormIsOnyomi = forms.every(
        (kanjiForm) =>
          classifyReaderReadingPattern({
            kanjiForm,
            kanaForm: reading,
            kanjiByLiteral,
            isPlain: true,
          }) === "mostly_onyomi",
      );
      if (everyFormIsOnyomi) onyomiOnly.add(`${entryId}\u0000${reading}`);
    }
  }
  return onyomiOnly;
}

const PARTICLES_IN_A_PHRASE = new Set("はがをもにでとのへや");

/**
 * A formal noun carrying a case particle is still grammar: ことに in
 * 「ことにする」 is こと + に, not the adverb 殊に.
 *
 * Suffixing is tested rather than prefixing because a prefix test swallows
 * real words — はずかしい starts with はず, ようやく with よう, ものすごい with
 * もの, and all three are words a reader may well save.
 */
const CASE_PARTICLES = ["に", "で", "は", "も", "が", "を", "の", "と", "へ"] as const;

function isGrammaticalisedKana(surface: string): boolean {
  if (GRAMMATICALISED_KANA.has(surface)) return true;
  return CASE_PARTICLES.some(
    (particle) =>
      surface.endsWith(particle) &&
      GRAMMATICALISED_KANA.has(surface.slice(0, surface.length - particle.length)),
  );
}

/** What `segmentRun` asks of a surface besides whether it is a word. */
export interface KnownSurfaces {
  /** Whether it is a form of a verb or an adjective, 寝なければ, and not of a phrase, 気がいい. */
  isForm: (text: string, start: number, end: number) => boolean;
  /** Whether it is a common word as it is written, 事故. */
  isCommon: (surface: string) => boolean;
  /** Whether a word in kana is cut out of the words of the page, 蟇 がま in 全てがまた, by the division that a tap asks. */
  isCutOut: (text: string, start: number, end: number) => boolean;
}

const NOTHING_KNOWN: KnownSurfaces = {
  isForm: () => false,
  isCommon: () => false,
  isCutOut: () => false,
};

/** Kana that look like a word around ない and こと: 時間|が|ない is no がな, 大事|は|ない no はな, 彼女|の|こと no のこ and ない|です no ないで. */
const CUTS_NAI_OR_KOTO =
  /^(?:ないで(?=す(?![まみむめん]))|[はが]な(?=い|く(?!て?る)|か[っろ]|け[れり])|のこ(?=と))/;

/** A longer stretch of text is divided in parts around a word, as a tap does it, and not anew for each of its words. */
const DIVIDED_AS_ONE = 60;

/** How many kana an ending has at most before the split need not look for it, なければ. */
const LONGEST_ENDING = 5;
/** And how many stand between the kanji and what is not the stem any more, 帰ら and 暖かけ. */
const LONGEST_STEM = 2;

/**
 * Split a run into words, left to right, by the split that explains the most
 * characters with the fewest words.
 *
 * Longest-match alone is not enough — it reads 会ってからずっと as から|ず + っ
 * + と, because からず is the negative of 刈る and so "a word". Scoring a token
 * by the SQUARE of its length makes から + ずっと (4 + 9) beat からず + っ + と
 * (9 + 1 + 1), and the preference generalises: two long words beat three
 * short ones that happen to exist in a dictionary of 170,000 entries.
 *
 * `best[i]` depends on the whole suffix after `i`, so without the kanji-run
 * rule below a stretch of text can move a boundary far ahead of itself: in
 * 植物の名前に詳しかった, 物の名 + 前に scored 9 + 4 against 物 + の + 名前 at
 * 1 + 1 + 4 and took 植物 apart, which stopped a saved 植物 being painted at
 * all. The same sentence ending at 名前だ segmented it correctly.
 */
export function segmentRun(
  run: string[],
  isWord: (surface: string, before: string, after: string) => boolean,
  known: KnownSurfaces = NOTHING_KNOWN,
): number[] {
  const n = run.length;
  // Joined once: slicing the array and joining per candidate is most of the
  // cost of the pass.
  const text = run.join("");
  /** How many characters are before each code unit: 𠮟 is one, though two units long. */
  const count = new Array<number>(n + 1).fill(0);
  for (let i = 0; i < n; i++) count[i + 1] = count[i] + (isInsidePair(text, i + 1) ? 0 : 1);
  const best = new Array<number>(n + 1).fill(Number.NEGATIVE_INFINITY);
  const take = new Array<number>(n + 1).fill(1);
  best[n] = 0;

  // Where the stretch of unbroken kanji holding each character ends, exclusive,
  // and where the next kanji after any point is.
  const kanjiRunEnd = new Array<number>(n).fill(-1);
  for (let i = 0; i < n; ) {
    if (!isKanjiChar(run[i])) {
      i += 1;
      continue;
    }
    let end = i;
    while (end < n && isKanjiChar(run[end])) end += 1;
    for (let at = i; at < end; at++) kanjiRunEnd[at] = end;
    i = end;
  }
  const nextKanji = new Array<number>(n + 1).fill(n);
  for (let i = n - 1; i >= 0; i--) nextKanji[i] = isKanjiChar(run[i]) ? i : nextKanji[i + 1];

  const kanjiRunStart = new Array<number>(n).fill(-1);
  for (let i = 0; i < n; i++) {
    if (kanjiRunEnd[i] !== -1)
      kanjiRunStart[i] = i > 0 && kanjiRunEnd[i - 1] !== -1 ? kanjiRunStart[i - 1] : i;
  }
  /** The whole run of kanji around `i`, where it is a common compound: 天気. */
  const isInCommonCompound = (i: number) => {
    const [from, to] = [kanjiRunStart[i], kanjiRunEnd[i]];
    return (
      from !== -1 &&
      from < i &&
      to - from <= MAX_SURFACE_LENGTH &&
      known.isCommon(text.slice(from, to))
    );
  };

  /** The same where it is listed at all, 意味深. */
  const isInsideCompound = (i: number, end: number) => {
    const from = kanjiRunStart[i];
    return from !== -1 && from < i && isWord(text.slice(from, end), "", "");
  };

  /** Where the word begins that has its last kanji at `last`: 話 in 電話して is no form of 話す, but 寝 in 毎日寝なければ is one of 寝る. */
  const startsOfForm = (last: number): number[] => {
    const from = kanjiRunStart[last];
    for (let at = last - 1; at >= Math.max(from, last - 3); at--)
      if (isWord(text.slice(at, last + 1), "", "")) return [from];
    return from === last ? [from] : [from, last];
  };

  /** なければならない may not begin inside 寝なければ or 帰らなければ, nor たまえ inside 来た, but てもいい does behind 食べ. */
  const isInsideForm = (i: number) => {
    if (kanjiRunEnd[i] !== -1) return false;
    let last = i - 1;
    while (last >= 0 && last >= i - LONGEST_STEM && kanjiRunEnd[last] === -1) last--;
    if (last < 0 || kanjiRunEnd[last] === -1) return false;
    return startsOfForm(last).some((from) => {
      if (known.isForm(text, from, i)) return false;
      for (
        let to = i + 1;
        to <= Math.min(n, i + LONGEST_ENDING) && kanjiRunEnd[to - 1] === -1;
        to++
      )
        if (known.isForm(text, from, to) && !takesFromZaruWoEnai(text, from, to)) return true;
      return false;
    });
  };

  /** その事 may not end inside 事故, nor 御用 inside 用件. A count does, ３年 in ３年後, but not ２時 in ２時間. */
  const endsInsideCompound = (i: number, end: number) => {
    if (end >= n || kanjiRunEnd[end] === -1 || kanjiRunEnd[end - 1] === -1) return false;
    if (kanjiRunEnd[i] !== -1 && run[i] !== "御") return false;
    const from = kanjiRunEnd[i] === -1 ? kanjiRunStart[end] : i + 1;
    const compound = text.slice(from, kanjiRunEnd[end]);
    if (from >= end || (NUMERAL.test(run[i]) && counterAtStart(compound) !== compound))
      return false;
    return known.isCommon(compound);
  };

  for (let i = n - 1; i >= 0; i--) {
    // 気がいい may not begin inside 天気, nor 話をする inside 電話, but 食べた does in 朝食べた.
    const tooMuch = BEFORE_TOO_MUCH.exec(text.slice(i, i + MAX_SURFACE_LENGTH))?.[0];
    const isCutBeforeTooMuch = !!tooMuch && isInsideCompound(i, i + tooMuch.length - "すぎ".length);
    const mayNotLeaveCompound = isInCommonCompound(i) || isCutBeforeTooMuch;
    const mayNotBegin = isInsideForm(i);
    // A word may begin part-way through a run of kanji — 大学生活 is 大学 +
    // 生活 — and it may trail off into its own okurigana — 毎朝励み is 毎朝 +
    // 励み. What it may not do is reach on into the NEXT kanji, because that
    // fuses two words: 物の名 in 植物の名前 starts inside 植物 and swallows 名.
    // The painter's version of the tap's rule that a span may not start inside
    // a word.
    const startsInsideKanjiRun = i > 0 && kanjiRunEnd[i] !== -1 && isKanjiChar(run[i - 1]);
    const mayNotReachPast = startsInsideKanjiRun ? nextKanji[kanjiRunEnd[i]] : n;
    // Longest first, so that a tie goes to the longer word: 台所 + で and
    // 台 + 所で score the same, and the page means 台所.
    for (let length = Math.min(MAX_SURFACE_LENGTH, n - i); length >= 1; length--) {
      if (i + length > mayNotReachPast) continue;
      const piece = text.slice(i, i + length);
      const size = count[i + length] - count[i];
      if (size > 1) {
        if (mayNotBegin) continue;
        if (mayNotLeaveCompound && i + length > kanjiRunEnd[i]) {
          // 人らしい is an adjective, but not in 旅人らしい, nor is 悪すぎる a word in 最悪すぎる.
          const isOfCompound = isCutBeforeTooMuch || text.startsWith("らし", kanjiRunEnd[i]);
          if (isOfCompound || !known.isForm(text, i, i + length)) continue;
        }
        if (endsInsideCompound(i, i + length)) continue;
        if (takesFromZaruWoEnai(text, i, i + length)) continue;
        if (endsInsideChan(piece, text.slice(i + length))) continue;
        if (cutsNumberedWord(piece, text.slice(i + length))) continue;
        if (goesPastNoun(piece, text.slice(i + length), () => text.slice(0, i))) continue;
      }
      let score: number;
      if (isWord(piece, run[i - 1] ?? "", text.slice(i + length, i + length + 4)))
        // One that is cut out of others is worse than its letters: 全て|が|また, and not 全て|がま|た.
        score = size > 1 && known.isCutOut(text, i, i + length) ? size - 0.1 : size * size;
      else if (size === 1 && !isInsidePair(text, i + length)) score = UNKNOWN_CHAR_SCORE;
      else continue;
      const total = score + best[i + length];
      if (total > best[i]) {
        best[i] = total;
        take[i] = length;
      }
    }
  }

  const lengths: number[] = [];
  for (let i = 0; i < n; i += take[i]) lengths.push(take[i]);
  return lengths;
}

/** A surface as it stands in one or more places, with all that can decide which word it is there. */
interface Standing {
  surface: string;
  /** No noun in front and no kanji or number beside it, so that a lone kanji is a word of its own. */
  alone: boolean;
  /** Short spellings that it is no form of there, 動す in 旋動した and 始る in 開始って. */
  nounInsteadOf: readonly string[];
  /**
   * The readings that the page shows over all of it, more than one where the text stands again. In a
   * phrase that has none, the one that the dictionary gives it.
   */
  shown: readonly string[];
  /** `entryId\0word` for each entry that it cannot be here. */
  refused: ReadonlySet<string>;
}

/** A word or the particle of a phrase, with its reading there: 間 is ま in 間に合う. */
interface PhrasePart {
  text: string;
  reading: string | null;
}

/** Where in its run a confirmable surface sits. Offsets are UTF-16 units. */
interface RunOccurrence {
  start: number;
  length: number;
  standing: Standing;
}

const KANJI_OR_NUMBER = /[々㐀-䶿一-鿿豈-\ufaff\ud840-\udfff0-9０-９]/;
/** Kana in front too: 中 is ちゅう in ダイエット中. */
const KATAKANA = /[ァ-ヺー-ヿ]/;

/** The reading shown over a piece of a run, or null where a kanji in it has none of its own. */
function shownReading(
  chars: string[],
  ruby: ReadonlyMap<number, Ruby>,
  start: number,
  length: number,
): string | null {
  if (ruby.size === 0) return null;
  let reading = "";
  for (let at = start; at < start + length; ) {
    const note = ruby.get(at);
    if (note ? at + note.length > start + length : KANJI_OR_NUMBER.test(chars[at])) return null;
    reading += note?.reading ?? chars[at];
    at += note?.length ?? 1;
  }
  return toHiragana(reading);
}

/**
 * Where the page actually says a word, as opposed to where its characters
 * could spell one.
 *
 * A bookmark is painted only at one of these. Four shapes count: the word
 * itself; the noun a suru verb was built from, because that is the bookmark
 * the reader saved (勧誘 in 勧誘される); the leading half of an all-kanji
 * compound, because 岩盤浴 contains the word 岩盤 while 欲しかった does not
 * contain 欲し; and the words of a phrase, 雨 and 降った in 雨が降った.
 *
 * Keyed by the run's text rather than by a position on the page: `segmentRun`
 * is a pure function of the run, so the same characters always segment the
 * same way, and the painter can look its own runs up by text instead of
 * trusting that two different scanners counted to the same number.
 */
async function confirmRuns(
  html: string,
  runs: VisibleRun[],
  isWord: (surface: string, before: string, after: string) => boolean,
  nounsInsteadOf: (surface: string, before: string, onPage: string) => readonly string[],
  partsOfPhrase: (token: string, before: string) => PhrasePart[],
  refusedAt: (standing: Omit<Standing, "refused">) => ReadonlySet<string>,
  known: KnownSurfaces,
  isReadSo: (surface: string, reading: string) => boolean,
): Promise<Map<string, RunOccurrence[]>> {
  const giveWay = givingWay();
  const standings = new Map<string, Standing>();
  const occurrences = new Map<string, RunOccurrence[]>();
  const rubiesOf = new Map<string, Map<number, Ruby>[]>();
  const placesOf = new Map<string, number[][]>();
  const inFrontOf = new Map<string, string>();
  for (const { chars, at, ruby, inFront } of runs) {
    const text = chars.join("");
    const byStart = new Map(ruby.map((one) => [one.start, one]));
    rubiesOf.set(text, [...(rubiesOf.get(text) ?? []), byStart]);
    placesOf.set(text, placesOf.get(text) ?? []);
    placesOf.get(text)!.push(at);
    // 減した stands behind ％ in one place and alone in another: then neither is marked for the verb.
    inFrontOf.set(text, (inFrontOf.get(text) ?? "") + inFront);
  }
  for (const [runText, rubies] of rubiesOf) {
    await giveWay();
    const chars = runText.split("");
    const inFront = MAY_END_NOUN.exec(inFrontOf.get(runText) ?? "")?.[0] ?? "";
    const found: RunOccurrence[] = [];
    const confirm = (start: number, length: number, listedReading: string | null = null) => {
      const surface = runText.slice(start, start + length);
      const [before = "", after = ""] = [chars[start - 1], chars[start + length]];
      // The run ends before the mark that says so, and 今日は、 is the same run as 今日は。 is.
      const isToday = (at: number[]) =>
        isSeveralWordsHere(surface, "", characterBehind(html, at[start + length - 1] + 1));
      if (isGreeting(surface) && placesOf.get(runText)!.some(isToday)) return;
      const alone = !KANJI_OR_NUMBER.test(before + after) && !KATAKANA.test(before);
      const nounInsteadOf = nounsInsteadOf(
        surface,
        start === 0 ? inFront : runText.slice(Math.max(0, start - 3), start),
        runText.slice(start, start + length + 4),
      );
      const readings = rubies.map((ruby) => shownReading(chars, ruby, start, length));
      const onPage = [...new Set(readings.filter((reading) => reading !== null))].sort();
      const shown = onPage.length > 0 || listedReading === null ? onPage : [listedReading];
      const key = [surface, alone, nounInsteadOf.join(), ...shown].join("\u0000");
      let standing = standings.get(key);
      if (!standing) {
        const known = { surface, alone, nounInsteadOf, shown };
        standing = { ...known, refused: refusedAt(known) };
        standings.set(key, standing);
      }
      found.push({ start, length, standing });
    };
    let at = 0;
    const isWordHere = (piece: string, before: string, after: string) =>
      isWord(piece, before || inFront, after);
    /** 君 and たち, where the page shows くん over it: 君たち is きみたち. So 中 and には, 上 and では and 時 and には. */
    const suffixAndMore = (start: number, word: string, after: string): number[] | null => {
      if (!isKanjiChar(word[0]) || !mayBeSuffixAndMore(word, after)) return null;
      const readings = rubies.flatMap(
        (ruby) => shownReading(chars, ruby, start, word.length) ?? [],
      );
      if (readings.length === 0 || readings.some((reading) => isReadSo(word, reading))) return null;
      return [1, ...segmentRun(chars.slice(start + 1, start + word.length), isWord)];
    };
    const lengths = segmentRun(chars, isWordHere, known);
    let from = 0;
    const words = lengths.flatMap((length) => {
      const end = from + length;
      const [before, word, after] = [
        runText.slice(0, from),
        runText.slice(from, end),
        runText.slice(end),
      ];
      from = end;
      return (
        lengthsOfIruKa(word, before, after) ?? suffixAndMore(end - length, word, after) ?? [length]
      );
    });
    for (const length of words) {
      const token = runText.slice(at, at + length);
      confirm(at, length);

      for (const { word, reasons } of deinflect(token)) {
        if (!reasons.includes(SURU_NOUN_REASON)) continue;
        if (token.startsWith(word) && word.length < token.length) confirm(at, word.length);
      }

      // 人の子 before 供 is cut out of 子供, and holds no 子.
      const goesOn = isKanjiChar(token.slice(-1)) && isKanjiChar(chars[at + length] ?? "");
      let inside = at;
      const before = /.$/su.exec(runText.slice(0, at))?.[0] ?? "";
      for (const { text, reading } of goesOn ? [] : partsOfPhrase(token, before)) {
        confirm(inside, text.length, reading);
        inside += text.length;
      }

      // From two characters, never one: a single bookmarked kanji would
      // otherwise light inside every compound that starts with it — 弱 in
      // 弱虫, 数 in 数学, 病 in 病気 — which is the noise this is here to stop.
      if (length > 2 && [...token].every(isKanjiChar)) {
        for (let head = 2; head < length; head++) {
          const start = token.slice(0, head);
          if ([...start].length > 1 && isWord(start, before, "")) confirm(at, head);
        }
      }

      at += length;
    }
    occurrences.set(runText, found);
  }
  return occurrences;
}

/** The spans to paint inside one visible run, disjoint and left to right. */
export interface BookmarkRunPlacements {
  run: string;
  /** `[start, length]` pairs in UTF-16 units from the start of the run. */
  spans: [number, number][];
}

/** The same with the saved words that each span is painted for. */
export interface BookmarkPlacements extends BookmarkRunPlacements {
  words: BookmarkSurfaceProvenance[][];
}

/**
 * The occurrences of the surfaces the accept loop admitted, as spans.
 *
 * Longest first where two start at the same character, which is what the
 * painter used to do with a surface list sorted by length: 助手席 beats 助手.
 * Filtering BEFORE this, not after, is what stops an unsaved 岩盤浴 from
 * covering the 岩盤 that is saved.
 */
function placeAccepted(
  occurrences: Map<string, RunOccurrence[]>,
  accepted: ReadonlyMap<Standing, BookmarkSurfaceProvenance[]>,
): BookmarkPlacements[] {
  const placements: BookmarkPlacements[] = [];
  for (const [run, found] of occurrences) {
    const wanted = found
      .filter((occurrence) => accepted.has(occurrence.standing))
      .sort((a, b) => a.start - b.start || b.length - a.length);
    const spans: [number, number][] = [];
    const words: BookmarkSurfaceProvenance[][] = [];
    let painted = 0;
    for (const { start, length, standing } of wanted) {
      if (start < painted) continue;
      spans.push([start, length]);
      words.push(accepted.get(standing)!);
      painted = start + length;
    }
    if (spans.length > 0) placements.push({ run, spans, words });
  }
  return placements;
}

/** Why one surface is highlighted: the bookmarked entry and the path to it. */
export interface BookmarkSurfaceProvenance {
  entryId: number;
  /** The deinflected form that was found in the dictionary. */
  word: string;
  /** The deinflection path, outermost first. Empty when matched as written. */
  reasons: string[];
  /** Which table the word was found in. */
  via: "kanji" | "kana";
}

/**
 * Whether the entry can take the inflection that reached it.
 *
 * This is the difference between "these characters could be that word" and
 * "these characters are that word inflected": している is a legal te-iru only
 * if the entry is a verb, and 汁 is a noun, so the page's する is not 汁.
 */
export function entryAdmitsInflection(candidateMask: number, entryMask: number): boolean {
  return candidateMask === ANY_TYPE_MASK || (candidateMask & entryMask) !== 0;
}

/** Everything one pass of the matcher found: what to paint, and why. */
export interface BookmarkMatch {
  /** Why each surface is painted — the bookmarked entry and the path to it. */
  provenance: Map<string, BookmarkSurfaceProvenance[]>;
  /** Where to paint, per visible run. */
  placements: BookmarkPlacements[];
}

const noMatch = (): BookmarkMatch => ({ provenance: new Map(), placements: [] });

/**
 * Everything about one piece of the page that does not depend on what is
 * bookmarked: what each stretch of characters could be, which entries those
 * words belong to, and where the page says a word.
 *
 * Working this out is nearly the whole cost of a match — deinflecting every
 * substring of the page is ~50ms per 4,000 characters before a single row is
 * read — and none of it changes when a bookmark is added or removed. Holding
 * it is what lets the reader repaint on a toggle instead of re-reading the
 * page.
 */
export interface BookmarkAnalysis {
  wordRows: Map<string, { entryId: number; via: "kanji" | "kana" }[]>;
  wordToSurfaces: Map<
    string,
    { surface: string; inflected: boolean; reasons: string[]; typeMask: number }[]
  >;
  entryTypeMasks: Map<number, number>;
  commonEntryIds: Set<number>;
  entryIdsWithKanji: Set<number>;
  /** `entryId\0reading` for each kana reading that is purely Sino-Japanese. */
  onyomiOnlyKanaReadings: Set<string>;
  occurrences: Map<string, RunOccurrence[]>;
}

const emptyAnalysis = (): BookmarkAnalysis => ({
  wordRows: new Map(),
  wordToSurfaces: new Map(),
  entryTypeMasks: new Map(),
  commonEntryIds: new Set(),
  entryIdsWithKanji: new Set(),
  onyomiOnlyKanaReadings: new Set(),
  occurrences: new Map(),
});

/**
 * The matcher's reading of the page, before anything is known about what is
 * saved. `matchAnalysedBookmarks` turns it into highlights.
 */
export function analyseHtmlForBookmarks(
  dictDb: ReaderSqlDb,
  html: string,
): Promise<BookmarkAnalysis> {
  return analyseRuns(dictDb, html, extractVisibleRuns(html));
}

/** Runs that were analysed together, each by its text, with what decided about it beside that. */
interface AnalysedRuns {
  analysis: BookmarkAnalysis;
  settings: ReadonlyMap<string, string>;
}
/** A page that grows and is let go of, without asking the dictionary again about what stays. */
export type PageAnalysis = readonly AnalysedRuns[];

/** What `confirmRuns()` goes by beside the text of a run, over all places where that text stands. */
function settingOf(html: string, runs: VisibleRun[]): string {
  const text = runs[0].chars.join("");
  // A run goes on over a line break, which is an end for what is behind a greeting.
  const behindGreetings = ({ at }: VisibleRun) =>
    at
      .filter((_, i) => i >= 2 && isGreeting(text.slice(i - 2, i + 1)))
      .map((place) => characterBehind(html, place + 1))
      .join("\0");
  return JSON.stringify([
    MAY_END_NOUN.exec(runs.map(({ inFront }) => inFront).join(""))?.[0],
    [...new Set(runs.map(({ ruby }) => JSON.stringify(ruby)))].sort(),
    [...new Set(runs.map(behindGreetings))].sort(),
  ]);
}

export async function analysePage(
  dictDb: ReaderSqlDb,
  html: string,
  earlier: PageAnalysis = [],
): Promise<PageAnalysis> {
  const runsOf = new Map<string, VisibleRun[]>();
  for (const run of extractVisibleRuns(html)) {
    const text = run.chars.join("");
    const same = runsOf.get(text);
    if (same) same.push(run);
    else runsOf.set(text, [run]);
  }
  const unknown = new Map([...runsOf].map(([text, runs]) => [text, settingOf(html, runs)]));
  const kept = earlier.flatMap(({ analysis, settings }) => {
    const same = [...settings].filter(([text, setting]) => unknown.get(text) === setting);
    for (const [text] of same) unknown.delete(text);
    return same.length > 0 ? [{ analysis, settings: new Map(same) }] : [];
  });
  if (unknown.size === 0) return kept;
  const runs = [...unknown.keys()].flatMap((text) => runsOf.get(text)!);
  return [...kept, { analysis: await analyseRuns(dictDb, html, runs), settings: unknown }];
}

/** The highlights on a page, as `matchAnalysedBookmarks` finds them. */
export const matchPage = (
  page: PageAnalysis,
  bookmarks: ReaderBookmarkMembership,
): BookmarkPlacements[] =>
  page.flatMap(({ analysis, settings }) => {
    const isThere = ([text]: [string, RunOccurrence[]]) => settings.has(text);
    const occurrences = new Map([...analysis.occurrences].filter(isThere));
    return matchAnalysedBookmarks({ ...analysis, occurrences }, bookmarks).placements;
  });

/** A word of a run as the marks cut it, with the reading that the page shows over it. */
export interface WordOfRun {
  start: number;
  length: number;
  reading: string | null;
}

const KATAKANA_STRETCH = /[ァ-ヺー-ヿ]{2,}/g;

/**
 * The words of each run of a page, saved or not, by the text of the run. They are the ones that a mark
 * would be on. Only a name that the dictionary of words lacks would be in pieces, as nobody can mark
 * it, and is put together: what is under one reading, 佐藤, and katakana of which the cut leaves a
 * single one, ハ, ー, マ, イオ and ニー.
 */
export async function wordsOfRuns(
  dictDb: ReaderSqlDb,
  html: string,
): Promise<Map<string, WordOfRun[]>> {
  const words = new Map<string, WordOfRun[]>();
  const visible = new Map(extractVisibleRuns(html).map((run) => [run.chars.join(""), run]));
  for (const { analysis } of await analysePage(dictDb, html)) {
    for (const [text, found] of analysis.occurrences) {
      const { chars, ruby } = visible.get(text)!;
      const cut: { start: number; length: number }[] = [];
      let end = 0;
      for (const { start, length } of [...found].sort(
        (a, b) => a.start - b.start || b.length - a.length,
      )) {
        if (start < end) continue;
        cut.push({ start, length });
        end = start + length;
      }
      const inPieces = [...text.matchAll(KATAKANA_STRETCH)]
        .map(({ 0: { length }, index: start }) => ({ start, length }))
        .filter((stretch) => cut.some((one) => one.length === 1 && isWithin(one, stretch)));
      const isInside = (at: number) =>
        [...ruby, ...inPieces].some(({ start, length }) => start < at && at < start + length);
      const whole: typeof cut = [];
      for (const { start, length } of cut) {
        if (whole.length > 0 && isInside(start))
          whole.at(-1)!.length = start + length - whole.at(-1)!.start;
        else whole.push({ start, length });
      }
      const byStart = new Map(ruby.map((one) => [one.start, one]));
      // Not a small っ or a ー that is left over between two words.
      const isWord = ({ start, length }: (typeof cut)[number]) =>
        length > 1 || isKanjiChar(chars[start]) || analysis.wordRows.has(chars[start]);
      words.set(
        text,
        whole.filter(isWord).map(({ start, length }) => {
          return { start, length, reading: shownReading(chars, byStart, start, length) };
        }),
      );
    }
  }
  return words;
}

const isWithin = (
  one: { start: number; length: number },
  other: { start: number; length: number },
) => one.start >= other.start && one.start + one.length <= other.start + other.length;

async function analyseRuns(
  dictDb: ReaderSqlDb,
  html: string,
  runs: VisibleRun[],
): Promise<BookmarkAnalysis> {
  const giveWay = givingWay();
  const candidates = [...(await extractBookmarkCandidateSurfaces(runs))];
  if (candidates.length === 0) return emptyAnalysis();
  // A bookmark is nearly always saved from an inflected form, because that is
  // what the page says and what the tap resolved. Ask the dictionary about the
  // forms behind each candidate, then highlight the candidate as written.
  const wordToSurfaces = new Map<
    string,
    { surface: string; inflected: boolean; reasons: string[]; typeMask: number }[]
  >();
  // The same walk from the other side: what each candidate could be. The
  // segmentation needs this to ask whether a stretch of the page is a word.
  const surfaceCandidates = new Map<
    string,
    { word: string; reasons: string[]; entryMask: number }[]
  >();
  for (const candidate of candidates) {
    await giveWay();
    for (const { word, reasons, entryMask } of deinflect(candidate)) {
      const seenForSurface = surfaceCandidates.get(candidate);
      if (seenForSurface) seenForSurface.push({ word, reasons, entryMask });
      else surfaceCandidates.set(candidate, [{ word, reasons, entryMask }]);
      const found = wordToSurfaces.get(word);
      // A noun that takes する keeps its own extent: 勧誘される is marked on 勧誘,
      // because the word saved was the noun and the conjugation is not part of
      // it. Only this reason, not any prefix: ている and でる also leave a
      // prefix, and trimming those cuts 当|てる out of 当てる.
      const trimmed =
        reasons.includes(SURU_NOUN_REASON) &&
        candidate.startsWith(word) &&
        word.length < candidate.length;
      // A trimmed surface IS the dictionary form, so it is not evidence of an
      // inflection and must not bypass the kana guard below — ことにする would
      // otherwise light every ことに on the page.
      const entry = {
        surface: trimmed ? word : candidate,
        inflected: !trimmed && reasons.length > 0,
        reasons,
        typeMask: entryMask,
      };
      if (found) found.push(entry);
      else wordToSurfaces.set(word, [entry]);
    }
  }
  const words = [...wordToSurfaces.keys()];

  // Which entries each candidate word belongs to. Unfiltered by bookmark:
  // the segmentation below has to know what IS a word, not only what is
  // saved, and these are the same rows the bookmark filter used to consume.
  let wordRows = new Map<string, { entryId: number; via: "kanji" | "kana" }[]>();
  const allEntryIds = new Set<number>();
  const noteRow = (text: string, entryId: number, via: "kanji" | "kana") => {
    allEntryIds.add(entryId);
    const found = wordRows.get(text);
    if (found) found.push({ entryId, via });
    else wordRows.set(text, [{ entryId, via }]);
  };
  const inNewForms = new Map<string, ReturnType<typeof wordInNewForms>>();
  const allSpellings = new Set<string>();
  for (const word of words) {
    await giveWay();
    const inUse = wordInNewForms(word);
    inNewForms.set(word, inUse);
    for (const each of [word, inUse ?? word, fullSpelling(word) ?? word]) allSpellings.add(each);
  }
  const spellings = [...allSpellings];
  for (let i = 0; i < spellings.length; i += BATCH_SIZE) {
    await giveWay();
    const batch = spellings.slice(i, i + BATCH_SIZE);
    const ph = batch.map(() => "?").join(",");
    const [kanjiRows, kanaRows] = await Promise.all([
      dictDb.getAllAsync<BookmarkSurfaceRow>(
        `SELECT text, entry_id FROM kanji WHERE text IN (${ph})`,
        batch,
      ),
      dictDb.getAllAsync<BookmarkSurfaceRow>(
        `SELECT text, entry_id FROM kana WHERE text IN (${ph})`,
        batch,
      ),
    ]);
    for (const row of kanjiRows) noteRow(row.text, row.entry_id, "kanji");
    for (const row of kanaRows) noteRow(row.text, row.entry_id, "kana");
  }
  /** 讀者 is in the dictionary as 読者, and what the dictionary says of that spelling holds for it. */
  const listedAs = new Map<string, string>();
  for (const [word, inUse] of inNewForms) {
    if (inUse && wordRows.has(inUse) && !wordRows.has(word)) listedAs.set(word, inUse);
    const full = fullSpelling(word);
    if (full && wordRows.has(full)) listedAs.set(word, full);
  }
  // 集る has the rows of 集まる beside its own, たかる, which a page can show over it.
  for (const [word, inUse] of listedAs) {
    const rows = [...wordRows.get(inUse)!, ...(wordRows.get(word) ?? [])];
    wordRows.set(word, [...new Map(rows.map((row) => [row.entryId + row.via, row])).values()]);
  }

  // The part of speech of every entry any candidate reached. Any sense
  // licensing the inflection is enough: 勉強 is n,vs, and asking every sense
  // to admit it would delete every suru verb. The tags are gathered first and
  // mapped once, because `exp` alone means "no class is recorded" and that is
  // only true of a whole entry — 違う has three v5u senses and one exp.
  const entryIdList = [...allEntryIds];
  const entries = new Map<number, PageEntry>();
  for (const id of entryIdList) {
    entries.set(id, { id, common: false, jlptLevel: null, kanji: [], kana: [], senses: [] });
  }
  for (let i = 0; i < entryIdList.length; i += BATCH_SIZE) {
    await giveWay();
    const batch = entryIdList.slice(i, i + BATCH_SIZE);
    const ph = batch.map(() => "?").join(",");
    const senseRows = await dictDb.getAllAsync<SenseRow>(
      `SELECT entry_id, part_of_speech, misc FROM senses WHERE entry_id IN (${ph}) ORDER BY entry_id, id`,
      batch,
    );
    for (const row of senseRows) {
      const partOfSpeech = readPosTags(row.part_of_speech);
      entries.get(row.entry_id)?.senses.push({ partOfSpeech, misc: row.misc });
    }
  }
  const entryTypeMasks = new Map<number, number>();
  for (const { id, senses } of entries.values()) {
    entryTypeMasks.set(id, posTagsToTypeMask(senses.flatMap(({ partOfSpeech }) => partOfSpeech)));
  }

  // Which entries the dictionary marks common. Used below to ask whether a
  // run of kana is already an ordinary word as it stands.
  const commonEntryIds = new Set<number>();
  for (let i = 0; i < entryIdList.length; i += BATCH_SIZE) {
    await giveWay();
    const batch = entryIdList.slice(i, i + BATCH_SIZE);
    const ph = batch.map(() => "?").join(",");
    const rows = await dictDb.getAllAsync<EntryRow>(
      `SELECT id, common, jlpt_level FROM entries WHERE id IN (${ph})`,
      batch,
    );
    for (const row of rows) {
      const entry = entries.get(row.id)!;
      entry.common = Boolean(row.common);
      entry.jlptLevel = row.jlpt_level;
      if (row.common) commonEntryIds.add(row.id);
    }
  }

  // Which bookmarked entries the dictionary really writes in kanji. An entry
  // whose every kanji form is tagged rK or sK — rare, or search-only — is a
  // kana word with a historical spelling attached, and ひたすら is one: 只管,
  // 一向 and 頓 are all rK. Treating those as "written in kanji" is what let
  // ひた beat the ひたすら the reader had actually saved.
  const entryIdsWithKanji = new Set<number>();
  const entryKanjiForms = new Map<number, string[]>();
  for (let i = 0; i < entryIdList.length; i += BATCH_SIZE) {
    await giveWay();
    const batch = entryIdList.slice(i, i + BATCH_SIZE);
    const ph = batch.map(() => "?").join(",");
    const rows = await dictDb.getAllAsync<KanjiFormRow>(
      `SELECT entry_id, text, common, tags FROM kanji WHERE entry_id IN (${ph}) ORDER BY entry_id, id`,
      batch,
    );
    for (const row of rows) {
      entries.get(row.entry_id)?.kanji.push({ text: row.text, common: Boolean(row.common) });
      const tags = readPosTags(row.tags);
      if (tags.includes("rK") || tags.includes("sK")) continue;
      entryIdsWithKanji.add(row.entry_id);
      const forms = entryKanjiForms.get(row.entry_id);
      if (forms) forms.push(row.text);
      else entryKanjiForms.set(row.entry_id, [row.text]);
    }
  }

  // How the entries are read that the page may spell with kanji.
  const spelledIds = [
    ...new Set(
      [...wordRows.values()].flatMap((rows) =>
        rows.filter(({ via }) => via === "kanji").map(({ entryId }) => entryId),
      ),
    ),
  ];
  for (let i = 0; i < spelledIds.length; i += BATCH_SIZE) {
    await giveWay();
    const batch = spelledIds.slice(i, i + BATCH_SIZE);
    const ph = batch.map(() => "?").join(",");
    const rows = await dictDb.getAllAsync<BookmarkSurfaceRow>(
      `SELECT entry_id, text FROM kana WHERE entry_id IN (${ph}) ORDER BY entry_id, id`,
      batch,
    );
    for (const { entry_id, text } of rows) entries.get(entry_id)?.kana.push({ text });
  }

  const literals = new Set<string>();
  for (const [word, rows] of wordRows) {
    await giveWay();
    if ([...word].length === 1 && isKanjiChar(word)) literals.add(word);
    for (const { entryId, via } of rows) {
      if (via !== "kana" || !entryIdsWithKanji.has(entryId)) continue;
      for (const form of entryKanjiForms.get(entryId) ?? []) {
        for (const ch of form) if (isKanjiChar(ch)) literals.add(ch);
      }
    }
  }
  const kanjiByLiteral = new Map<string, ReaderKanjiCharacter>();
  const allLiterals = [...literals];
  for (let i = 0; i < allLiterals.length; i += BATCH_SIZE) {
    await giveWay();
    const batch = await getKanjiBatchAsync(dictDb, allLiterals.slice(i, i + BATCH_SIZE));
    for (const kanji of batch) kanjiByLiteral.set(kanji.literal, kanji);
  }

  const onyomiOnlyKanaReadings = findOnyomiOnlyKanaReadings(
    kanjiByLiteral,
    wordRows,
    entryIdsWithKanji,
    entryKanjiForms,
  );

  // 彼の is 彼 and の on a page, though the dictionary has it as a spelling of あの.
  const allRows = wordRows;
  const entriesOf = (word: string) =>
    (allRows.get(word) ?? []).map(({ entryId }) => entries.get(entryId)!);
  wordRows = new Map(allRows);
  for (const [word, rows] of allRows) {
    await giveWay();
    if (!mayBeSeveralWords(word)) continue;
    const listed = listedAs.get(word) ?? word;
    const kept = new Set(withoutWordAndParticle(listed, entriesOf(word), entriesOf));
    const keptRows = rows.filter(({ entryId }) => kept.has(entries.get(entryId)!));
    wordRows.set(word, keptRows);
  }

  /** What a surface can be, each word with those of its entries that take the inflection. */
  const readingsOf = (surface: string) =>
    (surfaceCandidates.get(surface) ?? []).map(({ word, reasons, entryMask }) => ({
      word,
      reasons,
      entries: (wordRows.get(word) ?? [])
        .filter(({ entryId }) => entryAdmitsInflection(entryMask, entryTypeMasks.get(entryId) ?? 0))
        .map(({ entryId }) => entries.get(entryId)!),
    }));

  /** 指示した is 指示 with する, and no form of 指示す, as on the page. */
  const isNounWithSuru = (verb: string, onPage: string) => {
    const noun = nounBeforeSuru(verb, onPage);
    const verbs = noun ? entriesOf(verb) : [];
    return noun !== null && verbs.length > 0 && isRatherNoun(verb, verbs, noun, entriesOf(noun));
  };

  // ここに is none, but stays in one piece here, or 本がここに is cut into がこ 餓虎, こ and に.
  const isWord = (surface: string, before: string, after: string): boolean => {
    // Nor is いるか in 人がいるか, which else is cut into がい 害 and るか.
    if (isSeveralWordsInKana(surface) || surface === "いるか") return true;
    if (surface === "いるから") return !/[てで\p{Script=Han}]$/u.test(before);
    if (surface.length <= 3 && CUTS_NAI_OR_KOTO.exec(surface + after)?.[0] === surface)
      return false;
    // 脛 in 熱はないで|すね.
    if (before === "で" && /^す[かがけねよ]$/.test(surface)) return false;
    if (
      (mataAndWord(surface) || mayBeCutBehindLetter(surface) || surface.startsWith("何時")) &&
      isSeveralWordsHere(surface, before, after)
    )
      return false;
    const possible = readingsOf(surface).filter(
      ({ word }) => !isNounWithSuru(word, surface + after),
    );
    return possible.some((candidate) => {
      if (candidate.entries.length === 0) return false;
      if (isNoFormHere(candidate, surface, before, surface + after)) return false;
      if (isBehindNoun(candidate, before, surface + after)) return false;
      if (!fullSpelling(candidate.word)) return true;
      // 開始 and って, not 始って.
      const onPage = surface + after;
      return (
        !isNounInstead(candidate, before, onPage) &&
        !nounsEndingIn(candidate.word, before, onPage).some((noun) => isWord(noun, "", ""))
      );
    });
  };

  /** 値上げ|とった, which is no form of 上げる. */
  const isBehindNoun = (
    { reasons }: { reasons: readonly string[] },
    before: string,
    onPage: string,
  ) =>
    reasons[0] === TE_ORU_REASON &&
    nounsBeforeToru(before, onPage).some((noun) => isWord(noun, "", ""));

  const nounsInsteadOf = (surface: string, before: string, onPage: string) =>
    (surfaceCandidates.get(surface) ?? [])
      .filter(
        (candidate) =>
          isNoFormHere(candidate, surface, before, onPage) ||
          isBehindNoun(candidate, before, onPage) ||
          isNounWithSuru(candidate.word, onPage) ||
          (fullSpelling(candidate.word) !== null &&
            (isNounInstead(candidate, before, onPage) ||
              nounsEndingIn(candidate.word, before, onPage).some((noun) => isWord(noun, "", "")))),
      )
      .map(({ word }) => word);

  const refusedAt = ({
    surface,
    alone,
    nounInsteadOf,
    shown,
  }: Omit<Standing, "refused">): Set<string> => {
    const refused = new Set<string>();
    if (![...surface].some(isKanjiChar)) return refused;
    const all = readingsOf(surface);
    // Where the page shows how 集った is read, that tells 集る from 集う.
    const possible =
      shown.length > 0
        ? all
        : withoutShortRivals(all, ({ reasons, entries: of }) =>
            reasons.length === 0 ? of.length > 0 : of.some(entryInflects),
          );
    const candidates = possible.filter(({ word }) => !nounInsteadOf.includes(word));
    for (const candidate of all) {
      if (candidates.includes(candidate)) continue;
      for (const { id } of candidate.entries) refused.add(`${id}\u0000${candidate.word}`);
    }
    const loneKanji = alone && [...surface].length === 1 ? kanjiByLiteral.get(surface) : undefined;
    const kunReadings = loneKanji ? bareKunReadings(loneKanji.readingsKun) : null;
    const meant = candidates.map(({ word, entries: all }) => {
      const byFullSpelling = all.filter(({ kanji }) => isByFullSpelling(word, kanji));
      return entriesMeantBy(
        byFullSpelling.length > 0 ? byFullSpelling : all,
        listedAs.get(word) ?? word,
        kunReadings,
      );
    });
    const readingsBy = ({ word, entries: all }: (typeof candidates)[number]) =>
      all.flatMap(({ kana }) => kana.map(({ text }) => readingOfForm(surface, word, text)));
    const known = new Set(candidates.flatMap(readingsBy).map((own) => own && toHiragana(own)));
    candidates.forEach(({ word, reasons, entries: all }, i) => {
      for (const entry of all) {
        const readings = readingsBy({ word, reasons, entries: [entry] });
        const isReadAs = (reading: string) =>
          readings.some(
            (own) =>
              own === null ||
              toHiragana(own) === reading ||
              (!known.has(reading) && comparableReading(own) === comparableReading(reading)),
          );
        // The page says which word it is where it shows a reading. Elsewhere the usual one is meant.
        const isRefused =
          shown.length > 0
            ? !shown.every(isReadAs)
            : !meant[i].includes(entry) ||
              candidates.some(
                (other, j) =>
                  other.word !== word &&
                  reasons.length > 0 &&
                  other.reasons.join() === reasons.join() &&
                  meant[j].some((rival) =>
                    isClearlyFormOf(
                      { entry: rival, word: listedAs.get(other.word) ?? other.word },
                      { entry, word: listedAs.get(word) ?? word },
                    ),
                  ),
              );
        if (isRefused) refused.add(`${entry.id}\u0000${word}`);
      }
    });
    return refused;
  };

  const isTagged = (entry: PageEntry, tags: readonly string[]) =>
    entry.senses.some(({ partOfSpeech }) => partOfSpeech.some((tag) => tags.includes(tag)));

  /**
   * The words of a dictionary entry that is a phrase: a word and a particle, それ|は, and one more word,
   * 雨|が|降る. もっとも and すると are words of their own though they look so, and 茶の間 is a compound.
   */
  const partsOfPhrase = (token: string, before: string): PhrasePart[] => {
    const parts: string[] = [];
    let at = 0;
    for (const length of segmentRun(
      token.split(""),
      (part, inFront, after) => part !== token && isWord(part, inFront, after),
    )) {
      parts.push(token.slice(at, at + length));
      at += length;
    }
    if (isSeveralWordsInKana(token)) return parts.map((text) => ({ text, reading: null }));
    const [first, particle, last] = parts;
    const isPart = (part: string) => part.length > 1 || isKanjiChar(part);
    if (parts.length < 2 || parts.length > 3 || !isPart(first)) return [];
    if (!PARTICLES_IN_A_PHRASE.has(particle) || (last && !isPart(last))) return [];
    // 話をする behind 電 is cut out of 電話.
    if (isKanjiChar(before) && isKanjiChar(first[0]) && isWord(before + first, "", "")) return [];

    const listed = readingsOf(token);
    const phrases = listed.flatMap((candidate) => candidate.entries);
    const isExpression = phrases.some((entry) => isTagged(entry, ["exp"]));
    if (![...token].some(isKanjiChar)) {
      const isWordOfItsOwn = phrases.some((entry) => isTagged(entry, ["adv", "conj"]));
      // それを and ここに are listed as a conjunction and an adverb. いつも is no いつ.
      const isPronounWithCase =
        particle !== "も" &&
        readingsOf(first).some(({ entries: all }) => all.some((entry) => isTagged(entry, ["pn"])));
      if (!isPronounWithCase && (isWordOfItsOwn || !isExpression)) return [];
    }
    if (last && !isExpression && !phrases.some(entryInflects)) return [];

    // 今日は is listed as the greeting, こんにちは, and mostly is none.
    const readings = new Set(
      phrases.some((entry) => isTagged(entry, ["int"]))
        ? []
        : listed.flatMap(({ word, entries: all }) =>
            all.flatMap(({ kana }) => kana.map(({ text }) => readingOfForm(token, word, text))),
          ),
    );
    const [reading] = readings;
    const around = readings.size === 1 && reading ? toHiragana(reading).split(particle) : [];
    const isClear = around.length === 2;
    return parts.map((text, i) => ({
      text,
      reading: isClear && i !== 1 ? around[i / 2] : null,
    }));
  };

  const formsOf = new Map<string, ReturnType<typeof readingsOf>>();
  const boundariesOf = new Map<string, ReturnType<typeof makeWordBoundaries>>();
  const known: KnownSurfaces = {
    isForm: (text, start, end) => {
      const surface = text.slice(start, end);
      const forms =
        formsOf.get(surface) ??
        readingsOf(surface).filter(
          ({ reasons, entries: all }) =>
            (reasons.length > 0 || !isKanjiChar(surface.slice(-1))) &&
            all.some((entry) => entryInflects(entry) && !isTagged(entry, ["exp"])),
        );
      formsOf.set(surface, forms);
      // 敵ふ is a form of 敵う, and none before たり.
      return forms.some(
        (form) => !isNoFormHere(form, surface, text.slice(0, start), text.slice(start)),
      );
    },
    isCutOut: (text, start, end) => {
      const surface = text.slice(start, end);
      if (!/^[ぁ-ゖー]+$/.test(surface)) return false;
      const isShort = text.length <= DIVIDED_AS_ONE;
      const from = isShort ? 0 : Math.max(0, start - 15);
      const part = isShort ? text : text.slice(from, start + 20);
      const boundaries = boundariesOf.get(part) ?? makeWordBoundaries(part);
      boundariesOf.set(part, boundaries);
      const span = [start - from, end - from] as const;
      if (!boundaries.crosses(...span) || boundaries.isWordInWord(...span)) return false;
      const found = readingsOf(surface);
      const isPhrase = found.some(({ reasons, entries: all }) =>
        isPhraseAsWritten(surface, reasons, all, () => boundaries.leavesWords(...span)),
      );
      const isCommon = found.some(({ entries: all }) => all.some((entry) => entry.common));
      return boundaries.isCut(...span, isPhrase, isCommon);
    },
    isCommon: (surface) =>
      (wordRows.get(surface) ?? []).some((row) => commonEntryIds.has(row.entryId)),
  };
  const isReadSo = (surface: string, reading: string) =>
    readingsOf(surface).some(({ word, entries: all }) =>
      all.some(({ kana }) =>
        kana.some(({ text }) => {
          const own = readingOfForm(surface, word, text);
          return own === null || comparableReading(own) === comparableReading(reading);
        }),
      ),
    );
  const occurrences = await confirmRuns(
    html,
    runs,
    isWord,
    nounsInsteadOf,
    partsOfPhrase,
    refusedAt,
    known,
    isReadSo,
  );

  return {
    wordRows,
    wordToSurfaces,
    entryTypeMasks,
    commonEntryIds,
    entryIdsWithKanji,
    onyomiOnlyKanaReadings,
    occurrences,
  };
}

/**
 * The highlights, with their reasoning. Everything else in this file is a
 * view of this — one implementation, so a tool that explains a highlight
 * cannot drift from the one that paints it.
 *
 * Synchronous, and the cheap half: given the analysis, this is a walk over
 * the words the page could hold, asking which of them are saved.
 */
export function matchAnalysedBookmarks(
  analysis: BookmarkAnalysis,
  bookmarks: ReaderBookmarkMembership | null | undefined,
): BookmarkMatch {
  if (!bookmarks) return noMatch();
  const {
    wordRows,
    wordToSurfaces,
    entryTypeMasks,
    commonEntryIds,
    entryIdsWithKanji,
    onyomiOnlyKanaReadings,
    occurrences,
  } = analysis;

  /**
   * Are these characters already some OTHER common word, spelled exactly as
   * they are? If they are, reading them instead as the kana spelling of a
   * kanji word's inflection is the worse answer: だけ is the particle, not
   * the imperative of 抱く, and いい is 良い, not the masu-stem of 結う.
   * "Other" matters — ついている is its own entry written out in full, and the
   * plain guard below has already taken the uninflected path away from it, so
   * counting itself here would leave the word with no way to be painted.
   */
  const isOtherCommonWordAsWritten = (surface: string, entryId: number): boolean =>
    (wordRows.get(surface) ?? []).some(
      (row) => row.entryId !== entryId && commonEntryIds.has(row.entryId),
    );

  const standingsOf = new Map<string, Set<Standing>>();
  for (const { standing } of [...occurrences.values()].flat()) {
    const found = standingsOf.get(standing.surface);
    if (found) found.add(standing);
    else standingsOf.set(standing.surface, new Set([standing]));
  }

  const provenance = new Map<string, BookmarkSurfaceProvenance[]>();
  const accepted = new Map<Standing, BookmarkSurfaceProvenance[]>();
  const record = <K>(
    into: Map<K, BookmarkSurfaceProvenance[]>,
    key: K,
    entry: BookmarkSurfaceProvenance,
  ) => into.set(key, [...(into.get(key) ?? []), entry]);

  for (const [text, rows] of wordRows) {
    for (const { entryId, via } of rows) {
      if (!bookmarks.hasEntryId(entryId)) continue;
      const entryMask = entryTypeMasks.get(entryId) ?? 0;
      for (const { surface, inflected, reasons, typeMask } of wordToSurfaces.get(text) ?? []) {
        // A bare kana reading of a formal noun is not evidence the page means
        // that word — a bookmarked 事 would light up every こと. An undone
        // inflection is. Outside that closed class the kana spelling IS how the
        // word is written, and dropping it left ふすま and よほど unpaintable.
        if (
          via === "kana" &&
          entryIdsWithKanji.has(entryId) &&
          !inflected &&
          (isGrammaticalisedKana(surface) || onyomiOnlyKanaReadings.has(`${entryId}\u0000${text}`))
        ) {
          continue;
        }
        // …and an undone inflection is not evidence either, when the page's
        // characters already spell a different common word as they stand.
        if (
          via === "kana" &&
          entryIdsWithKanji.has(entryId) &&
          isOtherCommonWordAsWritten(surface, entryId)
        ) {
          continue;
        }
        if (!entryAdmitsInflection(typeMask, entryMask)) continue;
        // And the characters have to be a word HERE, not merely somewhere, and this one.
        const standings = [...(standingsOf.get(surface) ?? [])].filter(
          ({ refused }) => !refused.has(`${entryId}\u0000${text}`),
        );
        if (standings.length === 0) continue;
        const why = { entryId, word: text, reasons, via };
        record(provenance, surface, why);
        for (const standing of standings) record(accepted, standing, why);
      }
    }
  }

  return { provenance, placements: placeAccepted(occurrences, accepted) };
}

export async function matchBookmarksInHtml(
  dictDb: ReaderSqlDb,
  html: string,
  bookmarks: ReaderBookmarkMembership | null | undefined,
): Promise<BookmarkMatch> {
  if (!bookmarks) return noMatch();
  return matchAnalysedBookmarks(await analyseHtmlForBookmarks(dictDb, html), bookmarks);
}

/**
 * Why each surface is painted anywhere on the page. A place of its own can be
 * painted for fewer words, and `placements` say which.
 */
export async function explainBookmarkedWordSurfacesInHtml(
  dictDb: ReaderSqlDb,
  html: string,
  bookmarks: ReaderBookmarkMembership | null | undefined,
): Promise<Map<string, BookmarkSurfaceProvenance[]>> {
  return (await matchBookmarksInHtml(dictDb, html, bookmarks)).provenance;
}

export interface ContainedBookmark {
  /** The characters as the page writes them. */
  surface: string;
  /** The dictionary form behind them — 励む for 励み. */
  word: string;
  /** How the one became the other. Empty when the page used the headword. */
  reasons: string[];
  entryIds: number[];
}

interface PaintedSpan<P> {
  start: number;
  end: number;
  surface: string;
  placement: P;
  /** Which of the placement's spans it is. */
  index: number;
}

/**
 * The visible runs of one piece of plain text, with where each begins.
 *
 * The same rule `extractVisibleRuns` applies to HTML and the painter applies
 * to the DOM: a run is a maximal stretch of Japanese characters, and nothing
 * else can be part of a word.
 */
function textRuns(text: string): { run: string; start: number }[] {
  const runs: { run: string; start: number }[] = [];
  let at = 0;
  while (at < text.length) {
    if (!isJapaneseTextAt(text, at)) {
      at++;
      continue;
    }
    let end = at;
    while (end < text.length && isJapaneseTextAt(text, end)) end++;
    runs.push({ run: text.slice(at, end), start: at });
    at = end;
  }
  return runs;
}

/**
 * Where the reader actually paints, over a piece of its visible text.
 *
 * This mirrors `findMatches` in `packages/reader-webview/src/bookmarks.ts` —
 * same runs, same offsets — because that is what the device does with the
 * placements. `bookmarks.painter-parity.test.ts` pins the two together. They
 * share the check of what ends a run, and nothing else.
 */
export function paintedBookmarkSpans<P extends BookmarkRunPlacements>(
  text: string,
  placements: Iterable<P>,
): PaintedSpan<P>[] {
  const byRun = new Map<string, P>();
  for (const placement of placements) byRun.set(placement.run, placement);
  if (byRun.size === 0) return [];

  const spans: PaintedSpan<P>[] = [];
  for (const { run, start } of textRuns(text)) {
    const placement = byRun.get(run);
    placement?.spans.forEach(([at, length], index) => {
      if (length <= 0 || at + length > run.length) return;
      const surface = run.slice(at, at + length);
      spans.push({ start: start + at, end: start + at + length, surface, placement, index });
    });
  }
  return spans;
}

/**
 * The bookmarked words painted inside one tapped span.
 *
 * Tapping resolves the longest thing it can and highlighting marks the
 * smallest, so the two name different words on the same characters: the page
 * says 励み, the tap answers the noun 励み, and the bookmark is the verb 励む.
 * This is what lets the lookup offer the second one.
 *
 * The span is given in offsets within the tapped RUN, not within the tap's
 * text window: the window is clipped to fifteen characters back and twenty
 * forward and can fuse two paragraphs, and a placement cannot be found in
 * either shape. `tappedRun` in the webview reports the run.
 */
export function bookmarksInsideSpan(
  run: string,
  spanStart: number,
  spanEnd: number,
  placements: Iterable<BookmarkPlacements>,
): ContainedBookmark[] {
  if (spanEnd <= spanStart) return [];
  const contained: ContainedBookmark[] = [];
  for (const { start, end, surface, placement, index } of paintedBookmarkSpans(run, placements)) {
    if (start < spanStart || end > spanEnd) continue;
    // One surface can stand for several words — group by the word, because
    // that is what the lookup shows.
    const byWord = new Map<string, ContainedBookmark>();
    for (const { entryId, word, reasons } of placement.words[index]) {
      const found = byWord.get(word);
      if (!found) byWord.set(word, { surface, word, reasons, entryIds: [entryId] });
      else if (!found.entryIds.includes(entryId)) found.entryIds.push(entryId);
    }
    contained.push(...byWord.values());
  }
  return contained;
}

export async function resolveBookmarkedWordSurfacesInHtml(
  dictDb: ReaderSqlDb,
  html: string,
  bookmarks: ReaderBookmarkMembership | null | undefined,
): Promise<Set<string>> {
  return new Set((await explainBookmarkedWordSurfacesInHtml(dictDb, html, bookmarks)).keys());
}

export async function applyResolvedBookmarkHighlightsToHtml(
  dictDb: ReaderSqlDb,
  html: string,
  bookmarks: ReaderBookmarkMembership | null | undefined,
): Promise<string> {
  const { placements } = await matchBookmarksInHtml(dictDb, html, bookmarks);
  if (placements.length === 0) return html;
  return applyBookmarkHighlightsToHtml(html, placements);
}

function wrapHighlightedChunk(chunk: string): string {
  return chunk.length > 0 ? `<span class="bookmarked-word">${chunk}</span>` : "";
}

function renderHighlightedVisibleSegment(
  html: string,
  start: number,
  visibleCount: number,
): {
  html: string;
  end: number;
} {
  let i = start;
  let consumed = 0;
  let noteDepth = 0;
  let out = "";
  let highlightChunk = "";

  const flushHighlightChunk = () => {
    if (highlightChunk.length > 0) {
      out += wrapHighlightedChunk(highlightChunk);
      highlightChunk = "";
    }
  };

  while (i < html.length && consumed < visibleCount) {
    const ch = html[i];
    if (ch === "<") {
      if (opensRubyNote(html, i)) {
        flushHighlightChunk();
        const close = html.indexOf(">", i);
        const next = close >= 0 ? close + 1 : i + 1;
        out += html.slice(i, next);
        i = next;
        noteDepth++;
        continue;
      }
      if (closesRubyNote(html, i)) {
        const next = i + 5;
        out += html.slice(i, next);
        i = next;
        noteDepth = Math.max(0, noteDepth - 1);
        continue;
      }
      const close = html.indexOf(">", i);
      const next = close >= 0 ? close + 1 : i + 1;
      out += html.slice(i, next);
      i = next;
      continue;
    }
    if (noteDepth > 0) {
      out += ch;
      i++;
      continue;
    }
    if (ch === "&") {
      const semi = html.indexOf(";", i);
      if (semi >= 0 && semi - i <= 8) {
        highlightChunk += html.slice(i, semi + 1);
        consumed++;
        i = semi + 1;
        continue;
      }
    }
    highlightChunk += ch;
    consumed++;
    i++;
  }

  flushHighlightChunk();
  return { html: out, end: i };
}

/**
 * Where in the markup each placement begins, and how many visible characters
 * it covers. The runs carry their own HTML indices, so this is a lookup
 * rather than a second scan that could disagree with the first.
 */
function placementStartsInHtml(
  runs: VisibleRun[],
  placements: Iterable<BookmarkRunPlacements>,
): Map<number, number> {
  const byRun = new Map<string, [number, number][]>();
  for (const placement of placements) byRun.set(placement.run, placement.spans);
  const starts = new Map<number, number>();
  for (const { chars, at } of runs) {
    for (const [start, length] of byRun.get(chars.join("")) ?? []) {
      if (length <= 0 || start + length > chars.length) continue;
      starts.set(at[start], length);
    }
  }
  return starts;
}

export function applyBookmarkHighlightsToHtml(
  html: string,
  placements: Iterable<BookmarkRunPlacements>,
): string {
  const starts = placementStartsInHtml(extractVisibleRuns(html), placements);
  if (starts.size === 0) return html;

  let out = "";
  let i = 0;
  let noteDepth = 0;

  while (i < html.length) {
    const ch = html[i];
    if (ch === "<") {
      if (opensRubyNote(html, i)) {
        const close = html.indexOf(">", i);
        const next = close >= 0 ? close + 1 : i + 1;
        out += html.slice(i, next);
        i = next;
        noteDepth++;
        continue;
      }
      if (closesRubyNote(html, i)) {
        out += html.slice(i, i + 5);
        i += 5;
        noteDepth = Math.max(0, noteDepth - 1);
        continue;
      }
      const close = html.indexOf(">", i);
      const next = close >= 0 ? close + 1 : i + 1;
      out += html.slice(i, next);
      i = next;
      continue;
    }
    if (noteDepth > 0 || !isJapaneseTextAt(html, i)) {
      out += ch;
      i++;
      continue;
    }

    const matched = starts.get(i);
    if (matched === undefined) {
      out += ch;
      i++;
      continue;
    }

    const rendered = renderHighlightedVisibleSegment(html, i, matched);
    out += rendered.html;
    i = rendered.end;
  }

  return out;
}
