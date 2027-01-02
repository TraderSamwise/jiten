import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DICT_DB_PATH, hasDictDb } from "../../test/dictionary-db";
import { readWordList } from "./jlpt";
import { readWordCounts } from "./word-frequency";
import { orderLevel, readGrammar, readSets, setListRanks } from "./word-order";

const words = (...ranks: number[]) =>
  ranks.map((frequencyRank, i) => ({ id: i + 1, level: 5, frequencyRank }));
const nothing = { counts: new Map<number, number>(), sets: [], grammar: new Set<number>() };

describe("orderLevel", () => {
  it("mixes the ranking and the count, which weighs more", () => {
    expect(orderLevel(words(30, 10, 20), nothing)).toEqual([2, 3, 1]);
    const counts = new Map([
      [1, 50],
      [3, 5],
    ]);
    // Places in the ranking 2, 0, 1 and by count 0, 2, 1.
    expect(orderLevel(words(30, 10, 20), { ...nothing, counts })).toEqual([1, 3, 2]);
  });

  it("puts a word without a rank behind those with one", () => {
    expect(orderLevel(words(Infinity, 7, Infinity), nothing)).toEqual([2, 1, 3]);
  });

  it("keeps a set together, in its own order, where the first of its words would stand", () => {
    const sets = [{ ids: [5, 2, 4, 99], latestPlace: Infinity }];
    expect(orderLevel(words(1, 2, 3, 4, 5), { ...nothing, sets })).toEqual([1, 5, 2, 4, 3]);
  });

  it("lets a set stand no later than it says, and never in the midst of another", () => {
    const five = words(1, 2, 3, 4, 5);
    const order = (...sets: [number, number[]][]) =>
      orderLevel(five, {
        ...nothing,
        sets: sets.map(([latestPlace, ids]) => ({ ids, latestPlace })),
      });
    expect(order([2, [5, 4]])).toEqual([1, 5, 4, 2, 3]);
    expect(order([4, [2, 3]])).toEqual([1, 2, 3, 4, 5]);
    expect(order([4, [5]], [Infinity, [3, 4]], [1, [2]])).toEqual([2, 1, 5, 3, 4]);
  });

  it("ends with the words that are only grammar, unless they are of a set", () => {
    const grammar = new Set([1, 2]);
    expect(orderLevel(words(1, 2, 3), { ...nothing, grammar })).toEqual([3, 1, 2]);
    expect(
      orderLevel(words(1, 2, 3), {
        ...nothing,
        grammar,
        sets: [{ ids: [2, 3], latestPlace: Infinity }],
      }),
    ).toEqual([2, 3, 1]);
  });
});

describe("readGrammar", () => {
  it("goes by the part of speech", () => {
    const db = new Database(":memory:");
    db.exec(`CREATE TABLE entries (id INTEGER PRIMARY KEY, common INTEGER);
      CREATE TABLE kanji (entry_id INTEGER, text TEXT, common INTEGER);
      CREATE TABLE senses (id INTEGER PRIMARY KEY, entry_id INTEGER, part_of_speech TEXT, misc TEXT)`);
    const cases: [string, string[], string[][], string?][] = [
      ["は", [], [["prt"]]],
      ["よ", [], [["prt"], ["int"]]],
      ["ことがある", ["事がある"], [["exp", "v5r-i"]], "col, uk"],
      ["方がいい", ["方がいい"], [["exp", "adj-ix"]]],
      ["でも", [], [["conj"], ["prt"]]],
      ["気がつく", ["気がつく"], [["exp", "v5k"]]],
      ["すみません", ["済みません"], [["exp", "int"]], "uk"],
      ["もうすぐ", [], [["exp", "adv"]]],
      ["学校", ["学校"], [["n"]]],
    ];
    cases.forEach(([, kanji, senses, misc = null], id) => {
      db.prepare("INSERT INTO entries VALUES (?, 1)").run(id);
      for (const text of kanji) db.prepare("INSERT INTO kanji VALUES (?, ?, 1)").run(id, text);
      for (const parts of senses)
        db.prepare("INSERT INTO senses (entry_id, part_of_speech, misc) VALUES (?, ?, ?)").run(
          id,
          JSON.stringify(parts),
          misc,
        );
    });
    const grammar = [...readGrammar(db)].map((id) => cases[id][0]);
    expect(grammar.sort()).toEqual(["は", "よ", "ことがある", "方がいい"].sort());
    db.close();
  });
});

describe("the data", () => {
  const levels = new Map(readWordList().map(({ id, level }) => [id, level]));

  it("counts only words of the list", () => {
    expect([...readWordCounts().keys()].filter((id) => !levels.has(id))).toEqual([]);
  });

  it("has sets of words of one level, each word once", () => {
    const sets = readSets().map(({ ids }) => ids);
    expect(sets.map((set) => new Set(set.map((id) => levels.get(id))).size)).toEqual(
      sets.map(() => 1),
    );
    expect(new Set(sets.flat()).size).toBe(sets.flat().length);
  });
});

describe.skipIf(!hasDictDb)("setListRanks with the built dictionary", () => {
  let db: Database.Database;
  beforeEach(() => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    db = new Database(":memory:");
    db.exec(`ATTACH '${DICT_DB_PATH}' AS built;
      CREATE TABLE entries AS SELECT id, common FROM built.entries WHERE common;
      CREATE UNIQUE INDEX by_id ON entries (id);
      CREATE TABLE kanji AS SELECT entry_id, text, common FROM built.kanji;
      CREATE INDEX by_entry ON kanji (entry_id);
      CREATE TABLE senses AS SELECT id, entry_id, part_of_speech, misc FROM built.senses;
      DETACH built;`);
  });
  afterEach(() => {
    db.close();
    vi.restoreAllMocks();
  });

  it("begins N5 with the words that are said most, and ends it with particles", () => {
    setListRanks(db);
    const read = (order: string, count: number) =>
      db
        .prepare(
          `SELECT id FROM entries WHERE list_rank <= 757 ORDER BY list_rank ${order} LIMIT ${count}`,
        )
        .pluck()
        .all();
    // する 私 ある 言う なる 行く
    expect(read("ASC", 6)).toEqual([1157170, 1311110, 1296400, 1587040, 1375610, 1578850]);
    // ない, そうですね, だった
    expect(read("DESC", 3)).toEqual([2257550, 2008670, 2819970]);
    expect(
      db.prepare("SELECT count(*) - count(DISTINCT list_rank) FROM entries").pluck().get(),
    ).toBeLessThan(5);
  });
});
