import { createHash } from "crypto";
import * as fs from "fs";
import * as path from "path";

/** A word as the dictionary has it, its reading or `#` and an id if the index names one, and how it stands there. */
export interface Piece {
  word: string;
  reading?: string;
  form: string;
}

const PIECE = /^([^([{~|]+)(?:\|\d+)?(?:\(([^)]*)\))?(?:\[\d+\])?(?:\{([^}]*)\})?/;

const rowsOf = (file: string) => file.split("\n").map((line) => line.split("\t"));

/** The words of each sentence in Tatoeba's Japanese index. A sentence that is there twice counts once. */
export function* readIndex(
  indices: string,
  sentences: string,
  leftOut: ReadonlySet<string> = new Set(),
): Generator<Piece> {
  const texts = new Map(rowsOf(sentences).map(([id, , text]) => [id, text]));
  // Tatoeba has some sentences twice, under two ids.
  const seen = new Set([...leftOut].map((id) => texts.get(id)));
  for (const [id, , index] of rowsOf(indices)) {
    const text = texts.get(id);
    if (!text || !index || seen.has(text)) continue;
    seen.add(text);
    for (const piece of index.trim().split(/\s+/)) {
      const [, word, reading, form = word] = PIECE.exec(piece) ?? [];
      if (word) yield { word, reading, form };
    }
  }
}

/** `jpn_indices.csv` and `jpn_sentences.tsv`, unpacked from https://tatoeba.org/downloads (CC BY 2.0 FR). */
export const readTatoeba = (folder: string): [indices: string, sentences: string] => [
  fs.readFileSync(path.join(folder, "jpn_indices.csv"), "utf8"),
  fs.readFileSync(path.join(folder, "jpn_sentences.tsv"), "utf8"),
];

export const sumOf = (file: string) => createHash("sha256").update(file).digest("hex");
