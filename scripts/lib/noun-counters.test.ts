import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DICT_DB_PATH, hasDictDb } from "../../test/dictionary-db";
import { readNounCounters, setNounCounters } from "./noun-counters";

const pairs = readNounCounters();
const countersOf = (noun: string) =>
  pairs.filter((pair) => pair.noun === noun).map(({ counter }) => counter);

describe("data/noun-counters.csv", () => {
  it("has the usual counter of a noun first", () => {
    expect(countersOf("犬")).toEqual(["匹"]);
    expect(countersOf("ビール")).toEqual(["杯", "本"]);
    expect(countersOf("兎")).toEqual(["匹", "羽"]);
  });

  it("has one to three counters for a noun, each once and with its place", () => {
    const byEntry = new Map<number, typeof pairs>();
    for (const pair of pairs)
      byEntry.set(pair.entryId, [...(byEntry.get(pair.entryId) ?? []), pair]);
    for (const [, own] of byEntry) {
      expect(own.length, own[0].noun).toBeLessThanOrEqual(3);
      expect(own.map(({ place }) => place)).toEqual(own.map((_, i) => i + 1));
      expect(new Set(own.map(({ counterId }) => counterId)).size).toBe(own.length);
      expect(new Set(own.map(({ noun }) => noun)).size).toBe(1);
    }
  });

  it("names a counter by one id, and a source for each pair", () => {
    const ids = new Map<string, number>();
    for (const { noun, counter, counterId, source } of pairs) {
      expect(ids.get(counter) ?? counterId, counter).toBe(counterId);
      ids.set(counter, counterId);
      expect(source, noun).toMatch(
        /^(by hand|(wikipedia|wiktionary|tatoeba|aozora)(\+(wiktionary|tatoeba|aozora))*)$/,
      );
    }
  });

  it.skipIf(!hasDictDb)("has the nouns under the ids of the dictionary", () => {
    const dict = new Database(DICT_DB_PATH, { readonly: true });
    const isSpelling = dict.prepare(
      `SELECT 1 FROM kanji WHERE entry_id = @id AND text = @noun
       UNION SELECT 1 FROM kana WHERE entry_id = @id AND text = @noun`,
    );
    const wrong = pairs.filter(({ entryId, noun }) => !isSpelling.get({ id: entryId, noun }));
    dict.close();
    expect(wrong).toEqual([]);
  });
});

describe("the table of the dictionary", () => {
  let db: Database.Database;
  beforeEach(() => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    db = new Database(":memory:");
    db.exec("CREATE TABLE entries (id INTEGER PRIMARY KEY); INSERT INTO entries VALUES (1), (2)");
  });
  afterEach(() => {
    db.close();
    vi.restoreAllMocks();
  });
  const pair = (entryId: number, counterId: number, place: number) => ({
    ...{ entryId, counterId, place },
    ...{ noun: `noun ${entryId}`, counter: "本", source: "by hand" },
  });
  const rows = () => db.prepare("SELECT * FROM noun_counters").raw().all();

  it("holds the pairs, and only those of the last time", () => {
    setNounCounters(db, [pair(1, 10, 1), pair(1, 11, 2)]);
    setNounCounters(db, [pair(1, 11, 1), pair(2, 10, 1)]);
    expect(rows()).toEqual([
      [1, 11, 1],
      [2, 10, 1],
    ]);
  });

  it("names a noun that the dictionary does not have, and changes nothing", () => {
    setNounCounters(db, [pair(1, 10, 1)]);
    expect(() => setNounCounters(db, [pair(2, 10, 1), pair(3, 10, 1)])).toThrow("noun 3");
    expect(rows()).toEqual([[1, 10, 1]]);
  });
});
