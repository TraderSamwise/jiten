import type Database from "better-sqlite3";
import { createHash } from "crypto";
import { readFileSync } from "fs";
import { join } from "path";

/** A word of the index: as the dictionary has it, its reading or `#id` if given, and as the sentence has it. */
const PIECE = /^([^([{~|]+)(?:\|\d+)?(?:\(([^)]*)\))?(?:\[\d+\])?(?:\{([^}]*)\})?/;

export interface IndexPiece {
  raw: string;
  word: string;
  reading?: string;
  form: string;
}

/** 諦める{諦めて} and 為る(する){した}, one after the other. */
export function piecesOf(index: string): IndexPiece[] {
  return index
    .trim()
    .split(/ +/)
    .flatMap((raw) => {
      const [, word, reading, form = word] = PIECE.exec(raw) ?? [];
      return word ? [{ raw, word, reading, form }] : [];
    });
}

/**
 * The sentences of <folder> that have an index, each text once, by id. <folder> holds
 * `jpn_sentences.tsv` and `jpn_indices.csv`, unpacked from https://tatoeba.org/downloads.
 */
export function readSentences(folder: string): { text: string; index: string }[] {
  const rows = (file: string) =>
    readFileSync(join(folder, file), "utf8")
      .split("\n")
      .map((line) => line.split("\t"));
  const texts = new Map(rows("jpn_sentences.tsv").map(([id, , text]) => [id, text]));
  const sentences = new Map<string, { id: number; text: string; index: string }>();
  for (const [id, , index] of rows("jpn_indices.csv")) {
    const text = texts.get(id);
    if (text && index && !sentences.has(text)) {
      sentences.set(text, { id: Number(id), text: text.trim(), index });
    }
  }
  return [...sentences.values()].sort((a, b) => a.id - b.id);
}

export const sumOfFile = (folder: string, file: string) =>
  createHash("sha256")
    .update(readFileSync(join(folder, file)))
    .digest("hex");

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

  return ({ word, reading }: Pick<IndexPiece, "word" | "reading">): number[] => {
    if (reading?.startsWith("#")) return [Number(reading.slice(1))];
    const inKanji = reading ? writtenAndRead(word, reading) : written(word);
    if (inKanji.length > 0) return inKanji;
    const inKana = heard(word);
    const kanaOnly = inKana.filter((id) => kanjiOf(id).length === 0);
    return kanaOnly.length > 0 ? kanaOnly : inKana;
  };
}
