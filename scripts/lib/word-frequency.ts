import type Database from "better-sqlite3";
import { readFileSync } from "fs";
import { resolve } from "path";
import { parseCsvLine } from "./jlpt";
import { entriesMeantIn, piecesOf, type IndexPiece } from "./tatoeba-index";

const DATA = resolve(__dirname, "../../data");
export const WORD_FREQUENCY_CSV = resolve(DATA, "word-frequency.csv");

const rowsOf = (file: string) =>
  readFileSync(file, "utf8").trim().split("\n").slice(1).map(parseCsvLine);

interface Tags {
  common: boolean;
  /** In any sense, 易い of 食べやすい and 自身 of 彼自身. No verb: する has such a sense too. */
  isSuffix: boolean;
  isVerb: boolean;
}

function tagsIn(dict: Database.Database): (id: number) => Tags {
  const read = dict.prepare(
    `SELECT e.common, GROUP_CONCAT(s.part_of_speech) AS tags FROM entries e
     JOIN senses s ON s.entry_id = e.id WHERE e.id = ?`,
  );
  const known = new Map<number, Tags>();
  return (id) => {
    let tags = known.get(id);
    if (!tags) {
      const row = read.get(id) as { common: number | null; tags: string | null };
      const has = (tag: RegExp) => tag.test(row.tags ?? "");
      const isVerb = has(/"v[15ks]/);
      tags = {
        common: !!row.common,
        isSuffix: !isVerb && has(/"(n-)?suf"/),
        isVerb,
      };
      known.set(id, tags);
    }
    return tags;
  };
}

const I_ROW: Readonly<Record<string, string>> = {
  ...{ う: "い", く: "き", ぐ: "ぎ", す: "し", つ: "ち" },
  ...{ ぬ: "に", ぶ: "び", む: "み", る: "り" },
};

/**
 * Whether `form` is the stem of the verb `word`, to which やすい can be joined: 過ごし, 食べ, 見, and つき
 * of 点く. Also that of a passive or a causative, 言われ and 食べさせ, but not しない and 食べたい.
 */
export function isStemOf(form: string, word: string): boolean {
  if (/[なた]い$/.test(form)) return false;
  if (/(?:す|為)る$/.test(word) && form === "し") return true;
  if (word === "来る" && form === "き") return true;
  if (form === word.slice(0, -1) || /[れせ]$/.test(form)) return true;
  const [beforeLast, last] = [...word].slice(-2);
  return form.endsWith(I_ROW[last]) || (last === "る" && form.endsWith(beforeLast));
}

const KANJI = /[々〇\u3400-\u9fff]/;

/**
 * Whether an entry is usually written as `word`. 歯 is は, and よわい only now and then, which is 齢. In kana
 * it is what the dictionary marks so, the particle の and not 野. 居る is marked as rare for いる only
 * because いる is mostly in kana.
 */
function usualSpellingIn(dict: Database.Database): (id: number, word: string) => boolean {
  const kanjiOf = dict.prepare("SELECT text, common FROM kanji WHERE entry_id = ? ORDER BY id");
  const misc = dict.prepare("SELECT misc FROM senses WHERE entry_id = ? ORDER BY id LIMIT 1");
  return (id, word) => {
    const kanji = kanjiOf.all(id) as { text: string; common: number }[];
    const isInKana = /\buk\b/.test((misc.pluck().get(id) as string | null) ?? "");
    if (!KANJI.test(word)) return kanji.length === 0 || isInKana;
    return (
      kanji.some(({ text, common }) => common && text === word) ||
      (isInKana && kanji[0]?.text === word)
    );
  };
}

/**
 * How often Tatoeba's index means each entry as a word by itself. One that is also a suffix does not
 * count right behind the stem of a verb: 易い is there 161 times, 146 of them as in 食べやすい, and 安い
 * 112 times. Verbs always count, as 始める of 食べ始める and する. A word that can be several entries
 * counts for the only common one, else for the only one of these that is usually spelled so, or for none.
 */
export function countEntries(
  dict: Database.Database,
  sentences: readonly { index: string }[],
): Map<number, number> {
  const meant = entriesMeantIn(dict);
  const tagsOf = tagsIn(dict);
  const isUsual = usualSpellingIn(dict);
  const entryOf = (piece: IndexPiece): number | undefined => {
    let ids = [...new Set(meant(piece))];
    if (ids.length > 1) ids = ids.filter((id) => tagsOf(id).common);
    if (ids.length > 1) ids = ids.filter((id) => isUsual(id, piece.word));
    return ids.length === 1 ? ids[0] : undefined;
  };
  const counts = new Map<number, number>();
  for (const { index } of sentences) {
    let joins = false;
    for (const piece of piecesOf(index)) {
      const id = entryOf(piece);
      if (id === undefined) {
        joins = false;
        continue;
      }
      const { isSuffix, isVerb } = tagsOf(id);
      if (!joins || !isSuffix) counts.set(id, (counts.get(id) ?? 0) + 1);
      joins = isVerb && isStemOf(piece.form, piece.word);
    }
  }
  return counts;
}

/** Each of `ids` by its place from 1 on, those that are equal by the middle of their places. */
function placesOf(ids: readonly number[], rank: (id: number) => number): Map<number, number> {
  const sorted = [...ids].sort((a, b) => rank(a) - rank(b));
  const places = new Map<number, number>();
  for (let from = 0, to = 0; from < sorted.length; from = to) {
    while (to < sorted.length && rank(sorted[to]) === rank(sorted[from])) to++;
    for (let i = from; i < to; i++) places.set(sorted[i], (from + 1 + to) / 2);
  }
  return places;
}

/** What each source weighs. Tatoeba has everyday words, the ranking is from novels, and the level holds both. */
const WEIGHTS = { tatoeba: 0.5, ranking: 0.25, level: 0.25 };
const STEPS = 100;
/** The first word stands this much above N5, as far as the words of N5 reach from its middle. */
const TOP = 6.5;

export interface LeveledWord {
  kanji: string;
  reading: string;
  level: number;
  /** Its place in `data/jlpt-words.csv`, if it has one. */
  rank: number | null;
}

/**
 * The frequency of each word in hundredths of a JLPT level, 650 to 50, so that it can stand where the
 * level stood: as many words are above 450 as N5 has, and so on. It goes by the place of the word in
 * the mean of three orders, on a scale of logarithms, since the 10th and the 100th word are as far
 * apart as the 1,000th and the 10,000th.
 */
export function mixFrequencies(
  words: ReadonlyMap<number, Pick<LeveledWord, "level" | "rank">>,
  counts: ReadonlyMap<number, number>,
): Map<number, number> {
  const ids = [...words.keys()].sort((a, b) => a - b);
  const byTatoeba = placesOf(ids, (id) => -(counts.get(id) ?? 0));
  const byRanking = placesOf(ids, (id) => words.get(id)!.rank ?? Number.MAX_SAFE_INTEGER);
  const byLevel = placesOf(ids, (id) => -words.get(id)!.level);
  const sum = new Map(
    ids.map((id) => [
      id,
      WEIGHTS.tatoeba * Math.log(byTatoeba.get(id)!) +
        WEIGHTS.ranking * Math.log(byRanking.get(id)!) +
        WEIGHTS.level * Math.log(byLevel.get(id)!),
    ]),
  );

  const ends = [{ place: 1, value: TOP }];
  for (let level = 5; level >= 1; level--) {
    const place = ids.filter((id) => words.get(id)!.level >= level).length;
    if (place > ends[ends.length - 1].place) ends.push({ place, value: level - 0.5 });
  }
  const valueAt = (place: number) => {
    const next = Math.max(
      1,
      ends.findIndex((end) => place <= end.place),
    );
    const [from, to] = [ends[next - 1], ends[next]];
    const share = Math.log(place / from.place) / Math.log(to.place / from.place);
    return from.value + (to.value - from.value) * share;
  };
  return new Map(
    [...placesOf(ids, (id) => sum.get(id)!)].map(([id, place]) => [
      id,
      Math.round(valueAt(place) * STEPS),
    ]),
  );
}

/** The words of `data/jlpt-words.csv`, by their ids. */
export function readLeveledWords(): Map<number, LeveledWord> {
  return new Map(
    rowsOf(resolve(DATA, "jlpt-words.csv")).map(([id, kanji, reading, level, rank]) => [
      Number(id),
      { kanji, reading, level: Number(level), rank: rank ? Number(rank) : null },
    ]),
  );
}

/** How often Tatoeba has each word of `data/word-frequency.csv`, by its id. */
export function readWordCounts(): Map<number, number> {
  return new Map(rowsOf(WORD_FREQUENCY_CSV).map(([id, , , times]) => [Number(id), Number(times)]));
}

/** The frequency of each word in `data/word-frequency.csv`, by its id. */
export function readWordFrequencies(): Map<number, number> {
  return new Map(
    rowsOf(WORD_FREQUENCY_CSV).map(([id, , , , frequency]) => [Number(id), Number(frequency)]),
  );
}

/** Adds the column `entries.frequency`, and fills it for the words that have a level. */
export function setWordFrequencies(
  db: Database.Database,
  frequencies: ReadonlyMap<number, number>,
): void {
  const columns = db.pragma("table_info(entries)") as { name: string }[];
  if (!columns.some(({ name }) => name === "frequency"))
    db.exec("ALTER TABLE entries ADD COLUMN frequency INTEGER");
  const update = db.prepare("UPDATE entries SET frequency = ? WHERE id = ?");
  let set = 0;
  db.transaction(() => {
    db.exec("UPDATE entries SET frequency = NULL");
    for (const [id, frequency] of frequencies) set += update.run(frequency, id).changes;
  })();
  console.log(`  ${set} of ${frequencies.size} words have a frequency`);
  if (set < frequencies.size * 0.99) throw new Error("Too many words are not in this dictionary");
}
