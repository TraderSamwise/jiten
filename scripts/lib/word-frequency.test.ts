// @vitest-environment node
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readWordList, type ListedWord } from "./jlpt";
import {
  countEntries,
  isStemOf,
  mixFrequencies,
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
    CREATE TABLE kanji (id INTEGER PRIMARY KEY, entry_id INTEGER, text TEXT, common INTEGER);
    CREATE TABLE kana (id INTEGER PRIMARY KEY, entry_id INTEGER, text TEXT);
    CREATE TABLE senses (id INTEGER PRIMARY KEY, entry_id INTEGER, part_of_speech TEXT, misc TEXT);
  `);
});
afterEach(() => {
  db.close();
  vi.restoreAllMocks();
});

const [EASY, CHEAP, EAT, TEACHER, TANAKA, RED, AKA, DO, THING, HARD] = [
  1, 2, 3, 4, 5, 6, 7, 8, 9, 10,
];

/** The common spellings have a star. */
function addWord(
  id: number,
  kanji: string[],
  kana: string,
  tags: string[][],
  { common = 1, misc = null as string | null } = {},
) {
  db.prepare("INSERT INTO entries VALUES (?, ?)").run(id, common);
  for (const text of kanji)
    db.prepare("INSERT INTO kanji (entry_id, text, common) VALUES (?, ?, ?)").run(
      id,
      text.replace("*", ""),
      Number(text.endsWith("*")),
    );
  db.prepare("INSERT INTO kana (entry_id, text) VALUES (?, ?)").run(id, kana);
  for (const sense of tags)
    db.prepare("INSERT INTO senses (entry_id, part_of_speech, misc) VALUES (?, ?, ?)").run(
      id,
      JSON.stringify(sense),
      misc,
    );
}

it.each([
  ["食べ", "食べる", true],
  ["過ごし", "過ごす", true],
  ["つき", "点く", true],
  ["見", "見る", true],
  ["感じ", "感じる", true],
  ["来", "来る", true],
  ["し", "為る", true],
  ["言われ", "言う", true],
  ["食べさせ", "食べる", true],
  ["食べ", "食べ", false],
  ["しない", "為る", false],
  ["言わない", "言う", false],
  ["言いたい", "言う", false],
  ["食べて", "食べる", false],
  ["食べた", "食べる", false],
  ["食べる", "食べる", false],
  ["言います", "言う", false],
])("%s of %s is a stem: %s", (form, word, expected) => {
  expect(isStemOf(form, word)).toBe(expected);
});

describe("countEntries", () => {
  beforeEach(() => {
    addWord(EASY, ["易い*"], "やすい", [["adj-i"], ["suf", "adj-i"]]);
    addWord(CHEAP, ["安い*"], "やすい", [["adj-i"]]);
    addWord(EAT, ["食べる*"], "たべる", [["v1", "vt"]]);
    addWord(TEACHER, ["先生*"], "せんせい", [["n"], ["suf"]]);
    addWord(TANAKA, ["田中*"], "たなか", [["n"]]);
    addWord(DO, ["為る*"], "する", [["vs-i"], ["suf", "vs-i"]]);
    addWord(THING, ["事*"], "こと", [["n"], ["suf"]]);
  });
  let list: ListedWord[];
  beforeEach(() => (list = []));
  const count = (...indices: string[]) =>
    Object.fromEntries(
      countEntries(
        db,
        indices.map((index) => ({ index })),
        list,
      ),
    );

  it("leaves out やすい of 食べやすい, and counts it where it stands alone", () => {
    expect(count("食べる{食べ} 易い{やすい}", "易い", "安い{安く}")).toEqual({
      [EAT]: 1,
      [EASY]: 1,
      [CHEAP]: 1,
    });
  });

  it("counts a word that can be a suffix behind a noun and behind other forms of a verb", () => {
    expect(count("田中 先生", "食べる{食べない} 事", "食べる 事", "食べる{食べた} 事")).toEqual({
      [TANAKA]: 1,
      [TEACHER]: 1,
      [EAT]: 3,
      [THING]: 3,
    });
  });

  it("counts たい, にくい and っ放し behind a stem, as they are never anything else", () => {
    addWord(RED, [], "たい", [["aux-adj"], ["suf", "adj-i"]]);
    addWord(AKA, ["っ放し*"], "っぱなし", [["suf"], ["suf"]]);
    addWord(HARD, ["難い*"], "にくい", [["suf", "adj-i"]]);
    expect(count("食べる{食べ} たい", "食べる{食べ} っ放し", "食べる{食べ} 難い{にくい}")).toEqual({
      [EAT]: 3,
      [RED]: 1,
      [AKA]: 1,
      [HARD]: 1,
    });
  });

  it("leaves out a noun behind a stem whose every sense can be a suffix, 過ぎ", () => {
    addWord(RED, ["過ぎ*"], "すぎ", [["n", "n-suf"]]);
    expect(count("食べる{食べ} 過ぎ", "過ぎ")).toEqual({ [EAT]: 1, [RED]: 1 });
  });

  it("counts になる, one word in the index, as なる", () => {
    addWord(RED, ["成る*"], "なる", [["v5r"]], { misc: "uk" });
    addWord(AKA, [], "なる", [["suf", "adj-f"]], { common: 0 });
    expect(count("先生 になる{になりました}")).toEqual({ [TEACHER]: 1, [RED]: 1 });
  });

  it("counts a verb behind a stem although it can be a suffix", () => {
    expect(count("食べる{食べ} 為る(する){する}")).toEqual({ [EAT]: 1, [DO]: 1 });
  });

  describe("of several words with one spelling", () => {
    it("counts the only common one", () => {
      addWord(AKA, ["赤*"], "せき", [["n"]], { common: 0 });
      addWord(RED, ["赤*"], "あか", [["n"]]);
      expect(count("赤")).toEqual({ [RED]: 1 });
      // Also where the sentence has it in kana that none of them is read as.
      expect(count("赤{レッド}")).toEqual({ [RED]: 1 });
    });

    it("counts the one that is usually spelled so, 歯 and not よわい", () => {
      addWord(RED, ["齢*", "歯"], "よわい", [["n"]]);
      addWord(AKA, ["歯*"], "は", [["n"]]);
      expect(count("歯")).toEqual({ [AKA]: 1 });
    });

    it("counts in kana the one that is usually so, the particle の and not 野", () => {
      addWord(RED, ["乃"], "の", [["prt"]], { misc: "uk" });
      addWord(AKA, ["野*"], "の", [["n"]]);
      expect(count("の")).toEqual({ [RED]: 1 });
    });

    it("counts the one that the sentence has in kana, いた is いる and not おる", () => {
      addWord(RED, ["居る"], "いる", [["v1"]], { misc: "uk" });
      addWord(AKA, ["居る*"], "おる", [["v5r"]]);
      expect(count("居る{いた}", "居る{います}", "居る{おります}")).toEqual({ [RED]: 2, [AKA]: 1 });
      expect(count("居る(おる)")).toEqual({ [AKA]: 1 });
    });

    it("goes by the kana of the sentence before it asks what is common", () => {
      addWord(RED, ["居る*"], "おる", [["v5r"]]);
      addWord(AKA, ["居る*"], "いる", [["v1"]], { common: 0 });
      expect(count("居る{いた}")).toEqual({ [AKA]: 1 });
    });

    it("takes the whole reading before the beginning of one, さっき and not さき", () => {
      addWord(RED, ["先*"], "さき", [["n"]]);
      addWord(AKA, ["先*"], "さっき", [["n"]]);
      expect(count("先{さっき}", "先{サッキ}", "先{さき}")).toEqual({ [AKA]: 2, [RED]: 1 });
    });

    it("counts the easiest where nothing else tells, then the more frequent", () => {
      addWord(RED, ["博士*"], "はくし", [["n"]]);
      addWord(AKA, ["博士*"], "はかせ", [["n"]]);
      list = [
        { id: RED, level: 1, frequencyRank: 10 },
        { id: AKA, level: 3, frequencyRank: 20 },
      ];
      expect(count("博士")).toEqual({ [AKA]: 1 });
      list = [
        { id: RED, level: 3, frequencyRank: 30 },
        { id: AKA, level: 3, frequencyRank: 20 },
      ];
      expect(count("博士")).toEqual({ [AKA]: 1 });
    });
  });
});

describe("mixFrequencies", () => {
  const word = (level: number, rank: number | null) => ({
    level,
    frequencyRank: rank ?? Infinity,
  });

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
  const words = new Map(readWordList().map((word) => [word.id, word]));

  it("is the mix of its counts with data/jlpt-words.csv: run yarn build:word-freq", () => {
    expect(readWordFrequencies()).toEqual(mixFrequencies(words, readWordCounts()));
  });

  it("has as many words above the middle of two levels as the easier levels have", () => {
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
