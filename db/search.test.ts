import Database from "better-sqlite3";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import type { SQLiteDatabase } from "expo-sqlite";
import { toRomaji } from "wanakana";

import { getEntries, getEntry, searchDictionary, searchListEntries } from "./search";
import type { DictEntry } from "@/db/types";
import { DICT_DB_PATH, EXT_DB_PATH, hasBothDbs } from "../test/dictionary-db";
import { normalizeAsOnIPhone } from "../test/normalize-on-iphone";

/** Which entry it is, by its own first spelling: a card has その for 其の, the search has found 其の. */
const headword = ({ kanji, kana }: DictEntry) => kanji[0]?.text ?? reading({ kana });
const reading = ({ kana }: Pick<DictEntry, "kana">) => kana[0]?.text ?? "";

/** Minimal dictionary schema — the tables getEntries and searchDictionary read. */
function createDictDb(): Database.Database {
  const d = new Database(":memory:");
  d.exec(`
    CREATE TABLE entries (
      id INTEGER PRIMARY KEY,
      common INTEGER NOT NULL DEFAULT 0,
      priority INTEGER NOT NULL DEFAULT 0,
      jlpt_level INTEGER
    );
    CREATE TABLE kanji (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      entry_id INTEGER NOT NULL,
      text TEXT NOT NULL,
      common INTEGER NOT NULL DEFAULT 0,
      tags TEXT
    );
    CREATE TABLE kana (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      entry_id INTEGER NOT NULL,
      text TEXT NOT NULL,
      romaji TEXT,
      common INTEGER NOT NULL DEFAULT 0,
      tags TEXT
    );
    CREATE TABLE senses (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      entry_id INTEGER NOT NULL,
      part_of_speech TEXT,
      glosses TEXT NOT NULL,
      field TEXT,
      misc TEXT,
      info TEXT
    );
    CREATE TABLE pitch_accents (
      entry_id INTEGER NOT NULL,
      reading TEXT NOT NULL,
      pitch_number INTEGER NOT NULL
    );
    CREATE TABLE kanji_characters (
      literal TEXT PRIMARY KEY, readings_on TEXT, readings_kun TEXT, nanori TEXT
    );
    CREATE VIRTUAL TABLE glosses_fts USING fts5(
      glosses, entry_id UNINDEXED, tokenize='porter unicode61'
    );
  `);

  const addEntry = (id: number, kanjiText: string, kanaText: string, gloss: string) => {
    d.prepare("INSERT INTO entries (id, common, priority) VALUES (?, 1, 0)").run(id);
    d.prepare("INSERT INTO kanji (entry_id, text, common) VALUES (?, ?, 1)").run(id, kanjiText);
    d.prepare("INSERT INTO kana (entry_id, text, romaji, common) VALUES (?, ?, ?, 1)").run(
      id,
      kanaText,
      null,
    );
    d.prepare("INSERT INTO senses (entry_id, part_of_speech, glosses) VALUES (?, ?, ?)").run(
      id,
      '["n"]',
      JSON.stringify([{ lang: "eng", text: gloss }]),
    );
  };

  addEntry(1000001, "政権", "せいけん", "political power");
  addEntry(1000002, "半端", "はんぱ", "incomplete");
  addEntry(1000003, "電球", "でんきゅう", "light bulb");
  return d;
}

function wrap(db: Database.Database): SQLiteDatabase {
  return {
    getAllAsync: async <T>(sql: string, params?: unknown[]) => {
      const stmt = db.prepare(sql);
      return (params ? stmt.all(...params) : stmt.all()) as T[];
    },
    getFirstAsync: async <T>(sql: string, params?: unknown[]) => {
      const stmt = db.prepare(sql);
      return (params ? stmt.get(...params) : stmt.get()) as T | null;
    },
  } as unknown as SQLiteDatabase;
}

let raw: Database.Database;
let db: SQLiteDatabase;
let warn: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  raw = createDictDb();
  db = wrap(raw);
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  warn.mockRestore();
  raw.close();
});

describe("getEntries", () => {
  test("returns the requested entries in order", async () => {
    const entries = await getEntries(db, [1000003, 1000001]);
    expect(entries.map((e) => e.id)).toEqual([1000003, 1000001]);
    expect(headword(entries[0])).toBe("電球");
    expect(reading(entries[0])).toBe("でんきゅう");
  });

  /**
   * The kanji sentinel: list_entries and srs_cards store kanji rows with
   * entry_id = 0 and the character in kanji_literal. Feeding one to a word
   * lookup used to assemble an entry with no kanji, kana or senses — a blank
   * word block in the games, a blank flashcard, and in the typing game a word
   * with no reading to type and so no way to advance.
   */
  test("skips the entry_id = 0 kanji sentinel instead of inventing a blank entry", async () => {
    const entries = await getEntries(db, [1000001, 0, 1000002]);
    expect(entries.map((e) => e.id)).toEqual([1000001, 1000002]);
  });

  test("skips ids the dictionary does not have", async () => {
    const entries = await getEntries(db, [1000001, 1234567]);
    expect(entries.map((e) => e.id)).toEqual([1000001]);
  });

  test("names the missing ids rather than failing silently", async () => {
    await getEntries(db, [1000001, 0, 1234567, 1234567]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain("0, 1234567");
  });

  test("never returns an entry without a display form or a reading", async () => {
    const entries = await getEntries(db, [0, 1000001, 1234567, 1000002]);
    expect(entries).toHaveLength(2);
    for (const entry of entries) {
      expect(headword(entry)).not.toBe("");
      expect(reading(entry)).not.toBe("");
    }
  });

  test("returns nothing when no id exists", async () => {
    expect(await getEntries(db, [0, 0, 999])).toEqual([]);
  });

  test("does not warn when every id resolves", async () => {
    await getEntries(db, [1000001, 1000002]);
    expect(warn).not.toHaveBeenCalled();
  });
});

describe("getEntry", () => {
  test("returns null for an id the dictionary does not have", async () => {
    expect(await getEntry(db, 0)).toBeNull();
    expect(await getEntry(db, 1234567)).toBeNull();
  });

  test("returns the entry for an id it has", async () => {
    const entry = await getEntry(db, 1000002);
    expect(entry?.id).toBe(1000002);
    expect(headword(entry!)).toBe("半端");
  });
});

interface Word {
  kanji?: string;
  /** A second spelling, listed after the headword. */
  altKanji?: string;
  kana: string;
  romaji: string;
  pos: string[];
  /** One sense each; the number of senses is part of the ranking. */
  glosses: string[];
  /** 5 the most common. Without one the word is as common as any other here. */
  level?: number;
  misc?: string;
}

function addWord(d: Database.Database, id: number, word: Word) {
  const level = word.level ?? null;
  d.prepare("INSERT INTO entries (id, common, priority, jlpt_level) VALUES (?, 1, 65, ?)").run(
    id,
    level,
  );
  for (const text of [word.kanji, word.altKanji]) {
    if (!text) continue;
    d.prepare("INSERT INTO kanji (entry_id, text, common) VALUES (?, ?, 1)").run(id, text);
  }
  d.prepare("INSERT INTO kana (entry_id, text, romaji, common) VALUES (?, ?, ?, 1)").run(
    id,
    word.kana,
    word.romaji,
  );
  for (const text of word.glosses) {
    d.prepare(
      "INSERT INTO senses (entry_id, part_of_speech, glosses, misc) VALUES (?, ?, ?, ?)",
    ).run(id, JSON.stringify(word.pos), JSON.stringify([{ lang: "eng", text }]), word.misc ?? null);
  }
  d.prepare("INSERT INTO glosses_fts (glosses, entry_id) VALUES (?, ?)").run(
    word.glosses.join(" "),
    id,
  );
}

describe("searchDictionary on conjugated words", () => {
  beforeEach(() => {
    const words: Word[] = [
      { kanji: "食べる", kana: "たべる", romaji: "taberu", pos: ["v1", "vt"], glosses: ["to eat"] },
      { kanji: "飲む", kana: "のむ", romaji: "nomu", pos: ["v5m", "vt"], glosses: ["to drink"] },
      {
        kanji: "飲んだくれ",
        kana: "のんだくれ",
        romaji: "nondakure",
        pos: ["n"],
        glosses: ["drunkard"],
      },
      { kanji: "飲める", kana: "のめる", romaji: "nomeru", pos: ["v1"], glosses: ["drinkable"] },
      { kanji: "行う", kana: "おこなう", romaji: "okonau", pos: ["v5u"], glosses: ["to perform"] },
      {
        kanji: "行く",
        kana: "いく",
        romaji: "iku",
        pos: ["v5k-s"],
        glosses: ["to go", "to proceed"],
      },
      { kanji: "来る", kana: "くる", romaji: "kuru", pos: ["vk"], glosses: ["to come"] },
      {
        kanji: "勉強",
        kana: "べんきょう",
        romaji: "benkyou",
        pos: ["n", "vs"],
        glosses: ["study"],
      },
      { kanji: "高い", kana: "たかい", romaji: "takai", pos: ["adj-i"], glosses: ["high"] },
      { kanji: "他界", kana: "たかい", romaji: "takai", pos: ["n"], glosses: ["the next world"] },
      {
        kanji: "遣る",
        altKanji: "行る",
        kana: "やる",
        romaji: "yaru",
        pos: ["v5r"],
        glosses: ["to do", "to undertake", "to play", "to study"],
      },
      { kanji: "帰る", kana: "かえる", romaji: "kaeru", pos: ["v5r"], glosses: ["to return"] },
      {
        kanji: "買う",
        kana: "かう",
        romaji: "kau",
        pos: ["v5u"],
        glosses: ["to buy", "to value"],
      },
      { kanji: "蛾", kana: "が", romaji: "ga", pos: ["n"], glosses: ["tabeta"] },
    ];
    words.forEach((word, i) => addWord(raw, 2000001 + i, { level: 5, ...word }));
  });

  const japanese = async (query: string, limit?: number) =>
    (await searchDictionary(db, query, limit)).japanese.map(headword);

  test.each([
    ["食べた", ["食べる"]],
    ["食べました", ["食べる"]],
    ["食べさせられた", ["食べる"]],
    ["たべました", ["食べる"]],
    ["飲まない", ["飲む"]],
    ["来ました", ["来る"]],
    ["勉強しました", ["勉強"]],
    ["高くない", ["高い"]],
  ])("%s finds its dictionary form", async (query, expected) => {
    expect(await japanese(query)).toEqual(expected);
  });

  // 行く has more senses than 行う, and 遣る is only rarely spelled 行る.
  test("lists every word the form could be, the likeliest first", async () => {
    expect(await japanese("行った")).toEqual(["行く", "行う", "遣る"]);
  });

  test("prefers the word that took fewer steps to reach", async () => {
    expect(await japanese("かえった")).toEqual(["帰る", "買う"]);
  });

  test("does not stall on a long paste of repeated endings", async () => {
    expect(await japanese("させられ".repeat(400) + "た")).toEqual([]);
  });

  test("leaves out a noun that only shares the kana", async () => {
    expect(await japanese("たかかった")).toEqual(["高い"]);
  });

  test("puts the dictionary form below whole matches and above beginnings", async () => {
    for (const query of ["飲んだ", "のんだ", "nonda"]) {
      expect(await japanese(query)).toEqual(["飲む", "飲んだくれ"]);
      expect(await japanese(query, 1)).toEqual(["飲む"]);
    }
    expect(await japanese("飲める")).toEqual(["飲める", "飲む"]);
    expect(await japanese("飲める", 1)).toEqual(["飲める"]);
  });

  describe("a text with no entry of its own", () => {
    const shown = async (query: string, limit?: number) => {
      const { japanese: entries, firstWord } = await searchDictionary(db, query, limit);
      return { firstWord, words: entries.map(headword) };
    };

    test.each([
      ["食べるのが好き", "食べる", "食べる"],
      ["食べたから帰った", "食べた", "食べる"],
      ["「高い。」と", "高い", "高い"],
      ["のんだから", "のんだ", "飲む"],
    ])("%s finds the word it begins with", async (query, firstWord, word) => {
      const result = await shown(query);
      expect(result.firstWord).toBe(firstWord);
      expect(result.words[0]).toBe(word);
    });

    test("shows the word before longer entries if only a particle is left", async () => {
      addWord(raw, 2200001, {
        kanji: "猫",
        kana: "ねこ",
        romaji: "neko",
        pos: ["n"],
        glosses: ["cat"],
      });
      addWord(raw, 2200002, {
        ...{ kanji: "猫が顔を洗う", kana: "ねこがかおをあらう", romaji: "nekogakaowoarau" },
        ...{ pos: ["exp"], glosses: ["rain is coming"] },
      });
      const both = ["猫", "猫が顔を洗う"];
      expect(await shown("猫が")).toEqual({ firstWord: "猫", words: both });
      expect(await shown("猫が", 1)).toEqual({ firstWord: "猫", words: ["猫"] });
      // Still being typed.
      expect(await shown("猫が顔")).toEqual({ firstWord: undefined, words: ["猫が顔を洗う"] });
      expect((await shown("猫")).firstWord).toBeUndefined();
    });

    const add = (id: number, kanji: string, kana: string, pos: string[]) =>
      addWord(raw, id, { kanji, kana, romaji: toRomaji(kana), pos, glosses: [`sense ${id}`] });

    test("leaves a verb or adjective that is still being typed alone", async () => {
      add(2200001, "動", "どう", ["n"]);
      add(2200002, "動かす", "うごかす", ["v5s"]);
      expect(await shown("動か")).toEqual({ firstWord: undefined, words: ["動かす"] });
      add(2200003, "背", "せ", ["n"]);
      add(2200004, "背がたかい", "せがたかい", ["exp", "adj-i"]);
      add(2200005, "背が伸びる", "せがのびる", ["v1"]);
      expect(await shown("背が")).toMatchObject({ firstWord: "背" });
    });

    test("gives no first word if that is all of the text", async () => {
      add(2200001, "行き始める", "いきはじめる", ["v1"]);
      raw.exec(`INSERT INTO kanji_characters (literal, readings_kun) VALUES ('行', '["い.く"]')`);
      expect(await shown("行きはじめる")).toEqual({ firstWord: undefined, words: ["行き始める"] });
    });

    test("leaves the longer entries of a text in kana alone", async () => {
      add(2200001, "猫", "ねこ", ["n"]);
      add(2200002, "猫が鳴く", "ねこがなく", ["exp"]);
      expect(await shown("ねこが")).toEqual({ firstWord: undefined, words: ["猫が鳴く"] });
    });

    test("leaves an entry that has the text itself alone", async () => {
      add(2200001, "本", "ほん", ["n"]);
      add(2200002, "本の", "ほんの", ["adj-pn"]);
      add(2200003, "本の虫", "ほんのむし", ["exp", "n"]);
      const { firstWord, words } = await shown("本の");
      expect([firstWord, words[0]]).toEqual([undefined, "本の"]);
    });

    test.each(["たかいえ", "がこう", "xyz"])("%s is no word with something after it", async (q) => {
      expect(await shown(q)).toEqual({ firstWord: undefined, words: [] });
    });
  });

  const verb = (kanji: string, kana: string, level: number, pos: string, meanings = 1): Word => ({
    ...{ kanji, kana, level, romaji: toRomaji(kana) },
    ...{ pos: [pos], glosses: Array.from({ length: meanings }, (_, i) => `sense ${i}`) },
  });
  const add = (...words: Word[]) => words.forEach((word, i) => addWord(raw, 2100000 + i, word));

  test("leaves a rare dictionary form among the beginnings", async () => {
    add(
      verb("嗄れる", "かれる", 5, "v1"),
      verb("枯れる", "かれる", 3, "v1"),
      verb("彼等", "かれら", 4, "pn"),
    );
    raw.exec("UPDATE entries SET common = 0, priority = 0, jlpt_level = NULL WHERE id = 2100000");
    for (const query of ["かれ", "kare"]) {
      expect(await japanese(query)).toEqual(["枯れる", "彼等", "嗄れる"]);
    }
  });

  // 312 / 100 * 10 and back again is a little less than it was.
  test.each([312, 417, 457, 462])(
    "a common word in a side spelling stays above the beginnings, with a frequency of %i",
    async (frequency) => {
      const draw = { ...verb("描く", "えがく", 3, "v5k"), altKanji: "画く", misc: "uk" };
      // Forms are only weighed against each other.
      const other = { ...verb("劃する", "かくする", 1, "v5k"), altKanji: "画く" };
      add(draw, verb("画いた物", "かいたもの", 1, "n"), other);
      raw.exec("ALTER TABLE entries ADD COLUMN frequency INTEGER");
      raw.exec("UPDATE entries SET frequency = 650 WHERE id = 2100001");
      raw.exec("UPDATE entries SET frequency = 50 WHERE id = 2100002");
      raw.exec(`UPDATE entries SET frequency = ${frequency} WHERE id = 2100000`);
      expect((await japanese("画いた")).at(-1)).toBe("画いた物");
    },
  );

  test("so does a rare one that is mostly in kana, in its own kanji", async () => {
    const draw = { ...verb("描く", "えがく", 1, "v5k"), misc: "uk" };
    const other = { ...verb("劃する", "かくする", 1, "v5k"), altKanji: "描く" };
    add(draw, verb("描いた物", "かいたもの", 1, "n"), other);
    raw.exec("ALTER TABLE entries ADD COLUMN frequency INTEGER");
    raw.exec("UPDATE entries SET frequency = 60 WHERE id >= 2100000");
    expect((await japanese("描いた")).at(-1)).toBe("描いた物");
  });

  test("one rule less counts for more than any level", async () => {
    add(verb("続く", "つづく", 5, "v5k", 9), verb("続ける", "つづける", 1, "v1"));
    expect(await japanese("続けた")).toEqual(["続ける", "続く"]);
  });

  test("a word that several chains lead to counts by the shortest", async () => {
    const two = { ...verb("継ける", "つぐ", 5, "v1"), altKanji: "継く", pos: ["v1", "v5k"] };
    add(verb("継ける", "つける", 1, "v1"), two);
    const { japanese: found } = await searchDictionary(db, "継けた");
    expect(found.map((entry) => entry.kana[0].text)).toEqual(["つぐ", "つける"]);
  });

  test("a verb usually written in kana gains less than one with many more meanings", async () => {
    const need = { ...verb("要る", "いる", 5, "v5r"), misc: "uk" };
    add(need, verb("行く", "いく", 5, "v5k-s", 9), verb("入る", "いる", 5, "v5r", 5));
    raw.exec("DELETE FROM kana WHERE entry_id = 2000006");
    expect((await japanese("いった")).slice(0, 3)).toEqual(["行く", "要る", "入る"]);
  });

  test("the て inside ～ている does not count as a rule", async () => {
    add(verb("貸す", "かす", 5, "v5s"), verb("科する", "かする", 3, "vs-s"));
    expect(await japanese("かしている")).toEqual(["貸す", "科する"]);
    raw.exec("UPDATE entries SET jlpt_level = 5 WHERE id = 2100001");
    expect(await japanese("かしている")).toEqual(["科する", "貸す"]);
  });

  test("between equals in kanji the verb with more meanings comes first", async () => {
    add(verb("入る", "いる", 5, "v5r"), verb("入る", "はいる", 5, "v5r", 3));
    for (const query of ["入った", "入る"]) {
      const { japanese: found } = await searchDictionary(db, query);
      expect(found.map((entry) => entry.kana[0].text)).toEqual(["はいる", "いる"]);
    }
  });

  test("a noun that する follows is no verb", async () => {
    const abuse = { ...verb("悪口", "わるぐち", 3, "n"), pos: ["n", "vs", "vt"] };
    add(abuse, { ...abuse, kana: "あっこう", glosses: ["abuse", "slander"] });
    const { japanese: found } = await searchDictionary(db, "悪口");
    expect(found.map((entry) => entry.kana[0].text)).toEqual(["わるぐち", "あっこう"]);
  });

  test("reads romaji the same way, with a gloss to show", async () => {
    const results = await searchDictionary(db, "Tabemashita");
    expect(results.japanese.map(headword)).toEqual(["食べる"]);
    expect(results.englishMatches?.map((m) => m.matchedGloss)).toEqual(["to eat"]);
  });

  describe("romaji as learners write it", () => {
    const word = (kanji: string, kana: string, gloss: string, pos = "n"): Word => ({
      ...{ kanji, kana, romaji: toRomaji(kana), pos: [pos], glosses: [gloss], level: 4 },
    });
    const add = (...words: Word[]) => words.forEach((w, i) => addWord(raw, 2000201 + i, w));
    const rare = (kanji: string) =>
      raw
        .prepare(
          `UPDATE entries SET common = 0, priority = 0, jlpt_level = NULL
           WHERE id IN (SELECT entry_id FROM kanji WHERE text = ?)`,
        )
        .run(kanji);
    const first = async (query: string) => {
      const { japanese, englishMatches } = await searchDictionary(db, query);
      const entry = englishMatches?.length ? englishMatches[0].entry : japanese[0];
      return entry && headword(entry);
    };

    test.each([
      ["okii", "大きい", "おおきい"],
      ["gakko", "学校", "がっこう"],
      ["toko", "投稿", "とうこう"],
      ["okasan", "お母さん", "おかあさん"],
      ["onesan", "お姉さん", "おねえさん"],
      ["kuki", "空気", "くうき"],
      ["shimbun", "新聞", "しんぶん"],
      ["honya", "本屋", "ほんや"],
      ["renai", "恋愛", "れんあい"],
      ["nihonichi", "日本一", "にほんいち"],
      ["zeninicchi", "全員一致", "ぜんいんいっち"],
      ["byoin", "病院", "びょういん"],
      ["tuzuki", "続き", "つづき"],
      ["onna no ko", "女の子", "おんなのこ"],
      ["Mo ichido", "もう一度", "もういちど"],
      ["konnichi wa", "今日は", "こんにちは"],
      ["ki o tsukete", "気を付けて", "きをつけて"],
      ["ki wo tsukete", "気を付けて", "きをつけて"],
    ])("%s is %s", async (query, kanji, kana) => {
      add(word(kanji, kana, "x"));
      expect(await first(query)).toBe(kanji);
    });

    test.each([
      ["nonde", "飲む"],
      ["ikimasho", "行く"],
      ["benkyou suru", "勉強"],
    ])("%s is a form of %s, before meanings that contain it", async (query, kanji) => {
      add(word("例", "れい", `an example with ${query}`));
      expect(await first(query)).toBe(kanji);
    });

    test("a common word with just that reading is not read in another way", async () => {
      add(word("此処", "ここ", "here"), word("高校", "こうこう", "high school"));
      expect((await searchDictionary(db, "koko")).japanese.map(headword)).toEqual(["此処"]);
    });

    test("a rare word with just that reading comes after the common one", async () => {
      add(word("今日", "きょう", "today"), word("距", "きょ", "nectary"));
      rare("距");
      expect(await first("kyo")).toBe("今日");
    });

    test("a rare word is not found by another spelling", async () => {
      add(word("校旗", "こうき", "school flag"));
      rare("校旗");
      expect(await first("koki")).toBeUndefined();
    });

    test("a rare phrase is found, though one of its words is in a meaning", async () => {
      add(word("気を付けて", "きをつけて", "take care"), word("気", "き", "ki or vital energy"));
      rare("気を付けて");
      expect(await first("ki o tsukete")).toBe("気を付けて");
    });

    test("a rare word is not what two English words are together", async () => {
      add(word("袴", "はかま", "worn over a kimono"), word("秋物", "あきもの", "autumn clothing"));
      rare("秋物");
      expect(await first("a kimono")).toBe("袴");
    });

    test.each([
      ["a bite", "盗み食い", "浴びる", "あびる", "v1"],
      ["lai", "虐殺", "愛", "あい", "n"],
      ["canto", "詩編", "関東", "かんとう", "n"],
    ])("%s is no romaji", async (query, kanji, other, kana, pos) => {
      add(word(kanji, "x", `some ${query}`), word(other, kana, "x", pos));
      expect(await first(query)).toBe(kanji);
    });

    test("several words that a meaning begins with, though of a rare word, are no romaji", async () => {
      add(
        word("お元気ですか", "おげんきですか", "how are you doing?"),
        word("呆れる", "ほわれる", "x", "v1"),
      );
      rare("お元気ですか");
      const { englishMatches } = await searchDictionary(db, "how are you");
      expect(englishMatches?.map((m) => headword(m.entry))).toEqual(["お元気ですか"]);
    });

    test("a loanword does not come before a rare word with just that reading", async () => {
      add(word("清水", "しみず", "spring water"), word("シミーズ", "シミーズ", "chemise"));
      rare("清水");
      expect((await searchDictionary(db, "shimizu")).japanese.map(headword)).toEqual([
        "清水",
        "シミーズ",
      ]);
      raw.prepare("DELETE FROM kana WHERE text = 'しみず'").run();
      expect(await first("shimizu")).toBe("シミーズ");
    });

    test("a loanword does not come before a verb in the form that is typed", async () => {
      add(word("買う", "かう", "to buy", "v5u"), word("カッター", "カッター", "cutter"));
      expect(await first("katta")).toBe("買う");
    });

    test("a loanword comes before a rare verb in the form that is typed", async () => {
      add(word("似る", "にる", "x", "v1"), word("ニーズ", "ニーズ", "needs"));
      expect(await first("nizu")).toBe("似る");
      rare("似る");
      expect(await first("nizu")).toBe("ニーズ");
    });

    test("the particle e is read as it is written, へ", async () => {
      add(word("外へ出る", "そとへでる", "to go out", "v1"));
      expect(await first("soto e deru")).toBe("外へ出る");
    });

    test("several words are read as one from 7 letters on", async () => {
      const example = word("例", "れい", "both ki no ko and aki no ki");
      add(example, word("茸", "きのこ", "x"), word("秋の木", "あきのき", "x"));
      expect(await first("ki no ko")).toBe("例");
      expect(await first("aki no ki")).toBe("秋の木");
    });

    test.each([true, false])(
      "an English word comes first, common or not (%s)",
      async (isCommon) => {
        add(word("曹達", "ソーダ", "soda"), word("相だ", "そうだ", "so it is"));
        if (!isCommon) rare("曹達");
        expect(await first("soda")).toBe("曹達");
      },
    );

    test("finds them in a list", async () => {
      add(word("学校", "がっこう", "school"), word("月光", "げっこう", "moonlight"));
      expect(await searchListEntries(db, "gakko", new Set([2000201, 2000202]))).toEqual([2000201]);
      expect(await searchListEntries(db, "gakko", new Set([2000202]))).toEqual([]);
    });
  });

  test("reads zu as ず and づ, and ji as じ and ぢ", async () => {
    const verb = (kanji: string, kana: string, pos: string): Word => ({
      ...{ kanji, kana, romaji: toRomaji(kana), pos: [pos], glosses: ["x"], level: 4 },
    });
    addWord(raw, 2000101, verb("続ける", "つづける", "v1"));
    addWord(raw, 2000102, verb("築く", "きずく", "v5k"));
    addWord(raw, 2000103, { ...verb("気付く", "きづく", "v5k"), level: 5 });
    addWord(raw, 2000104, verb("縮む", "ちぢむ", "v5m"));
    addWord(raw, 2000105, verb("信じる", "しんじる", "v1"));
    expect(await japanese("tsuzuketa")).toEqual(["続ける"]);
    // The second zu is the ending ず.
    expect(await japanese("tsuzukezu")).toEqual(["続ける"]);
    expect(await japanese("kizuita")).toEqual(["気付く", "築く"]);
    expect(await japanese("chijinda")).toEqual(["縮む"]);
    expect(await japanese("shinjita")).toEqual(["信じる"]);
  });

  test("leaves letters that are a common English meaning to the English search", async () => {
    const results = await searchDictionary(db, "tabeta");
    expect(results.japanese).toEqual([]);
    expect(results.english.map(headword)).toEqual(["蛾"]);
  });

  test("still finds nothing for text that is not a conjugation", async () => {
    expect(await searchDictionary(db, "ぬるぽ")).toEqual({ japanese: [], english: [] });
  });

  test("finds the word inside a list too", async () => {
    expect(await searchListEntries(db, "食べました", new Set([2000001, 2000002]))).toEqual([
      2000001,
    ]);
  });

  test("finds it in a list although more words begin with the text than are looked at", async () => {
    const drunk = Array.from({ length: 600 }, (_, i) => verb(`飲んだ${i}`, `のんだ${i}`, 5, "n"));
    raw.transaction(() => add(...drunk))();
    expect(await searchListEntries(db, "飲んだ", new Set([2000002, 2100599]))).toEqual([
      2000002, 2100599,
    ]);
  });
});

describe("searchDictionary on text that begins many words", () => {
  const TREE = 3000900;
  beforeEach(() => {
    const words = raw.transaction(() => {
      for (let i = 0; i < 600; i++) {
        const word = { kanji: `規${i}`, kana: `き${"あいうえおかきくけこ"[i % 10]}${i}` };
        addWord(raw, 3000000 + i, { ...word, romaji: `ki${i}`, pos: ["n"], glosses: ["rule"] });
      }
      addWord(raw, TREE, { kanji: "木", kana: "き", romaji: "ki", pos: ["n"], glosses: ["tree"] });
      addWord(raw, TREE + 1, {
        kanji: "昨日",
        kana: "きのう",
        romaji: "kinou",
        pos: ["n"],
        glosses: ["yesterday"],
      });
      raw.prepare("UPDATE entries SET priority = 90 WHERE id = ?").run(TREE + 1);
    });
    words();
  });

  test.each(["き", "キ", "ki", "KI"])("%s lists the whole word first", async (query) => {
    const found = (await searchDictionary(db, query)).japanese.map(headword);
    expect(found.slice(0, 2)).toEqual(["木", "昨日"]);
    expect(found).toHaveLength(50);
  });

  test("romaji lists only words that begin with it, however it is spelled", async () => {
    const extra: [number, string, string, string][] = [
      [3001000, "死", "し", "shi"],
      [3001001, "車", "しゃ", "sha"],
    ];
    for (const [id, kanji, kana, romaji] of extra) {
      addWord(raw, id, { kanji, kana, romaji, pos: ["n"], glosses: ["word"] });
    }
    const found = async (query: string) =>
      (await searchDictionary(db, query)).japanese.map(headword);
    expect(await found("shi")).toEqual(["死"]);
    expect(await found("si")).toEqual(["死", "車"]);
  });

  test("a word that is only as long as the text is found inside a list", async () => {
    expect(await searchListEntries(db, "き", new Set([TREE, 3000001]))).toEqual([TREE, 3000001]);
  });

  test.each(["き", "キ", "ki", "KI"])("%s finds every word of a list", async (query) => {
    const rare = [3000003, 3000400, 3000599];
    const words = raw.transaction(() => {
      raw.prepare(`UPDATE entries SET common = 0 WHERE id IN (${rare.join()})`).run();
      for (let i = 0; i < 600; i++) {
        const word = { kanji: `気${i}`, kana: `き${i}`, romaji: `ki${i}x`, pos: ["n"] };
        addWord(raw, 3002000 + i, { ...word, glosses: ["feeling"] });
      }
    });
    words();
    const other = 1000001; // せいけん
    const list = new Set([...rare, other, TREE]);
    expect(await searchListEntries(db, query, list)).toEqual([TREE, ...rare]);
  });

  test("% and _ are not wildcards", async () => {
    expect((await searchDictionary(db, "き%")).japanese).toEqual([]);
    expect((await searchDictionary(db, "規_")).japanese).toEqual([]);
    expect((await searchDictionary(db, "_")).japanese).toEqual([]);
  });
});

describe("searchDictionary on words that match equally well", () => {
  const noun = (kanji: string, kana: string, romaji: string, level: number): Word => ({
    ...{ kanji, kana, romaji, level },
    ...{ pos: ["n"], glosses: ["thing"] },
  });
  const add = (...words: Word[]) => {
    const insert = raw.transaction(() => words.forEach((w, i) => addWord(raw, 6000000 + i, w)));
    insert();
  };
  const japanese = async (query: string) =>
    (await searchDictionary(db, query)).japanese.map(
      (entry) => `${headword(entry)} ${entry.kana[0].text}`,
    );

  test.each(["かみ", "kami", "か", "ka", "カ"])("%s lists the common word first", async (query) => {
    add(
      noun("加味", "かみ", "kami", 1),
      noun("髪", "かみ", "kami", 3),
      noun("紙", "かみ", "kami", 5),
    );
    expect(await japanese(query)).toEqual(["紙 かみ", "髪 かみ", "加味 かみ"]);
  });

  describe("in a dictionary with a frequency", () => {
    const frequencies = (values: Record<string, number>) => {
      raw.exec("ALTER TABLE entries ADD COLUMN frequency INTEGER");
      for (const [kanji, value] of Object.entries(values))
        raw
          .prepare(
            "UPDATE entries SET frequency = ? WHERE id = (SELECT entry_id FROM kanji WHERE text = ?)",
          )
          .run(value, kanji);
    };
    const words = [
      noun("漢字", "かんじ", "kanji", 5),
      noun("感じ", "かんじ", "kanji", 3),
      noun("幹事", "かんじ", "kanji", 2),
    ];

    test.each(["かんじ", "kanji", "かん"])("%s goes by it and not by the level", async (query) => {
      add(...words);
      expect((await japanese(query))[0]).toBe("漢字 かんじ");
      raw.close();

      raw = createDictDb();
      db = wrap(raw);
      add(...words);
      frequencies({ 漢字: 334, 感じ: 427, 幹事: 128 });
      expect(await japanese(query)).toEqual(["感じ かんじ", "漢字 かんじ", "幹事 かんじ"]);
    });

    test("so does a meaning, and the level that is shown stays", async () => {
      add(...words);
      frequencies({ 漢字: 334, 感じ: 427, 幹事: 128 });
      const { english } = await searchDictionary(db, "thing");
      expect(english.map((entry) => [headword(entry), entry.jlptLevel])).toEqual([
        ["感じ", 3],
        ["漢字", 5],
        ["幹事", 2],
      ]);
    });

    test("a word without one comes after all that have one", async () => {
      add(...words, { ...noun("監事", "かんじ", "kanji", 1) });
      frequencies({ 漢字: 334, 感じ: 427, 幹事: 50 });
      raw.exec(
        "UPDATE entries SET jlpt_level = NULL, common = 0, priority = 80 WHERE frequency IS NULL",
      );
      expect((await japanese("かんじ")).at(-1)).toBe("監事 かんじ");
    });
  });

  test("a common word is not cut off by a thousand that are shorter", async () => {
    const rare = Array.from({ length: 1100 }, (_, i) => noun(`稀${i}`, `た${i}`, `ta${i}`, 1));
    add(...rare, noun("食べ物", "たべもの", "tabemono", 5));
    raw.exec("UPDATE entries SET priority = 80 WHERE jlpt_level = 1");
    raw.exec("UPDATE entries SET priority = 58 WHERE jlpt_level = 5");
    expect((await japanese("た"))[0]).toBe("食べ物 たべもの");
    expect((await japanese("ta"))[0]).toBe("食べ物 たべもの");
    const { english } = await searchDictionary(db, "thing");
    expect(headword(english[0])).toBe("食べ物");
  });

  test("a particle comes before every noun, whatever its level", async () => {
    const particle: Word = { ...noun("", "と", "to", 1), kanji: undefined, pos: ["prt", "conj"] };
    add(noun("戸", "と", "to", 5), particle);
    expect(await japanese("と")).toEqual(["と と", "戸 と"]);
    expect(await japanese("to")).toEqual(["と と", "戸 と"]);
  });

  test("a word usually written in kana is likelier in kana and less so in kanji", async () => {
    const usuallyKana = { ...noun("彼", "あれ", "are", 3), misc: "uk" };
    add(noun("荒れ", "あれ", "are", 3), usuallyKana, noun("彼", "かれ", "kare", 3));
    expect(await japanese("あれ")).toEqual(["彼 あれ", "荒れ あれ"]);
    expect(await japanese("彼")).toEqual(["彼 かれ", "彼 あれ"]);
  });

  test("a level says nothing about a side spelling", async () => {
    add({ ...noun("机", "つくえ", "tsukue", 5), altKanji: "案" }, noun("案", "あん", "an", 1));
    expect(await japanese("案")).toEqual(["案 あん", "机 つくえ"]);
  });

  test("a suffix comes after the word of the same kanji, but only in kanji", async () => {
    const suffix = { ...noun("力", "りょく", "ryoku", 5), pos: ["suf"] };
    add(suffix, noun("力", "ちから", "chikara", 4), noun("緑", "りょく", "ryoku", 4));
    expect(await japanese("力")).toEqual(["力 ちから", "力 りょく"]);
    expect(await japanese("りょく")).toEqual(["力 りょく", "緑 りょく"]);
  });

  test("between equals the word with more meanings comes first", async () => {
    const need = { ...noun("要る", "いる", "iru", 5), glosses: ["to be needed"] };
    add(need, { ...noun("居る", "いる", "iru", 5), glosses: ["to be", "to stay"] });
    expect(await japanese("いる")).toEqual(["居る いる", "要る いる"]);
    expect(await japanese("iru")).toEqual(["居る いる", "要る いる"]);
  });

  test("a common word in katakana comes first if it was typed so", async () => {
    const win: Word = { ...noun("勝つ", "かつ", "katsu", 5), pos: ["v5t"] };
    const cutlet: Word = { ...noun("", "カツ", "katsu", 1), kanji: undefined };
    add(win, cutlet, noun("活", "かつ", "katsu", 1));
    expect(await japanese("カツ")).toEqual(["カツ カツ", "勝つ かつ", "活 かつ"]);
    expect((await japanese("かつ"))[0]).toBe("勝つ かつ");
    expect((await japanese("katsu"))[0]).toBe("勝つ かつ");
    // A rare one does not: アル is 有る before it is 二.
    raw.exec("UPDATE entries SET common = 0, priority = 0, jlpt_level = NULL WHERE id = 6000001");
    expect((await japanese("カツ"))[0]).toBe("勝つ かつ");
  });

  test("a word with its own reading for a meaning is not above a commoner one", async () => {
    const meaning = (word: Word, gloss: string): Word => ({ ...word, glosses: [gloss] });
    add(
      meaning(noun("琴", "こと", "koto", 1), "koto"),
      meaning(noun("事", "こと", "koto", 5), "matter"),
      meaning(noun("蒲団", "ふとん", "futon", 5), "futon"),
      meaning(noun("寝具", "しんぐ", "shingu", 1), "futon"),
      meaning(noun("缶", "かん", "kan", 1), "can"),
      meaning(noun("間", "かん", "kan", 5), "interval"),
    );
    const first = async (query: string) =>
      headword((await searchDictionary(db, query)).englishMatches![0].entry);
    expect(await first("koto")).toBe("事");
    expect(await first("Koto")).toBe("事");
    expect(await first("can")).toBe("缶");
    // Nothing else is read so, and the meaning counts as it does for any other word.
    const { englishMatches } = await searchDictionary(db, "futon");
    expect(englishMatches!.map((m) => headword(m.entry))).toEqual(["蒲団", "寝具"]);
  });

  test("a list is in the same order", async () => {
    add(noun("加味", "かみ", "kami", 1), noun("紙", "かみ", "kami", 5));
    const list = new Set([6000000, 6000001]);
    expect(await searchListEntries(db, "かみ", list)).toEqual([6000001, 6000000]);
    expect(await searchListEntries(db, "thing", list)).toEqual([6000001, 6000000]);
  });

  test.each([true, false])("a list has all words of a meaning, FTS5 %s", async (fts5) => {
    const common = Array.from({ length: 2100 }, (_, i) => noun(`常${i}`, `た${i}`, `ta${i}`, 5));
    const words = [...common, noun("稀", "まれ", "mare", 1)];
    add(...words.map((word) => ({ ...word, glosses: ["thing of value"] })));
    const searched = {
      getAllAsync: async (sql: string, params: unknown[]) => {
        if (!fts5 && sql.includes("MATCH")) throw new Error("no such module: fts5");
        return raw.prepare(sql).all(...params);
      },
    } as unknown as SQLiteDatabase;
    vi.resetModules();
    const { searchListEntries: searchList } = await import("./search");
    const rare = 6000000 + common.length;
    expect(await searchList(searched, "thing", new Set([rare, 6000000]))).toEqual([6000000, rare]);
    // "of" is only looked for as it stands, two words as both of them, and then as either.
    for (const query of ["of", "thi", "value thing", "thing zebra"]) {
      expect(await searchList(searched, query, new Set([rare]))).toEqual([rare]);
    }
  });

  test("an old dictionary without levels is still searched", async () => {
    add(noun("神", "かみ", "kami", 1), noun("髪型", "かみがた", "kamigata", 5));
    raw.exec("ALTER TABLE entries DROP COLUMN jlpt_level");
    for (const query of ["かみ", "kami"]) {
      expect(await japanese(query)).toEqual(["神 かみ", "髪型 かみがた"]);
    }
    expect((await searchDictionary(db, "thing")).english).toHaveLength(2);
    expect(await searchListEntries(db, "かみ", new Set([6000001]))).toEqual([6000001]);
  });
});

describe("searchDictionary on other ways to write a word", () => {
  beforeEach(() => {
    const noun = (kana: string, romaji: string, gloss: string, kanji?: string): Word =>
      ({ kanji, kana, romaji, pos: ["n"], glosses: [gloss] }) as Word;
    const words = [
      noun("テレビ", "terebi", "television"),
      noun("てれびっこ", "terebikko", "child who watches a lot of television", "てれびっ子"),
      noun("ティーシャツ", "teiishatsu", "T-shirt", "Ｔシャツ"),
      noun("さんがつ", "sangatsu", "March", "３月"),
      noun("ケーワイ", "keewai", "unable to read the situation", "ＫＹ"),
      noun("きょう", "kyou", "today", "今日"),
      noun("とうきょう", "toukyou", "Tokyo", "東京"),
      noun("カフェ", "kafe", "café"),
      noun("な", "na", "don't"),
      noun("じ", "ji", "o'clock", "時"),
      noun("どんたく", "dontaku", "Dontaku festival"),
      { ...noun("たべる", "taberu", "to eat", "食べる"), pos: ["v1", "vt"] },
      { ...noun("たかい", "takai", "high", "高い"), pos: ["adj-i"] },
      { ...noun("しずか", "shizuka", "quiet", "静か"), pos: ["adj-na"] },
      noun("おおさか", "oosaka", "Osaka", "大阪"),
      noun("コーヒー", "koohii", "coffee"),
      { ...noun("しぬ", "shinu", "to die", "ﾀﾋぬ"), pos: ["v5n", "vi"] },
      noun("オビ＝ワン・ケノービ", "obi=wan/kenoobi", "Obi-Wan Kenobi"),
      { ...noun("ただす", "tadasu", "to correct", "正す"), pos: ["v5s", "vt"] },
      { ...noun("ただしい", "tadashii", "right", "正しい"), pos: ["adj-i"] },
    ];
    words.forEach((word, i) => addWord(raw, 4000000 + i, word));
  });

  const search = async (query: string) => {
    const { japanese, englishMatches } = await searchDictionary(db, query);
    return (englishMatches?.length ? englishMatches.map((m) => m.entry) : japanese).map(headword);
  };

  test.each([
    ["てれび", "テレビ"],
    ["ﾃﾚﾋﾞ", "テレビ"],
    ["Tシャツ", "Ｔシャツ"],
    ["tシャツ", "Ｔシャツ"],
    ["3月", "３月"],
    ["KY", "ＫＹ"],
    ["ｔａｂｅｒｕ", "食べる"],
    ["食べる。", "食べる"],
    ["「食べる」", "食べる"],
    ["tōkyō", "東京"],
    ["Ōsaka", "大阪"],
    ["kōhī", "コーヒー"],
    ["ﾀﾋぬ", "ﾀﾋぬ"],
    ["ﾀﾋね", "ﾀﾋぬ"],
    ["オビ＝ワン", "オビ＝ワン・ケノービ"],
    ["【食べる】", "食べる"],
    ['"食べる"', "食べる"],
    ["café", "カフェ"],
    ["don't", "な"],
    ["don’t", "な"],
    ["o'clock", "時"],
    ["食べすぎました", "食べる"],
    ["高過ぎる", "高い"],
    ["静かすぎて", "静か"],
  ])("%s finds %s first", async (query, word) => {
    expect((await search(query))[0]).toBe(word);
  });

  test("half-width letters find their word on an iPhone too", async () => {
    const spy = normalizeAsOnIPhone();
    const found = await search("ﾃﾚﾋﾞ").finally(() => spy.mockRestore());
    expect(found[0]).toBe("テレビ");
  });

  test("the word as it was typed comes before the same reading in katakana", async () => {
    addWord(raw, 4000100, {
      kanji: "照美",
      kana: "てれび",
      romaji: "terebi",
      pos: ["n"],
      glosses: ["x"],
    });
    expect(await search("てれび")).toEqual(["照美", "テレビ", "てれびっ子"]);
  });

  test("small letters are romaji and not a headword in capitals", async () => {
    expect(await search("ky")).toEqual(["今日"]);
  });

  test("正しすぎる can be 正しい and 正す", async () => {
    expect((await search("正しすぎる")).sort()).toEqual(["正しい", "正す"].sort());
  });

  test("a headword in full width does not cut the English list short", async () => {
    const extra = ["ＴＶ", "画面", "消す"];
    extra.forEach((kanji, i) => {
      const word = { kanji, kana: `あ${i}`, romaji: `a${i}`, pos: ["n"] };
      addWord(raw, 4000200 + i, { ...word, glosses: [["x", "TV", "wall of TVs"][i]] });
    });
    expect((await search("TV")).sort()).toEqual([...extra].sort());
  });

  test("shows the same meaning for full-width as for plain letters", async () => {
    addWord(raw, 4000300, {
      kanji: "丸",
      kana: "まる",
      romaji: "maru",
      pos: ["n"],
      glosses: ["yen", "circle"],
    });
    for (const query of ["circ", "ｃｉｒｃ"]) {
      const { englishMatches } = await searchDictionary(db, query);
      expect(englishMatches?.[0].matchedGloss).toBe("circle");
    }
  });

  test("a sign on its own and a very long paste find nothing", async () => {
    for (const query of [
      "。",
      '"',
      "'",
      "%",
      "ki".repeat(5000),
      "きの".repeat(5000),
      "\0",
      "\ufdfa".repeat(200),
    ]) {
      expect(await search(query)).toEqual([]);
    }
  });
});

describe("searchDictionary without full-text search, as on web", () => {
  /** The search as a page just loaded has it: it remembers whether there is full-text search. */
  const load = async () => {
    vi.resetModules();
    const web = await import("./search");
    const withoutFts = {
      getAllAsync: async (sql: string, params: unknown[]) => {
        if (sql.includes("MATCH")) throw new Error("no such module: fts5");
        return raw.prepare(sql).all(...params);
      },
    } as unknown as SQLiteDatabase;
    return async (query: string) => {
      const { englishMatches } = await web.searchDictionary(withoutFts, query);
      return englishMatches?.map((match) => headword(match.entry)) ?? [];
    };
  };
  const search = async (query: string) => (await load())(query);

  beforeEach(() => {
    const words: [string, string, number][] = [
      ["犬", "dog (Canis familiaris)", 80],
      ["ワン子", "dog", 1],
      ["急ぐ", "to hurry", 80],
      ["急ぎ", "hurry", 1],
      ["教義", "dogma", 90],
      ["本文", "text (of a book)", 1],
      ["何", "what?", 1],
      ["技師", "engineer", 1],
      ["店内", "inside of a café", 1],
      ["喫茶", "cafeteria", 80],
      ["正", "shō (unit)", 1],
      ["嘘", "sham", 80],
      ["本年", "this (current) year", 80],
      ["此れ", "this (one)", 1],
      ["乗合", "bus (sleeper (train)) (car)", 1],
      ["停留", "bus (request) stop", 80],
      ["奪取", "to rob (someone) of", 80],
      ["強盗", "to rob banks", 90],
      ["観戦", "watching a (sports) game", 1],
      ["見物", "watching a game being played", 80],
    ];
    words.forEach(([kanji, gloss, priority], i) => {
      const word = { kanji, kana: `か${i}`, romaji: `ka${i}`, pos: ["n"], glosses: [gloss] };
      addWord(raw, 5000000 + i, word);
      raw.prepare("UPDATE entries SET priority = ? WHERE id = ?").run(priority, 5000000 + i);
    });
  });

  test.each([
    ["dog", ["犬", "ワン子", "教義"]],
    ["hurry", ["急ぐ", "急ぎ"]],
    ["text", ["本文"]],
    ["eng", ["技師"]],
    ["caf", ["喫茶", "店内"]],
    ["sh", ["嘘", "正"]],
    ["what?", ["何"]],
    ["this", ["此れ", "本年"]],
    ["this year", ["本年"]],
    ["bus", ["乗合", "停留"]],
    ["rob", ["奪取", "強盗"]],
    ["watching a game", ["観戦", "見物"]],
  ])("%s finds whole words first", async (query, words) => {
    expect((await search(query)).slice(0, words.length)).toEqual(words);
  });

  test("common words come first, as with full-text search", async () => {
    raw.exec("UPDATE entries SET jlpt_level = 5 WHERE id = 5000001");
    raw.exec("UPDATE entries SET jlpt_level = 1 WHERE id = 5000000");
    raw.exec(
      `UPDATE senses SET glosses = '[{"lang":"eng","text":"dog"}]' WHERE entry_id = 5000000`,
    );
    expect((await search("dog")).slice(0, 2)).toEqual(["ワン子", "犬"]);
    const { english } = await searchDictionary(db, "dog");
    expect(english.slice(0, 2).map(headword)).toEqual(["ワン子", "犬"]);
  });

  test("a second search that starts before the first has ended finds its words too", async () => {
    const searchPage = await load();
    const [dog, hurry] = await Promise.all([searchPage("dog"), searchPage("hurry")]);
    expect(dog).toEqual(["犬", "ワン子", "教義"]);
    expect(hurry).toEqual(["急ぐ", "急ぎ"]);
  });

  test("a search for quotes alone does not break the next one", async () => {
    const searchPage = await load();
    expect(await searchPage('" " "')).toEqual([]);
    expect(await searchPage("hurry")).toEqual(["急ぐ", "急ぎ"]);
  });

  test("a search that nobody waits for any more runs no further statement", async () => {
    await load();
    const web = await import("./search");
    let statements = 0;
    let wanted = Infinity;
    const counted = {
      getAllAsync: async (sql: string, params: unknown[]) => {
        if (sql.includes("MATCH")) throw new Error("no such module: fts5");
        statements++;
        return raw.prepare(sql).all(...params);
      },
    } as unknown as SQLiteDatabase;
    const search = () =>
      web.searchDictionary(counted, "rob banks", 50, counted, () => statements < wanted);
    const { englishMatches } = await search();
    expect(englishMatches?.map((match) => headword(match.entry))).toContain("強盗");
    const all = statements;
    expect(all).toBeGreaterThan(8);
    for (wanted = 0; wanted < all; wanted++) {
      statements = 0;
      await expect(search()).rejects.toThrow("The search is outdated");
      // Romaji and English are asked for side by side.
      expect(statements).toBeLessThanOrEqual(wanted + 1);
    }
  });

  test("the signs and names of the stored JSON do not match every entry", async () => {
    for (const query of ["[", ",", ":", '"', "\\", "}, {"]) expect(await search(query)).toEqual([]);
    expect(await search("lang")).toEqual([]);
    expect(await search("text")).toEqual(["本文"]);
    expect(await search("text book")).toEqual(["本文"]);
  });
});

describe.skipIf(!hasBothDbs)("searchDictionary on conjugated words, built dictionaries", () => {
  let dictRaw: Database.Database;
  let extRaw: Database.Database;
  beforeAll(() => {
    dictRaw = new Database(DICT_DB_PATH, { readonly: true });
    extRaw = new Database(EXT_DB_PATH, { readonly: true });
  });
  afterAll(() => {
    dictRaw.close();
    extRaw.close();
  });

  const search = (query: string) => searchDictionary(wrap(dictRaw), query, 50, wrap(extRaw));

  test.each([
    ["食べました", "食べる"],
    ["食べた", "食べる"],
    ["行った", "行く"],
    ["来ました", "来る"],
    ["持ってきた", "持ってくる"],
    ["勉強している", "勉強"],
    ["高かった", "高い"],
    ["たべました", "食べる"],
    ["かった", "買う"],
    ["腹が立った", "腹が立つ"],
    ["ググった", "ググる"],
    ["tabemashita", "食べる"],
  ])("%s offers %s", async (query, expected) => {
    expect((await search(query)).japanese.map(headword)).toContain(expected);
  });

  // Each begins thousands of entries.
  test.each([
    ["き", "木"],
    ["し", "死"],
    ["こ", "子"],
    ["は", "は"],
    ["が", "が"],
    ["ki", "木"],
    ["shi", "四"],
  ])("%s lists %s", async (query, expected) => {
    expect((await search(query)).japanese.map(headword)).toContain(expected);
  });

  test.each([
    ["言った", "言う"],
    ["死んだ", "死ぬ"],
    ["飲んだ", "飲む"],
    ["続けた", "続ける"],
    ["聞こえた", "聞こえる"],
    ["入った", "入る"],
    ["いらない", "要る"],
    ["なかった", "無い"],
    ["いたします", "致す"],
    ["かしている", "貸す"],
    ["shinda", "死ぬ"],
  ])("%s gives %s first", async (query, expected) => {
    expect((await search(query)).japanese.map(headword)[0]).toBe(expected);
  });

  test("いった gives 行く first, and 言う where the dictionary has the frequency of words", async () => {
    const columns = dictRaw.pragma("table_info(entries)") as { name: string }[];
    const expected = columns.some(({ name }) => name === "frequency") ? "言う" : "行く";
    expect((await search("いった")).japanese.map(headword)[0]).toBe(expected);
  });

  test.each([
    ["した", "する"],
    ["して", "する"],
    ["きた", "くる"],
  ])("%s lists %s, below the words that are just that", async (query, expected) => {
    const found = (await search(query)).japanese.map((entry) => entry.kana[0].text);
    expect(found[0]).toBe(query);
    expect(found.slice(0, 5)).toContain(expected);
  });
});

describe.each(["with", "without"])("searchDictionary on English word forms, %s fts5", (fts) => {
  const search = async (query: string) => {
    vi.resetModules();
    const fresh = await import("./search");
    const asPlatform = {
      getAllAsync: async (sql: string, params: unknown[]) => {
        if (fts === "without" && sql.includes("MATCH")) throw new Error("no such module: fts5");
        return raw.prepare(sql).all(...params);
      },
    } as unknown as SQLiteDatabase;
    const { englishMatches } = await fresh.searchDictionary(asPlatform, query);
    return englishMatches?.map((match) => headword(match.entry)) ?? [];
  };

  beforeEach(() => {
    const words: [string, string, string[]?][] = [
      ["食べる", "to eat"],
      ["出る", "to leave"],
      ["左", "left"],
      ["左側", "left side"],
      ["猫", "cat"],
      ["女", "woman"],
      ["安い", "cheap", ["adj-i"]],
      ["安物", "cheaper article"],
      ["手紙", "letter"],
      ["任せる", "to let"],
      ["仮に", "supposing one ate"],
      ["もっと", "more"],
      ["多い", "many"],
      ["一見", "look"],
      ["見る", "to look"],
      ["習う", "to study"],
      ["勉強", "study", ["n", "vs"]],
      ["スナップ", "snap"],
      ["鯛", "red snapper"],
    ];
    words.forEach(([kanji, gloss, pos = ["n"]], i) =>
      addWord(raw, 6000000 + i, {
        kanji,
        kana: `か${i}`,
        romaji: `ka${i}`,
        pos,
        glosses: [gloss],
      }),
    );
    raw.exec("UPDATE entries SET common = 1 WHERE id >= 6000000");
  });

  test.each([
    ["ate", ["食べる", "仮に"]],
    ["Ate", ["食べる", "仮に"]],
    ["cats", ["猫"]],
    ["women", ["女"]],
    ["left", ["左", "出る", "左側"]],
    ["cheaper", ["安い", "安物"]],
  ])("%s finds its base form, after a meaning that is just the word", async (query, words) => {
    expect(await search(query)).toEqual(words);
  });

  test("a comparison that is a meaning itself stays one, as does what only looks like it", async () => {
    expect(await search("more")).toEqual(["もっと"]);
    expect(await search("letter")).toEqual(["手紙"]);
  });

  test("only an adjective is compared", async () => {
    expect(await search("snapper")).toEqual(["鯛"]);
  });

  test.each(["looked", "looking"])("%s is the verb before the noun", async (query) => {
    expect(await search(query)).toEqual(["見る", "一見"]);
  });

  describe("with easy words", () => {
    /** Each sense is given as its meanings with "; " between them. */
    const add = (id: number, kanji: string, level: number, pos: string, ...senses: string[]) => {
      const kana = { kana: `さ${id}`, romaji: `sa${id}` };
      addWord(raw, id, { kanji, ...kana, pos: pos.split(" "), glosses: senses, level });
      for (const sense of senses) {
        const glosses = sense.split("; ").map((text) => ({ lang: "eng", text }));
        raw
          .prepare("UPDATE senses SET glosses = ? WHERE entry_id = ? AND glosses LIKE ?")
          .run(JSON.stringify(glosses), id, `%"${sense}"%`);
      }
    };

    test.each([
      [5, "賑やか"],
      [4, "賑やか"],
      [3, "込む"],
    ])("crowded as a meaning of an adjective of level %i has %s first", async (level, first) => {
      add(6100000, "込む", 4, "v5m", "to crowd");
      add(6100001, "賑やか", level, "adj-na", "bustling; busy; crowded");
      const words = await search("crowded");
      expect(words[0]).toBe(first);
      expect(words.sort()).toEqual(["込む", "賑やか"].sort());
    });

    test.each([
      ["a noun", "n", ["congestion; crush; crowded"]],
      ["an adjective in its second sense", "adj-na", ["bustling", "busy; crowded"]],
    ])("crowded as a later meaning of %s stays behind", async (_, pos, senses) => {
      add(6100000, "込む", 4, "v5m", "to crowd");
      add(6100001, "混雑", 5, pos, ...senses);
      expect(await search("crowded")).toEqual(["込む", "混雑"]);
    });

    test.each([
      [5, ["靴", "シューズ"]],
      [3, ["シューズ", "靴"]],
    ])("a shoe of level %i stands with shoes of level 3 as %j", async (level, words) => {
      add(6100000, "シューズ", 3, "n", "shoes");
      add(6100001, "靴", level, "n", "shoe");
      expect(await search("shoes")).toEqual(words);
    });

    test("an easier adjective passes no word that has the meaning itself first", async () => {
      add(6100000, "意外", 3, "adj-na", "unexpected");
      add(6100001, "急", 5, "adj-na", "sudden; unexpected");
      expect(await search("unexpected")).toEqual(["意外", "急"]);
    });

    test("broken, a form that does not end in -ed or -ing, has its verb first", async () => {
      add(6100000, "壊す", 4, "v5s", "to break");
      add(6100001, "駄目", 5, "adj-na", "no good; broken");
      expect(await search("broken")).toEqual(["壊す", "駄目"]);
    });

    test("no noun that only means one of them among others comes first", async () => {
      add(6100000, "資源", 3, "n", "resources");
      add(6100001, "仕方", 5, "n", "way; resource");
      expect(await search("resources")).toEqual(["資源", "仕方"]);
    });

    test("no easier noun passes one that also means one of them", async () => {
      add(6100000, "シューズ", 3, "n", "shoes", "shoe");
      add(6100001, "靴", 5, "n", "shoe");
      expect(await search("shoes")).toEqual(["シューズ", "靴"]);
    });

    test("a noun that is an adjective only with の stays behind the verb", async () => {
      add(6100000, "替える", 3, "v1", "to replace");
      add(6100001, "代わり", 4, "n adj-no", "substitute; replacing");
      expect(await search("replacing")).toEqual(["替える", "代わり"]);
    });

    test("rice planting, more than one word, has no easier noun first", async () => {
      add(6100000, "田植え", 3, "n", "rice planting");
      add(6100001, "稲", 4, "n", "rice plant");
      expect(await search("rice planting")).toEqual(["田植え", "稲"]);
    });

    test("no easier noun passes a word for just the plural that is as easy, first or not", async () => {
      add(6100000, "貯蓄", 2, "n", "savings");
      add(6100001, "貯金", 4, "n", "putting money aside; savings");
      add(6100002, "セーブ", 4, "n", "saving");
      expect((await search("savings"))[0]).toBe("貯蓄");
      raw.prepare("UPDATE entries SET jlpt_level = 3 WHERE id = 6100001").run();
      expect((await search("savings"))[0]).toBe("セーブ");
    });

    test("CROWDED in capitals has the easy adjective first as well", async () => {
      add(6100000, "込む", 4, "v5m", "to crowd");
      add(6100001, "賑やか", 5, "adj-na", "bustling; busy; crowded");
      expect(await search("CROWDED")).toEqual(["賑やか", "込む"]);
    });

    test("master's is no plural of the word for a master", async () => {
      add(6100000, "修士", 1, "n", "master's");
      add(6100001, "名人", 3, "n", "master");
      expect(await search("master's")).toEqual(["修士", "名人"]);
    });

    test.each([
      [5, ["公園", "パーク"]],
      [3, ["公園", "パーク"]],
      [2, ["パーク", "公園"]],
      [undefined, ["パーク", "公園"]],
    ])(
      "a (public) park of level %s stands with a rarer park of level 3 as %j",
      async (level, words) => {
        add(6100000, "パーク", 3, "n", "park");
        add(6100001, "公園", level ?? 0, "n", "(public) park");
        add(6100002, "遊園", 1, "n", "garden; park");
        raw.prepare("UPDATE entries SET priority = 60 WHERE id = 6100000").run();
        expect((await search("park")).filter((word) => word !== "遊園")).toEqual(words);
      },
    );

    test("a harder word with a note stays just behind the first", async () => {
      add(6100000, "パーク", 3, "n", "park");
      add(6100001, "公園", 2, "n", "(public) park");
      add(6100002, "遊園", 3, "n", "garden", "park");
      expect(await search("park")).toEqual(["パーク", "公園", "遊園"]);
    });

    test("a harder word with a note stays behind a first one that has more than the word", async () => {
      add(6100000, "園芸", 3, "n", "garden; big park");
      add(6100001, "公園", 2, "n", "(public) big park");
      expect(await search("big park")).toEqual(["園芸", "公園"]);
    });

    test.each([
      ["not the same word", "few", "n", ["(a) few"]],
      ["not the same word", "little", "n", ["(a) little"]],
      ["the opposite", "anything", "n", ["(not) anything"]],
      ["in a later sense", "park", "n", ["garden", "(public) park"]],
      ["not the whole meaning", "park", "n", ["(public) park bench"]],
      ["for an adverb with と", "slowly", "adv adv-to", ["(dragging) slowly"]],
    ])("a meaning with a note stays behind: %s", async (_, query, pos, senses) => {
      add(6100000, "甲", 3, "n", query);
      add(6100001, "乙", 5, pos, ...senses);
      expect(await search(query)).toEqual(["甲", "乙"]);
    });

    test.each(["get", "become", "grow", "feel"])("to %s angry is first for angry", async (verb) => {
      add(6100000, "怒号", 1, "n", "angry");
      add(6100001, "怒る", 4, "v5r", `to ${verb} angry; to be mad`);
      expect(await search("angry")).toEqual(["怒る", "怒号"]);
    });

    test.each([
      ["of the same level", "angry", 3, ["to get angry"]],
      ["in a later sense", "angry", 5, ["to scold", "to get angry"]],
      ["as a later meaning", "angry", 5, ["to scold; to get angry"]],
      ["with more behind it", "angry", 5, ["to get angry at"]],
      ["which is a direction", "off", 5, ["to get off"]],
      ["which is a direction", "up", 5, ["to get up"]],
      ["which is a small word", "to", 5, ["to get to"]],
    ])("a verb for becoming stays behind: %s", async (_, query, level, senses) => {
      add(6100000, "甲", 3, "n", query);
      add(6100001, "乙", level, "v5r", ...senses);
      expect((await search(query))[0]).toBe("甲");
    });

    test.each([
      ["a verb", "v5r", "to good"],
      ["an adjective", "adj-i", "good"],
      ["a noun that is also an adjective", "adj-na n", "good"],
    ])("%s is not the word for one of the goods", async (_, pos, sense) => {
      add(6100000, "物資", 3, "n", "goods");
      add(6100001, "良い", 5, pos, sense);
      expect(await search("goods")).toEqual(["物資", "良い"]);
    });
  });

  test("studied is as much a noun that する makes a verb of", async () => {
    const scores = (await search("studied")).sort();
    expect(scores).toEqual(["勉強", "習う"].sort());
  });
});
