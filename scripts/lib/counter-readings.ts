import type Database from "better-sqlite3";
import * as fs from "fs";
import * as path from "path";
import { parseCsvLine } from "./jlpt";

/** In a clone of TraderSamwise/jiten-data beside this one. */
export const COUNTER_CSV_PATH = path.resolve(__dirname, "../../../jiten-data/counter-readings.csv");
const COLUMNS =
  "counter_id, counter_kanji, counter_reading, counter_gloss, number, number_kanji, combined_kanji, reading";

type CounterRow = [number, ...string[]];

/** What an entry of the dictionary means as a counter. */
export function readCounterMeanings(dictionary: Database.Database) {
  const senses = dictionary.prepare(
    "SELECT part_of_speech, glosses FROM senses WHERE entry_id = ? ORDER BY id",
  );
  return (entryId: number): string[] =>
    (senses.all(entryId) as { part_of_speech: string; glosses: string }[])
      .filter((sense) => (JSON.parse(sense.part_of_speech) as string[]).includes("ctr"))
      .flatMap((sense) => JSON.parse(sense.glosses) as { lang: string; text: string }[])
      .filter((gloss) => gloss.lang === "eng")
      .map((gloss) => gloss.text);
}

/**
 * The file has a semicolon for each comma and for each gap between two meanings, and nothing behind
 * 80 characters. Taken from the dictionary as far as the file goes, or mended by the spaces.
 */
export function mendDescription(written: string, meanings: string[]): string {
  let upTo = 0;
  const inFile = () => meanings.slice(0, upTo).join(";").replace(/,/g, ";");
  while (upTo < meanings.length && inFile().length < written.length) upTo++;
  if (upTo > 0 && inFile().startsWith(written)) return meanings.slice(0, upTo).join("; ");
  return written.replace(/;( ?)/g, (_, space) => (space ? ", " : "; "));
}

/** The rows with a verified reading. The first of a spelling is the one that is shown. */
export function readCounterCsv(
  file: string,
  meaningsOf: (counterId: number) => string[],
): CounterRow[] {
  if (!fs.existsSync(file))
    throw new Error(`${file} not found. Clone or pull TraderSamwise/jiten-data beside jiten.`);
  const [header, ...lines] = fs
    .readFileSync(file, "utf-8")
    .replace(/\r/g, "")
    .split("\n")
    .filter((line) => line.trim())
    .map(parseCsvLine);
  const verified = header?.indexOf("verified_reading") ?? -1;
  if (verified === -1) throw new Error(`${file} has no column verified_reading.`);
  const rows = lines
    .filter((cols) => cols[verified])
    .map(([id, kanji, reading, gloss, ...cols]): CounterRow => {
      const counterId = parseInt(id, 10);
      const described = mendDescription(gloss, meaningsOf(counterId));
      return [counterId, kanji, reading, described, ...cols.slice(0, 3), cols[verified - 4]];
    });
  if (rows.length === 0) throw new Error(`${file} has no readings.`);
  return rows;
}

export function insertCounterReadings(db: Database.Database, rows: CounterRow[]): void {
  const insert = db.prepare(`INSERT INTO counter_readings (${COLUMNS}) VALUES (?,?,?,?,?,?,?,?)`);
  db.transaction(() => rows.forEach((row) => insert.run(...row)))();
}

/** Null if they are the same already, in the same order. */
export function replaceCounterReadings(
  db: Database.Database,
  rows: CounterRow[],
): { added: number; removed: number } | null {
  const before = (
    db.prepare(`SELECT ${COLUMNS} FROM counter_readings ORDER BY rowid`).raw().all() as unknown[]
  ).map((row) => JSON.stringify(row));
  const after = rows.map((row) => JSON.stringify(row));
  if (before.length === after.length && before.every((row, i) => row === after[i])) return null;
  db.transaction(() => {
    db.exec("DELETE FROM counter_readings");
    insertCounterReadings(db, rows);
  })();
  const [old, now] = [new Set(before), new Set(after)];
  return {
    added: after.filter((row) => !old.has(row)).length,
    removed: before.filter((row) => !now.has(row)).length,
  };
}
