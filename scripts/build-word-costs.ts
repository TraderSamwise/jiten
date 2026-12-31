/**
 * Count the words of Tatoeba's Japanese index, for the word boundaries of the reader.
 *
 * Usage: yarn build:word-costs <folder> <day of the download> [<sentence ids to leave out, one per line>]
 *
 * <folder> holds `jpn_indices.csv` and `jpn_sentences.tsv`, unpacked from https://tatoeba.org/downloads
 * (CC BY 2.0 FR). With ids left out, a test can use sentences the counts have never seen.
 *
 * Output: packages/japanese-reader/src/word-costs.ts, with the day and the sums of the two files.
 */

import { createHash } from "crypto";
import * as fs from "fs";
import * as path from "path";

const OUT = path.resolve(__dirname, "../packages/japanese-reader/src/word-costs.ts");
const PIECE = /^([^([{~|]+)(?:\|\d+)?(?:\([^)]*\))?(?:\[\d+\])?(?:\{([^}]*)\})?/;
const JOINED = /^(.{2,}?)(の|が|を|に|は|へ|と|も|や|な|で|だ|から|まで|より)$/;
const KANJI = /[一-鿿々〇]/;
const MIN_SEEN = 2;
const STEPS = 4;

const rowsOf = (file: string) => file.split("\n").map((line) => line.split("\t"));
const add = (counts: Map<string, number>, form: string, times: number) =>
  counts.set(form, (counts.get(form) ?? 0) + times);

/** How often each form stands in the index. A sentence that is there twice counts once. */
function countForms(indices: string, sentences: string, leftOut: ReadonlySet<string>) {
  const texts = new Map(rowsOf(sentences).map(([id, , text]) => [id, text]));
  // Tatoeba has some sentences twice, under two ids.
  const textsLeftOut = new Set([...leftOut].map((id) => texts.get(id)));
  const seen = new Map<string, number>();
  const counted = new Set<string>();
  for (const [id, , index] of rowsOf(indices)) {
    const text = texts.get(id);
    if (!text || !index || counted.has(text) || textsLeftOut.has(text)) continue;
    counted.add(text);
    for (const piece of index.trim().split(/\s+/)) {
      const [, word, form = word] = PIECE.exec(piece) ?? [];
      if (form) add(seen, form, 1);
    }
  }
  return seen;
}

/** The index joins some words, 彼の, につれ and ような. Of a form with kanji only the kana behind the last one count. */
function countParts(seen: ReadonlyMap<string, number>) {
  const parts = new Map<string, number>();
  for (const [form, times] of seen) {
    const [, front = "", particle] = JOINED.exec(form) ?? [];
    const behindNi = form.length > 2 && form.startsWith("に") ? form.slice(1) : "";
    const split = seen.has(behindNi)
      ? ["に", behindNi]
      : (seen.get(front) ?? 0) > times
        ? [front, particle]
        : [form];
    for (const part of split) {
      const tail = part.split(KANJI).pop()!;
      if (tail) add(parts, tail === part ? part : `~${tail}`, times);
    }
  }
  return parts;
}

/**
 * なければ|いけません, うまく|いった and に|なって of 世話になって are listed as one, and an answer may well begin or end between
 * the two. A short word is only taken for two if both are frequent: なだらか is not なだ|らか.
 */
function isTwoForms(form: string, costs: ReadonlyMap<string, number>): boolean {
  // The dictionary has このよう and このように, each as one word.
  if (/^[こそあど]のよう/.test(form)) return false;
  const length = form.replace("~", "").length;
  const limit = length < 5 ? 0 : length === 5 ? 10 : 12;
  const isKnown = (part: string, max: number) => (costs.get(part) ?? Infinity) <= max * STEPS;
  if (/^~[にをが](?!っ)..+$/.test(form) && isKnown(form.slice(2), 10)) return true;
  for (let at = 2; at <= form.length - 2; at++)
    if (isKnown(form.slice(0, at), limit) && isKnown(form.slice(at), limit)) return true;
  return false;
}

/** The table of `word-costs.ts`: line n has the forms that cost n steps. */
export function makeWordCosts(
  indices: string,
  sentences: string,
  leftOut: ReadonlySet<string> = new Set(),
): string {
  const parts = countParts(countForms(indices, sentences, leftOut));
  const total = [...parts.values()].reduce((sum, times) => sum + times, 0);
  const costs = new Map(
    [...parts]
      .filter(([form, times]) => times >= MIN_SEEN && /^~?[ぁ-ゖー]+$/.test(form))
      .sort(([a], [b]) => a.length - b.length || (a < b ? -1 : 1))
      .map(([form, times]): [string, number] => [
        form,
        Math.round(-Math.log(times / total) * STEPS),
      ]),
  );
  for (const form of costs.keys()) if (isTwoForms(form, costs)) costs.delete(form);
  const lines: string[][] = [];
  for (const [form, cost] of costs) (lines[cost] ??= []).push(form);
  return Array.from(lines, (forms = []) => forms.join(" ")).join("\n");
}

export const sumOf = (file: string) => createHash("sha256").update(file).digest("hex");

function main() {
  const [folder, day, without] = process.argv.slice(2);
  if (!folder || !/^\d{4}-\d\d-\d\d$/.test(day ?? ""))
    throw new Error("Usage: yarn build:word-costs <folder> <yyyy-mm-dd> [<ids to leave out>]");
  const [indices, sentences] = ["jpn_indices.csv", "jpn_sentences.tsv"].map((file) =>
    fs.readFileSync(path.join(folder, file), "utf8"),
  );
  const leftOut = without ? fs.readFileSync(without, "utf8").split(/\s+/).filter(Boolean) : [];
  const table = makeWordCosts(indices, sentences, new Set(leftOut));
  fs.writeFileSync(
    OUT,
    `/**
 * Made by scripts/build-word-costs.ts from the Japanese index of Tatoeba (https://tatoeba.org, CC BY 2.0 FR). Not to be
 * edited by hand.
 *
 * Downloaded ${day}. sha256:
 *   jpn_indices.csv   ${sumOf(indices)}
 *   jpn_sentences.tsv ${sumOf(sentences)}
 *   this table        ${sumOf(table)}
 */

/** Steps of one natural logarithm. */
export const COST_STEPS = ${STEPS};

/** Line n has the forms that cost n steps, minus the logarithm of their share of all words. ~ stands for kanji. */
export const FORMS_BY_COST = \`${table}\`;
`,
  );
  console.log(
    `${table.split(/\s+/).filter(Boolean).length} forms, ${Math.round(Buffer.byteLength(table) / 1024)} KB`,
  );
}

if (require.main === module) main();
