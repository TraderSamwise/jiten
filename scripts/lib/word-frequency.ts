import type Database from "better-sqlite3";
import { readFileSync } from "fs";
import { resolve } from "path";
import { toHiragana } from "wanakana";
import { parseCsvLine, type ListedWord } from "./jlpt";
import { entriesMeantIn, piecesOf, type Piece } from "./tatoeba";

const DATA = resolve(__dirname, "../../data");
export const WORD_FREQUENCY_CSV = resolve(DATA, "word-frequency.csv");

const rowsOf = (file: string) =>
  readFileSync(file, "utf8").trim().split("\n").slice(1).map(parseCsvLine);

interface Tags {
  common: boolean;
  /** In some sense, 易い of 食べやすい and 自身 of 彼自身. Not たい, 難い にくい and っ放し, which are never anything else. */
  isSuffix: boolean;
  /** No suffix although する has such a sense too. */
  isVerb: boolean;
}

const SUFFIX = /^(n-)?suf$/;

function tagsIn(dict: Database.Database): (id: number) => Tags {
  const commonOf = dict.prepare("SELECT common FROM entries WHERE id = ?").pluck();
  const sensesOf = dict
    .prepare("SELECT part_of_speech FROM senses WHERE entry_id = ? ORDER BY id")
    .pluck();
  const known = new Map<number, Tags>();
  return (id) => {
    let tags = known.get(id);
    if (!tags) {
      const senses = (sensesOf.all(id) as (string | null)[]).map(
        (sense) => JSON.parse(sense ?? "[]") as string[],
      );
      const all = senses.flat();
      const isVerb = all.some((tag) => /^v[15ks]/.test(tag));
      const isNothingElse =
        senses.every((tags) => tags.some((tag) => SUFFIX.test(tag)) && !tags.includes("n")) ||
        !!senses[0]?.some((tag) => /^aux/.test(tag));
      tags = {
        common: !!commonOf.get(id),
        isSuffix: !isVerb && !isNothingElse && all.some((tag) => SUFFIX.test(tag)),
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

/** Whether the sentence has a form in kana that a word read so can have: いた of いる, and not of おる. */
function isFormOf(form: string, reading: string): boolean {
  const stem = reading.length > 1 ? reading.slice(0, -1) : reading;
  return toHiragana(form).startsWith(toHiragana(stem));
}

/**
 * Finds the entry that a piece of the index is. Of several words with the spelling it is the one that the
 * sentence has in kana, then the common one, then the one usually spelled so, 歯 は and not よわい. What is
 * left is the easiest word of the list, and of two alike the more frequent.
 */
export function entryFinder(
  dict: Database.Database,
  list: readonly ListedWord[],
): (piece: Piece) => number | undefined {
  const meant = entriesMeantIn(dict);
  const tagsOf = tagsIn(dict);
  const isUsual = usualSpellingIn(dict);
  const readingsOf = dict.prepare("SELECT text FROM kana WHERE entry_id = ?").pluck();
  const listed = new Map(list.map((word) => [word.id, word]));
  const byUse = (a: number, b: number) => {
    const [x, y] = [listed.get(a), listed.get(b)];
    if (!x || !y) return Number(!x) - Number(!y);
    return y.level - x.level || x.frequencyRank - y.frequencyRank || 0;
  };
  return (piece) => {
    // The index has になる as one word.
    const word = piece.word === "になる" ? "成る" : piece.word;
    let ids = [...new Set(meant({ ...piece, word }))];
    const keep = (fits: (id: number) => boolean) => {
      const fitting = ids.length > 1 ? ids.filter(fits) : [];
      if (fitting.length > 0) ids = fitting;
    };
    if (!piece.reading && !KANJI.test(piece.form) && KANJI.test(word)) {
      const reads = (fits: (reading: string) => boolean) =>
        keep((id) => (readingsOf.all(id) as string[]).some(fits));
      // さっき is a word of its own, and no form of さき.
      reads((reading) => toHiragana(reading) === toHiragana(piece.form));
      reads((reading) => isFormOf(piece.form, reading));
    }
    keep((id) => tagsOf(id).common);
    keep((id) => isUsual(id, word));
    return ids.sort(byUse)[0];
  };
}

/**
 * How often Tatoeba's index means each entry as a word by itself. One that can also be a suffix does not
 * count right behind the stem of a verb: 易い is there 161 times, 148 of them as in 食べやすい, and 安い
 * 112 times. Verbs always count, as 始める of 食べ始める and する, but not 得る うる of なり得る, a form of old.
 */
export function countEntries(
  dict: Database.Database,
  sentences: readonly { index: string }[],
  list: readonly ListedWord[],
): Map<number, number> {
  const entryOf = entryFinder(dict, list);
  const tagsOf = tagsIn(dict);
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
  const sorted = [...ids].sort((a, b) => rank(a) - rank(b) || 0);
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

/**
 * The frequency of each word in hundredths of a JLPT level, 650 to 50, so that it can stand where the
 * level stood: as many words are above 450 as N5 has, and so on. It goes by the place of the word in
 * the mean of three orders, on a scale of logarithms, since the 10th and the 100th word are as far
 * apart as the 1,000th and the 10,000th.
 */
export function mixFrequencies(
  words: ReadonlyMap<number, Pick<ListedWord, "level" | "frequencyRank">>,
  counts: ReadonlyMap<number, number>,
): Map<number, number> {
  const ids = [...words.keys()].sort((a, b) => a - b);
  const byTatoeba = placesOf(ids, (id) => -(counts.get(id) ?? 0));
  const byRanking = placesOf(ids, (id) => words.get(id)!.frequencyRank);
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
