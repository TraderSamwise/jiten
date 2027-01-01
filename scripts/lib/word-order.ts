import type Database from "better-sqlite3";
import * as fs from "fs";
import * as path from "path";
import { parseCsvLine, readWordList, type ListedWord } from "./jlpt";

const DATA = path.resolve(__dirname, "../../data");
/** How often a word stands in the sentences of Tatoeba, by `scripts/build-word-counts.ts`. */
export const COUNTS_PATH = path.join(DATA, "tatoeba-counts.csv");
const SETS_PATH = path.join(DATA, "word-sets.csv");

/** A count in everyday sentences weighs more than our ranking, which is mostly by novels. */
const WEIGHT_OF_COUNT = 2;

const readRows = (file: string) =>
  fs.readFileSync(file, "utf8").trim().split("\n").slice(1).map(parseCsvLine);

export const readCounts = () =>
  new Map(readRows(COUNTS_PATH).map(([id, count]) => [Number(id), Number(count)]));

/** Words that are learned together, such as the days of the week, in their own order. */
export interface WordSet {
  ids: number[];
  /** Where the first of them stands at the latest, counted from 1. */
  latestPlace: number;
}

export function readSets(): WordSet[] {
  const sets = new Map<string, WordSet>();
  for (const [name, latest, id] of readRows(SETS_PATH)) {
    const set = sets.get(name) ?? { ids: [], latestPlace: latest ? Number(latest) : Infinity };
    set.ids.push(Number(id));
    sets.set(name, set);
  }
  return [...sets.values()];
}

export interface OrderingData {
  counts: ReadonlyMap<number, number>;
  sets: readonly WordSet[];
  /** Words that are only grammar. They come last. */
  grammar: ReadonlySet<number>;
}

/** The ids of the words of one level, the most useful first. */
export function orderLevel(words: readonly ListedWord[], data: OrderingData): number[] {
  const placesBy = (compare: (a: ListedWord, b: ListedWord) => number) =>
    new Map(words.toSorted(compare).map(({ id }, place) => [id, place]));
  const byRank = (a: ListedWord, b: ListedWord) => a.frequencyRank - b.frequencyRank || a.id - b.id;
  const countOf = ({ id }: ListedWord) => data.counts.get(id) ?? 0;
  const inRanking = placesBy(byRank);
  const inCounts = placesBy((a, b) => countOf(b) - countOf(a) || byRank(a, b));
  const score = (id: number) => inRanking.get(id)! + WEIGHT_OF_COUNT * inCounts.get(id)!;
  const mixed = words
    .map(({ id }) => id)
    .sort((a, b) => score(a) - score(b) || inCounts.get(a)! - inCounts.get(b)!);

  // A whole set stands where the first of its words would, or at its latest place.
  const sets = data.sets
    .map((set) => ({ ...set, ids: set.ids.filter((id) => inRanking.has(id)) }))
    .filter(({ ids }) => ids.length > 0)
    .sort((a, b) => a.latestPlace - b.latestPlace || 0);
  const setOf = new Map(sets.flatMap(({ ids }) => ids.map((id) => [id, ids] as const)));
  const isLast = (id: number) => data.grammar.has(id) && !setOf.has(id);
  const content = mixed.filter((id) => !isLast(id));
  const groups = [...new Set(content.map((id) => setOf.get(id) ?? [id]))];
  for (const { ids, latestPlace } of sets) {
    const from = groups.indexOf(ids);
    let to = from;
    while (groups.slice(0, to).flat().length >= latestPlace) to--;
    groups.splice(to, 0, ...groups.splice(from, 1));
  }
  return [...groups.flat(), ...mixed.filter(isLast)];
}

/** Of a sense that says more than how a sentence is built: すみません, もうすぐ, どのくらい. */
const SAYS_MORE = /^(int|adv|n|adj-(no|na|pn))$/;

/**
 * Particles, auxiliaries and the copula, by their first sense, and expressions written in kana, as
 * ことがある, or that end in いい, as 方がいい. A few are among them that say more, as やってくる.
 */
export function readGrammar(db: Database.Database): Set<number> {
  const senses = db
    .prepare(
      `SELECT entry_id, part_of_speech, ', ' || COALESCE(misc, '') || ',' LIKE '%, uk,%' OR NOT EXISTS (
         SELECT 1 FROM kanji WHERE kanji.entry_id = senses.entry_id AND common) AS in_kana
       FROM senses WHERE entry_id IN (SELECT id FROM entries WHERE common) ORDER BY id`,
    )
    .all() as { entry_id: number; part_of_speech: string | null; in_kana: number }[];
  const grammar = new Set<number>();
  const known = new Set<number>();
  const expressions = new Set<number>();
  for (const { entry_id, part_of_speech, in_kana } of senses) {
    const parts: string[] = JSON.parse(part_of_speech ?? "[]");
    if (!known.has(entry_id)) {
      known.add(entry_id);
      if (parts.includes("exp")) {
        if (in_kana || parts.includes("adj-ix")) expressions.add(entry_id);
      } else if (/^(prt|aux|cop)/.test(parts[0] ?? "")) grammar.add(entry_id);
    }
    if (parts.some((part) => SAYS_MORE.test(part))) expressions.delete(entry_id);
  }
  return new Set([...grammar, ...expressions]);
}

/**
 * Gives each word of `data/jlpt-words.csv` its place among all of them, in a column of its own:
 * the easiest level first, and within a level as `orderLevel()` has it. Others get none.
 */
export function setListRanks(db: Database.Database): void {
  const list = readWordList();
  const data = { counts: readCounts(), sets: readSets(), grammar: readGrammar(db) };
  const ranked = [5, 4, 3, 2, 1].flatMap((level) =>
    orderLevel(
      list.filter((word) => word.level === level),
      data,
    ),
  );
  const columns = db.pragma("table_info(entries)") as { name: string }[];
  if (!columns.some(({ name }) => name === "list_rank"))
    db.exec("ALTER TABLE entries ADD COLUMN list_rank INTEGER");
  const update = db.prepare("UPDATE entries SET list_rank = ? WHERE id = ?");
  let found = 0;
  db.transaction(() => {
    db.exec("UPDATE entries SET list_rank = NULL");
    ranked.forEach((id, i) => (found += update.run(i + 1, id).changes));
  })();
  console.log(`  ${found} words have a place in the lists`);
}
