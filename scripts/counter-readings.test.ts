import Database from "better-sqlite3";
import { mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import * as path from "path";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  insertCounterReadings,
  mendDescription,
  readCounterCsv,
  readCounterMeanings,
  replaceCounterReadings,
} from "./lib/counter-readings";
import { nextExtendedVersion, setExtendedVersion } from "./lib/extended-version";

const HEADER =
  "counter_id,counter_kanji,counter_reading,counter_gloss,number,number_kanji,combined_kanji,generated_reading,jmdict_readings,source,notes,verified_reading";
let dir: string;
let db: Database.Database;
const at = (file: string) => path.join(dir, file);
const csv = (...lines: string[]) => {
  writeFileSync(at("counters.csv"), [HEADER, ...lines, ""].join("\r\n"));
  return readCounterCsv(at("counters.csv"), () => []);
};
const HON = "1,本,ほん,long; thin things;film,1,一,一本,いちほん,,generated,,いっぽん";
const YEN = "2,円,えん,yen,1,一,一円,いちえん,,generated,,いちえん";

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "counters-"));
  db = new Database(at("extended.db"));
  db.exec(`CREATE TABLE ext_meta (key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE counter_readings (counter_id INTEGER, counter_kanji TEXT, counter_reading TEXT,
      counter_gloss TEXT, number TEXT, number_kanji TEXT, combined_kanji TEXT, reading TEXT)`);
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

it("reads the verified readings, and leaves out what has none", () => {
  expect(csv(HON, "3,株,かぶ,stock,1,一,一株,いっかぶ,,generated,unsure,")).toEqual([
    [1, "本", "ほん", "long, thin things; film", "1", "一", "一本", "いっぽん"],
  ]);
  expect(() => csv()).toThrow("no readings");
  expect(() => readCounterCsv(at("none.csv"), () => [])).toThrow("jiten-data");
});

it("takes the descriptions from the dictionary, as far as the file goes", () => {
  db.exec(`CREATE TABLE senses (id INTEGER, entry_id INTEGER, part_of_speech TEXT, glosses TEXT);
    INSERT INTO senses VALUES
      (1, 1, '["n"]', '[{"lang":"eng","text":"book"}]'),
      (2, 1, '["n","ctr"]', '[{"lang":"eng","text":"long, thin things"},{"lang":"eng","text":"films, shows, etc."}]'),
      (3, 1, '["ctr"]', '[{"lang":"eng","text":"wins"}]');`);
  const meanings = readCounterMeanings(db)(1);
  expect(meanings).toEqual(["long, thin things", "films, shows, etc.", "wins"]);
  expect(mendDescription("long; thin things", meanings)).toBe("long, thin things");
  const both = "long, thin things; films, shows, etc.";
  expect(mendDescription("long; thin things;films; shows; etc.", meanings)).toBe(both);
  expect(mendDescription("long; thin things;films; sh", meanings)).toBe(both); // cut off
  expect(mendDescription("bag; sack;pouch", meanings)).toBe("bag, sack; pouch"); // by hand
});

it("puts them in the place of those that are there, in the order of the file", () => {
  insertCounterReadings(db, csv(HON));
  expect(replaceCounterReadings(db, csv(HON))).toBeNull();
  expect(replaceCounterReadings(db, csv(YEN, HON))).toEqual({ added: 1, removed: 0 });
  // Which of two readings comes first is a change as well, since that one is shown.
  expect(replaceCounterReadings(db, csv(HON, YEN))).toEqual({ added: 0, removed: 0 });
  expect(
    db.prepare("SELECT combined_kanji FROM counter_readings ORDER BY rowid").pluck().all(),
  ).toEqual(["一本", "一円"]);
});

it("numbers the next extended data above the file and the manifest", () => {
  expect(nextExtendedVersion(at("none.db"), 4)).toBe(5);
  setExtendedVersion(db, 4);
  expect(nextExtendedVersion(at("extended.db"), 4)).toBe(5);
  expect(nextExtendedVersion(at("extended.db"), 6)).toBe(7);
  setExtendedVersion(db, 9);
  expect(nextExtendedVersion(at("extended.db"))).toBe(10);
});
