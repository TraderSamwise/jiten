/**
 * How frequent each word with a JLPT level is, for the order of search results and of the words a tap finds.
 *
 * Usage: yarn build:word-freq <folder> <day of the download>
 *        yarn build:word-freq    after a change of data/jlpt-words.csv, with the counts there are
 *
 * <folder> holds `jpn_indices.csv` and `jpn_sentences.tsv`, unpacked from https://tatoeba.org/downloads
 * (CC BY 2.0 FR). Needs `assets/dictionary.db`, to know which entry a word of the index is.
 *
 * Output: data/word-frequency.csv. data/README.md says what is in it, and names the two files.
 */

import Database from "better-sqlite3";
import { writeFileSync } from "fs";
import { DICT_DB_PATH } from "../test/dictionary-db";
import { readWordList, type ListedWord } from "./lib/jlpt";
import { indexedSentences, readTatoeba, sumOf } from "./lib/tatoeba";
import {
  countEntries,
  mixFrequencies,
  readWordCounts,
  WORD_FREQUENCY_CSV,
} from "./lib/word-frequency";

function countIn(folder: string, day: string, list: readonly ListedWord[]): Map<number, number> {
  const dict = new Database(DICT_DB_PATH, { readonly: true });
  const files = readTatoeba(folder);
  const sentences = [...indexedSentences(...files)];
  const counts = countEntries(dict, sentences, list);
  dict.close();
  console.log(`${sentences.length} sentences of ${day}`);
  console.log(`sha256 of the files: ${files.map(sumOf).join(" ")}`);
  return counts;
}

function main() {
  const [folder, day] = process.argv.slice(2);
  if (folder && !/^\d{4}-\d\d-\d\d$/.test(day ?? ""))
    throw new Error("Usage: yarn build:word-freq [<folder> <yyyy-mm-dd>]");

  const list = readWordList();
  const words = new Map(list.map((word) => [word.id, word]));
  const counts = folder ? countIn(folder, day, list) : readWordCounts();
  const isNew = (id: number) => !folder && !counts.has(id);
  const added = [...words]
    .filter(([id]) => isNew(id))
    .map(([, { kanji, reading }]) => kanji || reading);
  if (added.length > 0)
    throw new Error(`Not counted yet, so Tatoeba's files are needed: ${added.join(", ")}`);
  const frequencies = mixFrequencies(words, counts);

  const quoted = (text: string) => (/[",]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text);
  const rows = [...words]
    .sort(([a], [b]) => frequencies.get(b)! - frequencies.get(a)! || a - b)
    .map(([id, { kanji, reading }]) =>
      [id, quoted(kanji), quoted(reading), counts.get(id) ?? 0, frequencies.get(id)].join(","),
    );
  writeFileSync(
    WORD_FREQUENCY_CSV,
    `jmdict_id,kanji,reading,tatoeba,frequency\n${rows.join("\n")}\n`,
  );
  const seen = [...words.keys()].filter((id) => counts.get(id)).length;
  console.log(`${rows.length} words, ${seen} of them in Tatoeba`);
}

main();
