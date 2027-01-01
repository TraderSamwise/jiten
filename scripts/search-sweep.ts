/**
 * What the dictionary search puts first: for the queries of test/search-queries.txt, where the
 * right words are written down, and for the first meaning of each word of N5 to N3.
 *
 *   yarn sweep:search --out before.json [--dictionary <file>] [--no-fts] [--every 10]
 *   yarn sweep:search --diff before.json after.json
 *
 * `--no-fts` is the search of the web app, which takes many times as long. Needs the built
 * dictionaries, so this is a local gate and does not run in CI. Read every line of the diff:
 * for N5 to N3 only the word itself counts as right, and often another one is as good.
 */
import Database from "better-sqlite3";
import { readFileSync, writeFileSync } from "fs";
import path from "path";
import { createServer } from "vite";

import type { DictEntry } from "../db/types";
import { DICT_DB_PATH, EXT_DB_PATH } from "../test/dictionary-db";

interface Query {
  kind: string;
  text: string;
  isRight: (entry: DictEntry) => boolean;
}

interface Answer {
  kind: string;
  query: string;
  /** Places of the first right word and of the first card that has one, from 0. */
  word: number;
  card: number;
  ms: number;
  cards: string[];
}

const ROOT = path.resolve(__dirname, "..");
/** What the dictionary screen asks for. */
const LIMIT = 50;

function arg(name: string, fallback = ""): string {
  const at = process.argv.indexOf(name);
  return at >= 0 ? process.argv[at + 1] : fallback;
}

const linesOf = (file: string) => readFileSync(path.join(ROOT, file), "utf8").trim().split("\n");

/** By its kanji; by its kana if it is written so. */
function isOneOf(words: Set<string>, { kanji, kana, senses }: DictEntry): boolean {
  if (kanji.some((k) => words.has(k.text))) return true;
  return (
    (!kanji.length || !!senses[0]?.misc?.includes("uk")) && kana.some((k) => words.has(k.text))
  );
}

function writtenQueries(): Query[] {
  let kind = "";
  return linesOf("test/search-queries.txt").flatMap((line) => {
    if (line.startsWith("# ")) kind = line.slice(2);
    const [text, right] = line.split("|");
    if (right === undefined || line.startsWith("//")) return [];
    const words = new Set(right.split(" "));
    return [{ kind, text, isRight: (entry: DictEntry) => isOneOf(words, entry) }];
  });
}

function levelQueries(dict: Database.Database): Query[] {
  const firstSense = dict.prepare("SELECT glosses FROM senses WHERE entry_id = ? ORDER BY id");
  const wordsOf = new Map<string, { level: number; ids: Set<number> }>();
  for (const line of linesOf("data/jlpt-words.csv").slice(1)) {
    const [id, , , level] = line.split(",").map(Number);
    const sense = firstSense.get(id) as { glosses: string } | undefined;
    if (level < 3 || !sense) continue;
    const glosses = JSON.parse(sense.glosses) as { lang: string; text: string }[];
    const text = (glosses.find((gloss) => gloss.lang === "eng")?.text ?? "")
      .toLowerCase()
      .replace(/ ?\([^()]*\)/g, "")
      .replace(/^to (?!be )|[.!?]+$/g, "")
      .trim();
    if (!/^[a-z'-]+( [a-z'-]+){0,2}$/.test(text)) continue;
    const words = wordsOf.get(text) ?? { level, ids: new Set() };
    wordsOf.set(text, { level: Math.max(level, words.level), ids: words.ids.add(id) });
  }
  return [...wordsOf].map(([text, { level, ids }]) => ({
    kind: `N${level}, ${text.includes(" ") ? "two or three words" : "one word"}`,
    text,
    isRight: (entry) => ids.has(entry.id),
  }));
}

const labelOf = ({ kanji, kana }: DictEntry) =>
  kanji.length ? `${kanji[0].text} (${kana[0]?.text})` : kana[0]?.text;

async function sweep(out: string) {
  // Loaded as the tests load it, with stand-ins for what only a phone has.
  const vite = await createServer({
    configFile: path.join(ROOT, "vitest.config.ts"),
    server: { middlewareMode: true, watch: null, ws: false },
    optimizeDeps: { noDiscovery: true },
    logLevel: "error",
  });
  const { searchDictionary } = (await vite.ssrLoadModule(
    "/db/search.ts",
  )) as typeof import("../db/search");
  const { groupByGloss } = (await vite.ssrLoadModule(
    "/lib/gloss-groups.ts",
  )) as typeof import("../lib/gloss-groups");

  const dict = new Database(arg("--dictionary", DICT_DB_PATH), { readonly: true });
  const extended = new Database(EXT_DB_PATH, { readonly: true });
  const withoutFts = process.argv.includes("--no-fts");
  const wrap = (db: Database.Database) =>
    ({
      getAllAsync: async (sql: string, params: unknown[] = []) => {
        if (withoutFts && sql.includes("MATCH")) throw new Error("no such module: fts5");
        return db.prepare(sql).all(...params);
      },
      getFirstAsync: async (sql: string, params: unknown[] = []) =>
        db.prepare(sql).get(...params) ?? null,
    }) as unknown as Parameters<typeof searchDictionary>[0];
  const [dictDb, extDb] = [wrap(dict), wrap(extended)];

  const every = Number(arg("--every", "1"));
  const answers: Answer[] = [];
  for (const { kind, text, isRight } of [...writtenQueries(), ...levelQueries(dict)].filter(
    (_, at) => at % every === 0,
  )) {
    const before = process.cpuUsage();
    const { englishMatches, japanese } = await searchDictionary(dictDb, text, LIMIT, extDb);
    const { user, system } = process.cpuUsage(before);
    const cards = englishMatches?.length
      ? groupByGloss(englishMatches)
      : japanese.map((entry) => ({ gloss: "", entries: [entry] }));
    answers.push({
      kind,
      query: text,
      word: cards.flatMap(({ entries }) => entries).findIndex(isRight),
      card: cards.findIndex(({ entries }) => entries.some(isRight)),
      ms: (user + system) / 1000,
      cards: cards
        .slice(0, 3)
        .map(({ gloss, entries }) => `[${gloss}] ${entries.slice(0, 4).map(labelOf).join(", ")}`),
    });
  }
  writeFileSync(out, JSON.stringify(answers));
  report(answers);
  await vite.close();
}

function report(answers: Answer[]) {
  for (const kind of new Set(answers.map((answer) => answer.kind))) {
    const of = answers.filter((answer) => answer.kind === kind);
    const share = (isIn: (answer: Answer) => boolean) =>
      `${((100 * of.filter(isIn).length) / of.length).toFixed(1)}%`;
    const ms = of.map((answer) => answer.ms).sort((a, b) => a - b);
    console.log(
      `${kind}: ${of.length}, first ${share(({ word }) => word === 0)}, ` +
        `within five ${share(({ word }) => word >= 0 && word < 5)}, ` +
        `first card ${share(({ card }) => card === 0)}, ` +
        `median ${ms[ms.length >> 1].toFixed(1)} ms, longest ${ms.at(-1)!.toFixed(0)} ms`,
    );
  }
}

function diff([before, after]: Answer[][]) {
  const old = new Map(before.map((answer) => [answer.kind + answer.query, answer]));
  const firstOf = ({ cards }: Answer) => cards[0]?.split(", ")[0];
  const place = (at: number) => (at < 0 ? "-" : at + 1);
  const changed = after.filter((answer) => {
    const was = old.get(answer.kind + answer.query);
    return was && firstOf(was) !== firstOf(answer);
  });
  for (const answer of changed) {
    const was = old.get(answer.kind + answer.query)!;
    console.log(
      `${answer.query} (${answer.kind}), right ${place(was.word)} -> ${place(answer.word)}`,
    );
    console.log(`  - ${was.cards.join(" | ")}\n  + ${answer.cards.join(" | ")}`);
  }
  console.log(`\n${changed.length} of ${after.length} have another first word\n\nBefore`);
  report(before);
  console.log("\nAfter");
  report(after);
}

const between = process.argv.indexOf("--diff");
if (between >= 0) {
  const files = process.argv.slice(between + 1, between + 3);
  diff(files.map((file) => JSON.parse(readFileSync(file, "utf8")) as Answer[]));
} else {
  const out = arg("--out");
  if (!out) throw new Error("Give --out <file> or --diff <before> <after>.");
  void sweep(out);
}
