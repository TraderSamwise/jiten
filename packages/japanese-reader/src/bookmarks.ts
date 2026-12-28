import {
  type ReaderKanjiCharacter,
  classifyReaderReadingPattern,
} from "@tradersamwise/jiten-reader-core";

import type { ReaderSqlDb } from "./backend";
import { ANY_TYPE_MASK, SURU_NOUN_REASON, deinflect, posTagsToTypeMask } from "./deinflect";
import type { ReaderBookmarkMembership } from "./types";

const BATCH_SIZE = 500;
const MAX_SURFACE_LENGTH = 10;

function isJapaneseTextChar(ch: string): boolean {
  const code = ch.charCodeAt(0);
  return (
    (code >= 0x3040 && code <= 0x30ff) ||
    (code >= 0x3400 && code <= 0x4dbf) ||
    (code >= 0x4e00 && code <= 0x9fff) ||
    (code >= 0xff10 && code <= 0xff19) ||
    (code >= 0x0030 && code <= 0x0039)
  );
}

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

/**
 * One run of visible Japanese characters, and where each of them starts in
 * the HTML. The indices are what lets a placement be rendered back into the
 * markup it came from.
 */
interface VisibleRun {
  chars: string[];
  at: number[];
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
  let noteDepth = 0;
  let i = 0;

  const endRun = () => {
    if (run.length > 0) runs.push({ chars: run, at });
    run = [];
    at = [];
  };

  while (i < html.length) {
    const ch = html[i];
    if (ch === "<") {
      if (html.startsWith("</p>", i) || html.startsWith("</div>", i)) endRun();
      if (opensRubyNote(html, i)) {
        const close = html.indexOf(">", i);
        i = close >= 0 ? close + 1 : i + 1;
        noteDepth++;
        continue;
      }
      if (closesRubyNote(html, i)) {
        i += 5;
        noteDepth = Math.max(0, noteDepth - 1);
        continue;
      }
      const close = html.indexOf(">", i);
      i = close >= 0 ? close + 1 : i + 1;
      continue;
    }
    if (noteDepth > 0) {
      i++;
      continue;
    }
    if (ch === "&") {
      const semi = html.indexOf(";", i);
      if (semi >= 0 && semi - i <= 8) {
        endRun();
        i = semi + 1;
        continue;
      }
    }
    if (!isJapaneseTextChar(ch)) {
      endRun();
      i++;
      continue;
    }
    run.push(ch);
    at.push(i);
    i++;
  }
  endRun();

  return runs;
}

function extractBookmarkCandidateSurfaces(runs: VisibleRun[]): Set<string> {
  const surfaces = new Set<string>();
  for (const { chars } of runs) {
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
  tags: string | null;
};

type KanjiCharacterRow = {
  literal: string;
  readings_on: string | null;
  readings_kun: string | null;
};

type EntryCommonRow = {
  id: number;
  common: number;
};

type SensePosRow = {
  entry_id: number;
  part_of_speech: string | null;
};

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

function isKanjiChar(ch: string): boolean {
  const code = ch.charCodeAt(0);
  return (code >= 0x4e00 && code <= 0x9fff) || (code >= 0x3400 && code <= 0x4dbf);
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
async function findOnyomiOnlyKanaReadings(
  dictDb: ReaderSqlDb,
  wordRows: Map<string, { entryId: number; via: "kanji" | "kana" }[]>,
  entryIdsWithKanji: ReadonlySet<number>,
  entryKanjiForms: ReadonlyMap<number, string[]>,
): Promise<Set<string>> {
  const literals = new Set<string>();
  for (const [, rows] of wordRows) {
    for (const { entryId, via } of rows) {
      if (via !== "kana" || !entryIdsWithKanji.has(entryId)) continue;
      for (const form of entryKanjiForms.get(entryId) ?? []) {
        for (const ch of form) if (isKanjiChar(ch)) literals.add(ch);
      }
    }
  }
  const kanjiByLiteral = new Map<string, ReaderKanjiCharacter>();
  const all = [...literals];
  for (let i = 0; i < all.length; i += BATCH_SIZE) {
    const batch = all.slice(i, i + BATCH_SIZE);
    const ph = batch.map(() => "?").join(",");
    const rows = await dictDb.getAllAsync<KanjiCharacterRow>(
      `SELECT literal, readings_on, readings_kun FROM kanji_characters WHERE literal IN (${ph})`,
      batch,
    );
    for (const row of rows) {
      kanjiByLiteral.set(row.literal, {
        literal: row.literal,
        readingsOn: readPosTags(row.readings_on),
        readingsKun: readPosTags(row.readings_kun),
        nanori: [],
      });
    }
  }

  const onyomiOnly = new Set<string>();
  for (const [reading, rows] of wordRows) {
    for (const { entryId, via } of rows) {
      if (via !== "kana" || !entryIdsWithKanji.has(entryId)) continue;
      const forms = entryKanjiForms.get(entryId) ?? [];
      if (forms.length === 0) continue;
      // Every spelling has to be on-reading. One kun spelling and the kana is
      // a way the word is written.
      const everyFormIsOnyomi = forms.every(
        (kanjiForm) =>
          classifyReaderReadingPattern({ kanjiForm, kanaForm: reading, kanjiByLiteral }) ===
          "mostly_onyomi",
      );
      if (everyFormIsOnyomi) onyomiOnly.add(`${entryId}\u0000${reading}`);
    }
  }
  return onyomiOnly;
}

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
export function segmentRun(run: string[], isWord: (surface: string) => boolean): number[] {
  const n = run.length;
  // Joined once: slicing the array and joining per candidate is most of the
  // cost of the pass, and a run holds no surrogate pairs to misalign.
  const text = run.join("");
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

  for (let i = n - 1; i >= 0; i--) {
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
      let score: number;
      if (isWord(piece)) score = length * length;
      else if (length === 1) score = UNKNOWN_CHAR_SCORE;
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

/** Where in its run a confirmable surface sits. Offsets are UTF-16 units. */
interface RunOccurrence {
  start: number;
  length: number;
  surface: string;
}

/**
 * Where the page actually says a word, as opposed to where its characters
 * could spell one.
 *
 * A bookmark is painted only at one of these. Three shapes count: the word
 * itself; the noun a suru verb was built from, because that is the bookmark
 * the reader saved (勧誘 in 勧誘される); and the leading half of an all-kanji
 * compound, because 岩盤浴 contains the word 岩盤 while 欲しかった does not
 * contain 欲し.
 *
 * Keyed by the run's text rather than by a position on the page: `segmentRun`
 * is a pure function of the run, so the same characters always segment the
 * same way, and the painter can look its own runs up by text instead of
 * trusting that two different scanners counted to the same number.
 */
function confirmRuns(
  runs: VisibleRun[],
  isWord: (surface: string) => boolean,
): { confirmed: Set<string>; occurrences: Map<string, RunOccurrence[]> } {
  const confirmed = new Set<string>();
  const occurrences = new Map<string, RunOccurrence[]>();
  for (const { chars: run } of runs) {
    const runText = run.join("");
    if (occurrences.has(runText)) continue;
    const found: RunOccurrence[] = [];
    let at = 0;
    for (const length of segmentRun(run, isWord)) {
      const token = run.slice(at, at + length).join("");
      confirmed.add(token);
      found.push({ start: at, length, surface: token });

      for (const { word, reasons } of deinflect(token)) {
        if (!reasons.includes(SURU_NOUN_REASON)) continue;
        if (token.startsWith(word) && word.length < token.length) {
          confirmed.add(word);
          found.push({ start: at, length: word.length, surface: word });
        }
      }

      // From two characters, never one: a single bookmarked kanji would
      // otherwise light inside every compound that starts with it — 弱 in
      // 弱虫, 数 in 数学, 病 in 病気 — which is the noise this is here to stop.
      if (length > 2 && [...token].every(isKanjiChar)) {
        for (let head = 2; head < length; head++) {
          const prefix = token.slice(0, head);
          if (!isWord(prefix)) continue;
          confirmed.add(prefix);
          found.push({ start: at, length: head, surface: prefix });
        }
      }

      at += length;
    }
    occurrences.set(runText, found);
  }
  return { confirmed, occurrences };
}

/** The spans to paint inside one visible run, disjoint and left to right. */
export interface BookmarkRunPlacements {
  run: string;
  /** `[start, length]` pairs in UTF-16 units from the start of the run. */
  spans: [number, number][];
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
  accepted: ReadonlySet<string>,
): BookmarkRunPlacements[] {
  const placements: BookmarkRunPlacements[] = [];
  for (const [run, found] of occurrences) {
    const wanted = found
      .filter((occurrence) => accepted.has(occurrence.surface))
      .sort((a, b) => a.start - b.start || b.length - a.length);
    const spans: [number, number][] = [];
    let painted = 0;
    for (const occurrence of wanted) {
      if (occurrence.start < painted) continue;
      spans.push([occurrence.start, occurrence.length]);
      painted = occurrence.start + occurrence.length;
    }
    if (spans.length > 0) placements.push({ run, spans });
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
  placements: BookmarkRunPlacements[];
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
  confirmed: Set<string>;
  occurrences: Map<string, RunOccurrence[]>;
}

const emptyAnalysis = (): BookmarkAnalysis => ({
  wordRows: new Map(),
  wordToSurfaces: new Map(),
  entryTypeMasks: new Map(),
  commonEntryIds: new Set(),
  entryIdsWithKanji: new Set(),
  onyomiOnlyKanaReadings: new Set(),
  confirmed: new Set(),
  occurrences: new Map(),
});

/**
 * The matcher's reading of the page, before anything is known about what is
 * saved. `matchAnalysedBookmarks` turns it into highlights.
 */
export async function analyseHtmlForBookmarks(
  dictDb: ReaderSqlDb,
  html: string,
): Promise<BookmarkAnalysis> {
  const runs = extractVisibleRuns(html);
  const candidates = [...extractBookmarkCandidateSurfaces(runs)];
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
  const surfaceCandidates = new Map<string, { word: string; entryMask: number }[]>();
  for (const candidate of candidates) {
    for (const { word, reasons, entryMask } of deinflect(candidate)) {
      const seenForSurface = surfaceCandidates.get(candidate);
      if (seenForSurface) seenForSurface.push({ word, entryMask });
      else surfaceCandidates.set(candidate, [{ word, entryMask }]);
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
  const wordRows = new Map<string, { entryId: number; via: "kanji" | "kana" }[]>();
  const allEntryIds = new Set<number>();
  const noteRow = (text: string, entryId: number, via: "kanji" | "kana") => {
    allEntryIds.add(entryId);
    const found = wordRows.get(text);
    if (found) found.push({ entryId, via });
    else wordRows.set(text, [{ entryId, via }]);
  };
  for (let i = 0; i < words.length; i += BATCH_SIZE) {
    const batch = words.slice(i, i + BATCH_SIZE);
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

  // The part of speech of every entry any candidate reached. Any sense
  // licensing the inflection is enough: 勉強 is n,vs, and asking every sense
  // to admit it would delete every suru verb. The tags are gathered first and
  // mapped once, because `exp` alone means "no class is recorded" and that is
  // only true of a whole entry — 違う has three v5u senses and one exp.
  const entryIdList = [...allEntryIds];
  const tagsByEntry = new Map<number, string[]>();
  for (let i = 0; i < entryIdList.length; i += BATCH_SIZE) {
    const batch = entryIdList.slice(i, i + BATCH_SIZE);
    const ph = batch.map(() => "?").join(",");
    const senseRows = await dictDb.getAllAsync<SensePosRow>(
      `SELECT entry_id, part_of_speech FROM senses WHERE entry_id IN (${ph})`,
      batch,
    );
    for (const row of senseRows) {
      const tags = tagsByEntry.get(row.entry_id);
      if (tags) tags.push(...readPosTags(row.part_of_speech));
      else tagsByEntry.set(row.entry_id, readPosTags(row.part_of_speech));
    }
  }
  const entryTypeMasks = new Map<number, number>();
  for (const [entryId, tags] of tagsByEntry) entryTypeMasks.set(entryId, posTagsToTypeMask(tags));

  // Which entries the dictionary marks common. Used below to ask whether a
  // run of kana is already an ordinary word as it stands.
  const commonEntryIds = new Set<number>();
  for (let i = 0; i < entryIdList.length; i += BATCH_SIZE) {
    const batch = entryIdList.slice(i, i + BATCH_SIZE);
    const ph = batch.map(() => "?").join(",");
    const rows = await dictDb.getAllAsync<EntryCommonRow>(
      `SELECT id, common FROM entries WHERE id IN (${ph})`,
      batch,
    );
    for (const row of rows) if (row.common) commonEntryIds.add(row.id);
  }

  // Which bookmarked entries the dictionary really writes in kanji. An entry
  // whose every kanji form is tagged rK or sK — rare, or search-only — is a
  // kana word with a historical spelling attached, and ひたすら is one: 只管,
  // 一向 and 頓 are all rK. Treating those as "written in kanji" is what let
  // ひた beat the ひたすら the reader had actually saved.
  const entryIdsWithKanji = new Set<number>();
  const entryKanjiForms = new Map<number, string[]>();
  for (let i = 0; i < entryIdList.length; i += BATCH_SIZE) {
    const batch = entryIdList.slice(i, i + BATCH_SIZE);
    const ph = batch.map(() => "?").join(",");
    const rows = await dictDb.getAllAsync<KanjiFormRow>(
      `SELECT entry_id, text, tags FROM kanji WHERE entry_id IN (${ph})`,
      batch,
    );
    for (const row of rows) {
      const tags = readPosTags(row.tags);
      if (tags.includes("rK") || tags.includes("sK")) continue;
      entryIdsWithKanji.add(row.entry_id);
      const forms = entryKanjiForms.get(row.entry_id);
      if (forms) forms.push(row.text);
      else entryKanjiForms.set(row.entry_id, [row.text]);
    }
  }

  const onyomiOnlyKanaReadings = await findOnyomiOnlyKanaReadings(
    dictDb,
    wordRows,
    entryIdsWithKanji,
    entryKanjiForms,
  );

  const isWord = (surface: string): boolean => {
    for (const { word, entryMask } of surfaceCandidates.get(surface) ?? []) {
      for (const { entryId } of wordRows.get(word) ?? []) {
        if (entryAdmitsInflection(entryMask, entryTypeMasks.get(entryId) ?? 0)) return true;
      }
    }
    return false;
  };

  const { confirmed, occurrences } = confirmRuns(runs, isWord);

  return {
    wordRows,
    wordToSurfaces,
    entryTypeMasks,
    commonEntryIds,
    entryIdsWithKanji,
    onyomiOnlyKanaReadings,
    confirmed,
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
    confirmed,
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

  const provenance = new Map<string, BookmarkSurfaceProvenance[]>();
  const record = (surface: string, entry: BookmarkSurfaceProvenance) => {
    const found = provenance.get(surface);
    if (found) found.push(entry);
    else provenance.set(surface, [entry]);
  };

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
        // And the characters have to be a word HERE, not merely somewhere.
        if (!confirmed.has(surface)) continue;
        record(surface, { entryId, word: text, reasons, via });
      }
    }
  }

  return { provenance, placements: placeAccepted(occurrences, new Set(provenance.keys())) };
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
 * Why each surface is painted. The placements are what says WHERE, so this
 * answers a tap, never a painter.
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

interface PaintedSpan {
  start: number;
  end: number;
  surface: string;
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
    if (!isJapaneseTextChar(text[at])) {
      at++;
      continue;
    }
    let end = at;
    while (end < text.length && isJapaneseTextChar(text[end])) end++;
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
 * placements. `bookmarks.painter-parity.test.ts` pins the two together; the
 * webview is standalone by design and shares no code.
 */
export function paintedBookmarkSpans(
  text: string,
  placements: Iterable<BookmarkRunPlacements>,
): PaintedSpan[] {
  const byRun = new Map<string, [number, number][]>();
  for (const placement of placements) byRun.set(placement.run, placement.spans);
  if (byRun.size === 0) return [];

  const spans: PaintedSpan[] = [];
  for (const { run, start } of textRuns(text)) {
    for (const [at, length] of byRun.get(run) ?? []) {
      if (length <= 0 || at + length > run.length) continue;
      spans.push({
        start: start + at,
        end: start + at + length,
        surface: run.slice(at, at + length),
      });
    }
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
  provenance: ReadonlyMap<string, BookmarkSurfaceProvenance[]>,
  placements: Iterable<BookmarkRunPlacements>,
): ContainedBookmark[] {
  if (provenance.size === 0 || spanEnd <= spanStart) return [];
  const contained: ContainedBookmark[] = [];
  for (const span of paintedBookmarkSpans(run, placements)) {
    if (span.start < spanStart || span.end > spanEnd) continue;
    // One surface can stand for several words — group by the word, because
    // that is what the lookup shows.
    const byWord = new Map<string, ContainedBookmark>();
    for (const entry of provenance.get(span.surface) ?? []) {
      const found = byWord.get(entry.word);
      if (found) {
        if (!found.entryIds.includes(entry.entryId)) found.entryIds.push(entry.entryId);
      } else {
        byWord.set(entry.word, {
          surface: span.surface,
          word: entry.word,
          reasons: entry.reasons,
          entryIds: [entry.entryId],
        });
      }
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
    if (noteDepth > 0 || !isJapaneseTextChar(ch)) {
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
