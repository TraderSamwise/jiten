/**
 * Taps on modern sentences, judged by a person's choice of word.
 *
 * Tatoeba's index names the dictionary word behind each piece of a sentence, so unlike the
 * Bocchan sweep this one can say which answer is right. It is not always: a piece it calls
 * two words can be a set phrase to the dictionary. Compare two runs and read the diff.
 *
 *   yarn sweep:tatoeba --sentences <dir> --out before.tsv [--count 2000] [--seed 185] [--shard 0/4]
 *   yarn sweep:tatoeba --diff before.tsv after.tsv
 *
 * <dir> holds jpn_sentences.tsv and jpn_indices.csv, unpacked from
 * https://tatoeba.org/downloads. Join the files of several shards with cat. Needs both
 * dictionaries in assets/, so this is a local gate and does not run in CI.
 */
import Database from "better-sqlite3";
import { readFileSync, writeFileSync } from "fs";
import { join } from "path";

import type { ReaderSqlDb } from "../packages/japanese-reader/src/backend";
import { smartLookupWithOffset } from "../packages/japanese-reader/src/lookup";
import { DICT_DB_PATH, EXT_DB_PATH } from "../test/dictionary-db";

/** What the reader sends of the text before a tap and from it on (reader-webview/src/index.ts). */
const BEFORE = 15;
const FROM_TAP = 20;

function arg(name: string, fallback = ""): string {
  const at = process.argv.indexOf(name);
  return at >= 0 ? process.argv[at + 1] : fallback;
}

/** A shuffle that is the same on every machine (mulberry32). */
function sample<T>(items: T[], count: number, seed: number): T[] {
  const random = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const picked = [...items];
  for (let i = 0; i < Math.min(count, picked.length); i++) {
    const j = i + Math.floor(random() * (picked.length - i));
    [picked[i], picked[j]] = [picked[j], picked[i]];
  }
  return picked.slice(0, count);
}

function readSentences(dir: string): { text: string; index: string }[] {
  const rows = (file: string) =>
    readFileSync(join(dir, file), "utf8")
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

async function sweep() {
  const [folder, out] = [arg("--sentences"), arg("--out")];
  if (!folder || !out) throw new Error("Give --sentences <dir> and --out <file>.");
  const dict = new Database(DICT_DB_PATH, { readonly: true });
  const ext = new Database(EXT_DB_PATH, { readonly: true });
  const wrap = (db: Database.Database): ReaderSqlDb => ({
    getAllAsync: async <T>(sql: string, p: unknown[] = []) => db.prepare(sql).all(...p) as T[],
    getFirstAsync: async <T>(sql: string, p: unknown[] = []) =>
      (db.prepare(sql).get(...p) as T) ?? null,
  });
  const [dictDb, extDb] = [wrap(dict), wrap(ext)];
  const ids = (sql: string, ...params: string[]) =>
    dict
      .prepare(sql)
      .pluck()
      .all(...params) as number[];

  /** The entries that an index word such as 為る(する){した} can mean. */
  const meant = (word: string, reading?: string): number[] => {
    if (reading?.startsWith("#")) return [Number(reading.slice(1))];
    const written = reading
      ? ids(
          "SELECT entry_id FROM kanji WHERE text = ? AND entry_id IN (SELECT entry_id FROM kana WHERE text = ?)",
          word,
          reading,
        )
      : ids("SELECT entry_id FROM kanji WHERE text = ?", word);
    if (written.length > 0) return written;
    const heard = ids("SELECT entry_id FROM kana WHERE text = ?", word);
    const kanaOnly = heard.filter(
      (id) => ids(`SELECT id FROM kanji WHERE entry_id = ${id}`).length === 0,
    );
    return kanaOnly.length > 0 ? kanaOnly : heard;
  };

  const [shard, shards] = arg("--shard", "0/1").split("/").map(Number);
  const picked = sample(
    readSentences(folder),
    Number(arg("--count", "2000")),
    Number(arg("--seed", "185")),
  );
  const rows: string[] = [];
  for (const { text, index } of picked.filter((_, n) => n % shards === shard)) {
    let from = 0;
    for (const piece of index.trim().split(/ +/)) {
      const [, word, reading, form = word] =
        /^([^([{~|]+)(?:\|\d+)?(?:\(([^)]*)\))?(?:\[\d+\])?(?:\{([^}]*)\})?/.exec(piece) ?? [];
      const start = form ? text.indexOf(form, from) : -1;
      if (start < 0) continue;
      from = start + form.length;
      const right = meant(word, reading);
      if (right.length === 0) continue;
      for (let at = start; at < from; at++) {
        // The end of the sentence before, so that no tap is at the start of a loaded text.
        const before = `。${text.slice(0, at)}`.slice(-BEFORE);
        const [top] = await smartLookupWithOffset(
          before + text.slice(at, at + FROM_TAP),
          before.length,
          dictDb,
          extDb,
        );
        const entry = top?.entries[0];
        const answer = entry
          ? `${top.matchedText} ${entry.kanji[0]?.text ?? ""}/${entry.kana[0]?.text} ${entry.id}`
          : "nothing";
        const verdict = entry && right.includes(entry.id) ? "right" : "wrong";
        rows.push(
          [`${text.slice(0, at)}[${text[at]}]${text.slice(at + 1)}`, piece, verdict, answer].join(
            "\t",
          ),
        );
      }
    }
  }
  writeFileSync(out, rows.map((row) => `${row}\n`).join(""));
  const agreeing = rows.filter((row) => row.split("\t")[2] === "right").length;
  console.log(`${rows.length} taps, ${agreeing} as in the index`);
}

function diff(beforePath: string, afterPath: string) {
  const [before, after] = [beforePath, afterPath].map((path) =>
    readFileSync(path, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((row) => row.split("\t")),
  );
  const taps = (rows: string[][]) => rows.map(([tap, piece]) => `${tap}\t${piece}`).join("\n");
  if (taps(before) !== taps(after)) throw new Error("The two runs are not of the same taps.");
  const right = (rows: string[][]) => rows.filter((row) => row[2] === "right").length;
  console.log(`${before.length} taps, as in the index ${right(before)} -> ${right(after)}`);
  const changes = new Map<string, { count: number; example: string }>();
  before.forEach(([tap, piece, was, answer], i) => {
    if (answer === after[i][3]) return;
    const change = `${was} -> ${after[i][2]}\t${answer} -> ${after[i][3]}`;
    const seen = changes.get(change) ?? { count: 0, example: `${piece} in ${tap}` };
    changes.set(change, { ...seen, count: seen.count + 1 });
  });
  for (const [change, { count, example }] of [...changes].sort((a, b) => b[1].count - a[1].count)) {
    console.log(`${count}\t${change}\t${example}`);
  }
}

const compared = process.argv.indexOf("--diff");
if (compared >= 0) diff(process.argv[compared + 1], process.argv[compared + 2]);
else void sweep();
