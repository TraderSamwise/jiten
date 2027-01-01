import { createHash } from "crypto";
import * as fs from "fs";
import * as path from "path";
import type Database from "better-sqlite3";

/** A word as the dictionary has it, its reading or `#` and an id if the index names one, and how it stands there. */
export interface Piece {
  /** All of it, as the index has it. */
  raw: string;
  word: string;
  reading?: string;
  form: string;
}

const PIECE = /^([^([{~|]+)(?:\|\d+)?(?:\(([^)]*)\))?(?:\[\d+\])?(?:\{([^}]*)\})?/;

const rowsOf = (file: string) => file.split("\n").map((line) => line.split("\t"));

/** 諦める{諦めて} and 為る(する){した}, one after the other. */
export const piecesOf = (index: string): Piece[] =>
  index
    .trim()
    .split(/\s+/)
    .flatMap((raw) => {
      const [, word, reading, form = word] = PIECE.exec(raw) ?? [];
      return word ? [{ raw, word, reading, form }] : [];
    });

/** The sentences that have an index. One that is there twice, under two ids, comes once. */
export function* indexedSentences(
  indices: string,
  sentences: string,
  leftOut: ReadonlySet<string> = new Set(),
): Generator<{ id: string; text: string; index: string }> {
  const texts = new Map(rowsOf(sentences).map(([id, , text]) => [id, text]));
  const seen = new Set([...leftOut].map((id) => texts.get(id)));
  for (const [id, , index] of rowsOf(indices)) {
    const text = texts.get(id);
    if (!text || !index || seen.has(text)) continue;
    seen.add(text);
    yield { id, text, index };
  }
}

/** The words of each of these sentences. */
export function* readIndex(...files: Parameters<typeof indexedSentences>): Generator<Piece> {
  for (const { index } of indexedSentences(...files)) yield* piecesOf(index);
}

/** `jpn_indices.csv` and `jpn_sentences.tsv`, unpacked from https://tatoeba.org/downloads (CC BY 2.0 FR). */
export const readTatoeba = (folder: string): [indices: string, sentences: string] => [
  fs.readFileSync(path.join(folder, "jpn_indices.csv"), "utf8"),
  fs.readFileSync(path.join(folder, "jpn_sentences.tsv"), "utf8"),
];

export const sumOf = (file: string) => createHash("sha256").update(file).digest("hex");

/** Finds the entries that an index word such as 為る(する){した} can mean. */
export function entriesMeantIn(dict: Database.Database) {
  const ids = (sql: string) => {
    const statement = dict.prepare(sql).pluck();
    return (...params: (string | number)[]) => statement.all(...params) as number[];
  };
  const written = ids("SELECT entry_id FROM kanji WHERE text = ?");
  const writtenAndRead = ids(
    "SELECT entry_id FROM kanji WHERE text = ? AND entry_id IN (SELECT entry_id FROM kana WHERE text = ?)",
  );
  const heard = ids("SELECT entry_id FROM kana WHERE text = ?");
  const kanjiOf = ids("SELECT id FROM kanji WHERE entry_id = ?");

  return ({ word, reading }: Pick<Piece, "word" | "reading">): number[] => {
    if (reading?.startsWith("#")) return [Number(reading.slice(1))];
    const inKanji = reading ? writtenAndRead(word, reading) : written(word);
    if (inKanji.length > 0) return inKanji;
    const inKana = heard(word);
    const kanaOnly = inKana.filter((id) => kanjiOf(id).length === 0);
    return kanaOnly.length > 0 ? kanaOnly : inKana;
  };
}
