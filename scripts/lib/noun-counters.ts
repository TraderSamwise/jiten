import type Database from "better-sqlite3";
import { readFileSync } from "fs";
import { resolve } from "path";
import { parseCsvLine } from "./jlpt";

const NOUN_COUNTERS_CSV = resolve(__dirname, "../../data/noun-counters.csv");

export interface NounCounter {
  entryId: number;
  noun: string;
  counterId: number;
  counter: string;
  /** From 1 on, the usual counter of the noun first. */
  place: number;
  source: string;
}

/** The rows of `data/noun-counters.csv`. */
export function readNounCounters(): NounCounter[] {
  const rows = readFileSync(NOUN_COUNTERS_CSV, "utf8").trim().split("\n").slice(1);
  return rows.map(parseCsvLine).map(([entryId, noun, counterId, counter, place, source]) => ({
    entryId: Number(entryId),
    noun,
    counterId: Number(counterId),
    counter,
    place: Number(place),
    source,
  }));
}

/** Makes the table `noun_counters` anew. The counters themselves are in the extended data. */
export function setNounCounters(db: Database.Database, pairs: readonly NounCounter[]): void {
  const hasEntry = db.prepare("SELECT 1 FROM entries WHERE id = ?");
  const missing = pairs.filter(({ entryId }) => !hasEntry.get(entryId)).map(({ noun }) => noun);
  if (missing.length > 0) throw new Error(`Not in this dictionary: ${missing.join(", ")}`);
  db.transaction(() => {
    db.exec(`
      DROP TABLE IF EXISTS noun_counters;
      CREATE TABLE noun_counters (
        entry_id INTEGER NOT NULL REFERENCES entries(id),
        counter_id INTEGER NOT NULL,
        place INTEGER NOT NULL,
        PRIMARY KEY (entry_id, counter_id)
      ) WITHOUT ROWID;
      CREATE INDEX idx_noun_counters_counter ON noun_counters(counter_id);
    `);
    const insert = db.prepare("INSERT INTO noun_counters VALUES (?, ?, ?)");
    for (const { entryId, counterId, place } of pairs) insert.run(entryId, counterId, place);
  })();
  console.log(`  ${pairs.length} pairs of a noun and a counter`);
}
