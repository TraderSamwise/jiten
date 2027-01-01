/**
 * Count how often each word of `data/jlpt-words.csv` stands in Tatoeba's Japanese index, for the
 * order of the word lists. Needs the built dictionary, which says what word a spelling is.
 *
 * Usage: yarn build:word-counts <folder>
 *
 * <folder> holds `jpn_indices.csv` and `jpn_sentences.tsv`, unpacked from https://tatoeba.org/downloads
 * (CC BY 2.0 FR). Output: data/tatoeba-counts.csv. Put the day of the download in data/README.md.
 */

import Database from "better-sqlite3";
import * as fs from "fs";
import * as path from "path";
import { ASSETS_DIR } from "./lib/download";
import { readWordList, type ListedWord } from "./lib/jlpt";
import { readIndex, readTatoeba, sumOf, type Piece } from "./lib/tatoeba";
import { COUNTS_PATH } from "./lib/word-order";

/** Of each spelling the words that have it. */
type Spellings = Map<string, number[]>;

function readSpellings(db: Database.Database, table: "kanji" | "kana"): Spellings {
  const spellings: Spellings = new Map();
  const rows = db.prepare(`SELECT text, entry_id FROM ${table} ORDER BY id`).raw().all();
  for (const [text, id] of rows as [string, number][]) {
    const words = spellings.get(text) ?? [];
    if (!words.includes(id)) spellings.set(text, [...words, id]);
  }
  return spellings;
}

/**
 * Which entry a word of the index is. Without a reading, one in kana is rather a word that has no
 * kanji. Of several it is the one in the list, then the easiest, then the most frequent.
 */
export function makeFinder(db: Database.Database, list: readonly ListedWord[]) {
  const [kanji, kana] = [readSpellings(db, "kanji"), readSpellings(db, "kana")];
  const withKanji = new Set([...kanji.values()].flat());
  const listed = new Map(list.map((word) => [word.id, word]));
  const orAll = (some: number[], all: number[]) => (some.length > 0 ? some : all);

  return ({ word, reading }: Pick<Piece, "word" | "reading">): number | undefined => {
    if (reading?.startsWith("#")) return Number(reading.slice(1));
    const [written, spoken] = [kanji.get(word) ?? [], kana.get(word) ?? []];
    const isRead = (id: number) => !!reading && !!kana.get(reading)?.includes(id);
    const found = reading
      ? orAll(written.filter(isRead), spoken.filter(isRead))
      : orAll(
          written,
          orAll(
            spoken.filter((id) => !withKanji.has(id)),
            spoken,
          ),
        );
    const inList = found.flatMap((id) => listed.get(id) ?? []);
    inList.sort((a, b) => b.level - a.level || a.frequencyRank - b.frequencyRank);
    return inList[0]?.id ?? found[0];
  };
}

function main() {
  const [folder] = process.argv.slice(2);
  if (!folder) throw new Error("Usage: yarn build:word-counts <folder>");
  const files = readTatoeba(folder);
  const list = readWordList();
  const db = new Database(path.join(ASSETS_DIR, "dictionary.db"), { readonly: true });
  const find = makeFinder(db, list);
  db.close();
  const counts = new Map(list.map(({ id }) => [id, 0]));
  for (const piece of readIndex(...files)) {
    const id = find(piece);
    if (id !== undefined && counts.has(id)) counts.set(id, counts.get(id)! + 1);
  }
  const seen = [...counts].filter(([, count]) => count > 0).sort(([a], [b]) => a - b);
  fs.writeFileSync(COUNTS_PATH, `jmdict_id,count\n${seen.map((row) => `${row}\n`).join("")}`);
  console.log(`${seen.length} of ${list.length} words are in the index`);
  console.log(`sha256 of the files: ${files.map(sumOf).join(" ")}`);
}

if (require.main === module) main();
