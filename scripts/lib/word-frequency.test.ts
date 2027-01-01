// @vitest-environment node
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  countEntries,
  mixFrequencies,
  readLeveledWords,
  readWordCounts,
  readWordFrequencies,
  setWordFrequencies,
} from "./word-frequency";

let db: Database.Database;
beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  db = new Database(":memory:");
  db.exec(`
    CREATE TABLE entries (id INTEGER PRIMARY KEY, common INTEGER);
    CREATE TABLE kanji (id INTEGER PRIMARY KEY, entry_id INTEGER, text TEXT);
    CREATE TABLE kana (id INTEGER PRIMARY KEY, entry_id INTEGER, text TEXT);
    CREATE TABLE senses (id INTEGER PRIMARY KEY, entry_id INTEGER, part_of_speech TEXT);
  `);
});
afterEach(() => {
  db.close();
  vi.restoreAllMocks();
});

const [EASY, CHEAP, EAT, TEACHER, TANAKA, RED, AKA, DO, STUDY] = [1, 2, 3, 4, 5, 6, 7, 8, 9];

function addWord(id: number, kanji: string, kana: string, tags: string[][], common = 1) {
  db.prepare("INSERT INTO entries VALUES (?, ?)").run(id, common);
  db.prepare("INSERT INTO kanji (entry_id, text) VALUES (?, ?)").run(id, kanji);
  db.prepare("INSERT INTO kana (entry_id, text) VALUES (?, ?)").run(id, kana);
  for (const sense of tags)
    db.prepare("INSERT INTO senses (entry_id, part_of_speech) VALUES (?, ?)").run(
      id,
      JSON.stringify(sense),
    );
}

describe("countEntries", () => {
  beforeEach(() => {
    addWord(EASY, "易い", "やすい", [["adj-i"], ["suf", "adj-i"]]);
    addWord(CHEAP, "安い", "やすい", [["adj-i"]]);
    addWord(EAT, "食べる", "たべる", [["v1", "vt"]]);
    addWord(TEACHER, "先生", "せんせい", [["n"], ["suf"]]);
    addWord(TANAKA, "田中", "たなか", [["n"]]);
    addWord(DO, "為る", "する", [["vs-i"], ["suf", "vs-i"]]);
    addWord(STUDY, "勉強", "べんきょう", [["n", "vs"]]);
  });
  const count = (...indices: string[]) =>
    Object.fromEntries(
      countEntries(
        db,
        indices.map((index) => ({ index })),
      ),
    );

  it("leaves out やすい of 食べやすい, and counts it where it stands alone", () => {
    expect(count("食べる{食べ} 易い{やすい}", "易い", "安い{安く}")).toEqual({
      [EAT]: 1,
      [EASY]: 1,
      [CHEAP]: 1,
    });
    expect(count("食べる 易い{やすい}")).toEqual({ [EAT]: 1, [EASY]: 1 });
  });

  it("counts a word behind a noun although it can be a suffix", () => {
    expect(count("田中 先生", "勉強 為る(する){した}")).toEqual({
      [TANAKA]: 1,
      [TEACHER]: 1,
      [STUDY]: 1,
      [DO]: 1,
    });
  });

  it("counts a spelling of several words for the only common one, or for none", () => {
    addWord(RED, "赤", "あか", [["n"]]);
    addWord(AKA, "赤", "せき", [["n"]], 0);
    expect(count("赤")).toEqual({ [RED]: 1 });
    db.exec(`UPDATE entries SET common = 1 WHERE id = ${AKA}`);
    expect(count("赤")).toEqual({});
  });
});

describe("mixFrequencies", () => {
  const word = (level: number, rank: number | null) => ({ level, rank });

  it("puts a word that both sources have often before an easier one", () => {
    const words = new Map([
      [1, word(5, 300)],
      [2, word(3, 2)],
      [3, word(1, 400)],
    ]);
    const frequencies = mixFrequencies(
      words,
      new Map([
        [1, 5],
        [2, 90],
      ]),
    );
    expect(frequencies.get(2)).toBeGreaterThan(frequencies.get(1)!);
    expect(frequencies.get(1)).toBeGreaterThan(frequencies.get(3)!);
  });

  it("gives equal words the same, also those that neither source has", () => {
    const frequencies = mixFrequencies(
      new Map([1, 2, 3].map((id) => [id, word(2, null)])),
      new Map(),
    );
    expect(new Set(frequencies.values()).size).toBe(1);
  });
});

describe("data/word-frequency.csv", () => {
  it("is the mix of its counts with data/jlpt-words.csv: run yarn build:word-freq", () => {
    expect(readWordFrequencies()).toEqual(mixFrequencies(readLeveledWords(), readWordCounts()));
  });

  it("has as many words above the middle of two levels as the easier levels have", () => {
    const words = readLeveledWords();
    const frequencies = [...readWordFrequencies().values()];
    for (const level of [5, 4, 3, 2]) {
      const easier = [...words.values()].filter((each) => each.level >= level).length;
      const above = frequencies.filter((frequency) => frequency >= (level - 0.5) * 100).length;
      expect(Math.abs(above / easier - 1)).toBeLessThan(0.02);
    }
  });

  it.each([
    ["感じ", 1212250, "漢字", 1213170],
    ["安い", 1153670, "易い", 1156990],
    ["以外", 1155090, "意外", 1156410],
  ])("has %s before %s", (_, often, __, rarer) => {
    const frequencies = readWordFrequencies();
    expect(frequencies.get(often)).toBeGreaterThan(frequencies.get(rarer)!);
  });
});

describe("setWordFrequencies", () => {
  beforeEach(() => db.exec("INSERT INTO entries VALUES (1, 1), (2, 1), (3, 0)"));
  const all = () => db.prepare("SELECT id, frequency FROM entries").raw().all();

  it("adds the column, and can run again with other values", () => {
    const first = new Map([1, 2].map((id) => [id, 400]));
    setWordFrequencies(db, first);
    setWordFrequencies(db, new Map([[1, 500]]));
    expect(all()).toEqual([
      [1, 500],
      [2, null],
      [3, null],
    ]);
  });

  it("refuses a dictionary that lacks the words", () => {
    expect(() =>
      setWordFrequencies(
        db,
        new Map([
          [1, 500],
          [77, 400],
        ]),
      ),
    ).toThrow("Too many words");
  });
});
