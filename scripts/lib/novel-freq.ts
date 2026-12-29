/**
 * Parse a Yomitan-format frequency dictionary (JPDB frequency list)
 * and match entries to JMdict entry IDs.
 *
 * The JPDB frequency list is based on a large corpus of anime, novels, and other media.
 * It provides a good secondary signal for word frequency, especially for literary Japanese.
 *
 * Yomitan frequency dict format: zip containing term_meta_bank_*.json files.
 * Each file is a JSON array of entries: [term, "freq", {value}] or
 * [term, "freq", {reading, frequency: {value}}]
 */

import * as path from "path";
import AdmZip from "adm-zip";
import { downloadFile, CACHE_DIR } from "./download";

const JPDB_FREQ_URL =
  "https://github.com/MarvNC/jpdb-freq-list/releases/download/2022-05-09/Freq.JPDB_2022-05-10T03_27_02.930Z.zip";

/** How often a spelling is used with a reading. */
interface SpellingCount {
  spelling: string;
  /** Missing where the list knows no reading, as for Ｔシャツ */
  reading?: string;
  rank: number;
}

/** How often a word is written in kana. */
interface KanaCount {
  kana: string;
  rank: number;
  /** The kanji the word can have; empty if the list names none, as for だく */
  spellings: string[];
}

export interface NovelFrequencies {
  spellings: SpellingCount[];
  kana: KanaCount[];
}

export interface EntryForms {
  kanji: string[];
  kana: { text: string; appliesToKanji: string[] }[];
  usuallyKana: boolean;
}

export interface NovelRank {
  rank: number;
  /** The rank counts the kana spelling alone, so the word is at least this frequent */
  isLowerBound: boolean;
}

const KANA_COUNT_MARK = "㋕";
const KANA_ONLY = /^[ぁ-ゖァ-ヶー・]+$/;

/** The list and JMdict do not always agree on hiragana or katakana. */
function toHiragana(text: string): string {
  return text.replace(/[ァ-ヶ]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0x60));
}

const pairKey = (spelling: string, reading: string) => `${spelling}\t${toHiragana(reading)}`;

type RawValue = { value: number; displayValue?: string };
type RawFrequency = RawValue | { reading: string; frequency: RawValue };

/**
 * The counts of a Yomitan term bank. A word with kanji has a second count for how often it is
 * written in kana, marked ㋕, and the list repeats it on a line of the kana alone. The two
 * have the same number, which tells whose kana it is.
 */
export function parseNovelFrequencies(bank: [string, string, RawFrequency][]): NovelFrequencies {
  const spellings: SpellingCount[] = [];
  const kana: KanaCount[] = [];
  const spellingsOfKana = new Map<string, string[]>();

  for (const [spelling, type, data] of bank) {
    if (type !== "freq") continue;
    const reading = "reading" in data ? data.reading : undefined;
    const { value: rank, displayValue } = "reading" in data ? data.frequency : data;
    const countsKana = displayValue?.includes(KANA_COUNT_MARK) ?? false;

    if (reading === undefined && KANA_ONLY.test(spelling)) {
      kana.push({ kana: spelling, rank, spellings: [] });
      continue;
    }
    spellings.push({ spelling, reading, rank });
    if (reading !== undefined && countsKana) {
      const key = `${reading}\t${rank}`;
      spellingsOfKana.set(key, [...(spellingsOfKana.get(key) ?? []), spelling]);
    }
  }

  for (const count of kana) {
    count.spellings = spellingsOfKana.get(`${count.kana}\t${count.rank}`) ?? [];
  }
  return { spellings, kana };
}

/** Download and parse the JPDB frequency dictionary. */
export async function loadNovelFrequencies(): Promise<NovelFrequencies> {
  const zipPath = path.join(CACHE_DIR, "jpdb-freq.zip");
  await downloadFile(JPDB_FREQ_URL, zipPath);

  console.log("  Parsing JPDB frequency dictionary...");
  const bank = new AdmZip(zipPath)
    .getEntries()
    .filter((e) => e.entryName.startsWith("term_meta_bank_") && e.entryName.endsWith(".json"))
    .flatMap((e) => JSON.parse(e.getData().toString("utf-8")));
  const counts = parseNovelFrequencies(bank);
  console.log(`  ${counts.spellings.length} spellings and ${counts.kana.length} kana counts`);
  return counts;
}

function pairsOf({ kanji, kana }: EntryForms): string[] {
  if (kanji.length === 0) return kana.map((k) => pairKey(k.text, k.text));
  return kana.flatMap((k) =>
    kanji
      .filter((text) => k.appliesToKanji.includes("*") || k.appliesToKanji.includes(text))
      .map((text) => pairKey(text, k.text)),
  );
}

/**
 * The best frequency rank of each dictionary entry.
 *
 * A count belongs to the entries with its spelling and its reading: how frequent 石 is as いし
 * says nothing about こく. An entry without one takes a count that no entry has, of its
 * spelling or of its kana. The list reads 抱く always as いだく, so だく gets the count of だく
 * in kana, while 忠実 (まめ) does not get the one of ちゅうじつ. A word usually written in kana
 * takes such a count of its kana in any case.
 *
 * Give it the whole dictionary, not only the common entries, or counts look free that are not.
 */
export function matchNovelFrequencies(
  entries: ReadonlyMap<number, EntryForms>,
  { spellings, kana }: NovelFrequencies,
): Map<number, NovelRank> {
  const claimed = new Set<string>();
  for (const entry of entries.values()) for (const pair of pairsOf(entry)) claimed.add(pair);

  const rankOfPair = new Map<string, number>();
  const rankOfFreeSpelling = new Map<string, number>();
  const rankOfFreeKana = new Map<string, number>();
  const keepBest = (map: Map<string, number>, key: string, rank: number) =>
    map.set(key, Math.min(rank, map.get(key) ?? Infinity));

  for (const { spelling, reading, rank } of spellings) {
    const pair = pairKey(spelling, reading ?? spelling);
    keepBest(rankOfPair, pair, rank);
    if (!claimed.has(pair)) keepBest(rankOfFreeSpelling, spelling, rank);
  }
  for (const { kana: text, rank, spellings: withKanji } of kana) {
    const pairs = (withKanji.length > 0 ? withKanji : [text]).map((s) => pairKey(s, text));
    if (withKanji.length === 0) keepBest(rankOfPair, pairs[0], rank);
    if (!pairs.some((pair) => claimed.has(pair))) {
      keepBest(rankOfFreeKana, toHiragana(text), rank);
    }
  }

  const best = (keys: string[], ranks: Map<string, number>) =>
    Math.min(...keys.map((key) => ranks.get(key) ?? Infinity));

  const result = new Map<number, NovelRank>();
  for (const [id, entry] of entries) {
    const own = best(pairsOf(entry), rankOfPair);
    const freeKana = best(
      entry.kana.map((k) => toHiragana(k.text)),
      rankOfFreeKana,
    );
    const bySpelling = own < Infinity ? own : best(entry.kanji, rankOfFreeSpelling);
    const takesKana = own === Infinity || entry.usuallyKana;
    const rank = takesKana ? Math.min(bySpelling, freeKana) : bySpelling;
    if (rank === Infinity) continue;
    result.set(id, { rank, isLowerBound: entry.kanji.length > 0 && bySpelling === Infinity });
  }
  return result;
}
