/**
 * A surface in kana can be many words, and most of them tie: は is common, spelled so and
 * the headword reading of 歯, 葉 and the particle alike. What decides is whether the word
 * is written in kana. See "A word in kana is first the one written so" in
 * docs/reader-lookup-decisions.md.
 */
import Database from "better-sqlite3";
import { afterAll, describe, expect, it } from "vitest";

import { DICT_DB_PATH, EXT_DB_PATH, hasBothDbs } from "../../../test/dictionary-db";
import type { ReaderSqlDb } from "./backend";
import { selectionLookup, smartLookupWithOffset } from "./lookup";
import type { ReaderDictEntry } from "./types";

const wrap = (db: Database.Database): ReaderSqlDb => ({
  getAllAsync: async <T>(sql: string, p: unknown[] = []) => db.prepare(sql).all(...p) as T[],
  getFirstAsync: async <T>(sql: string, p: unknown[] = []) =>
    (db.prepare(sql).get(...p) as T) ?? null,
});

const label = ({ kanji, kana, senses }: ReaderDictEntry) =>
  `${kanji[0]?.text ?? kana[0]?.text} ${senses[0]?.glosses[0]?.text}`;

describe.skipIf(!hasBothDbs)("the first entry of a kana word in a sentence", () => {
  const dict = hasBothDbs ? new Database(DICT_DB_PATH, { readonly: true }) : null;
  const ext = hasBothDbs ? new Database(EXT_DB_PATH, { readonly: true }) : null;
  afterAll(() => {
    dict?.close();
    ext?.close();
  });

  /** The character in brackets is the one tapped. */
  const tap = async (marked: string) => {
    const at = marked.indexOf("[");
    const text = marked.replace(/[[\]]/g, "");
    const [top] = await smartLookupWithOffset(text, at, wrap(dict!), wrap(ext!));
    return `${top.matchedText}: ${label(top.entries[0])}`;
  };

  it.each([
    ["女[は]静かな声で云った", "は: は indicates sentence topic"],
    ["東京[に]住んでいる", "に: に at (place, time)"],
    ["本を読む[こ]とが好きだ", "こと: 事 thing"],
    ["電車の中[で]寝てしまった", "で: で at"],
    ["犬[と]猫を飼っている", "と: と if"],
    ["猫が庭に[い]ました", "いました: 居る to be (of animate objects)"],
    // Only a later sense of 見る and 来る is marked as usually in kana, and none of 看る.
    ["空を[み]たら晴れていた", "みたら: 見る to see"],
    ["デンデンムシ[ガ]　アリマシタ", "ガ: が indicates the subject of a sentence"],
    // Rare entries that are spelled so in katakana: リッパー "seam ripper" and 野老 "yam".
    ["とても[リ]ッパな家だ", "リッパ: 立派 splendid"],
    ["友達の[ト]コロへ行く", "トコロ: 所 place"],
    ["[ち]ょうちんに火をつける", "ちょうちん: 提灯 paper lantern"],
  ])("%s", async (marked, answer) => {
    expect(await tap(marked)).toBe(answer);
  });

  /** ない the auxiliary has no kanji at all, and 無い is marked: they stay as they were. */
  it("keeps 無い before the auxiliary", async () => {
    expect(await tap("駅には椅子も[な]い")).toBe("ない: 無い nonexistent");
    expect(await tap("駅には椅子も[な]かった")).toBe("なかった: 無い nonexistent");
  });

  it("leaves a word in kanji alone", async () => {
    expect(await tap("[歯]が痛い")).toBe("歯: 歯 tooth");
    expect(await tap("[戸]が古い")).toBe("戸: 戸 door (esp. Japanese-style)");
  });

  /** Accepted: もっとも is as often 最も, and nothing near it says so. */
  it("reads もっとも as 尤も", async () => {
    expect(await tap("世界で[も]っとも高い山")).toBe("もっとも: 尤も but then");
  });

  it("holds for a drag as well", async () => {
    const found: string[] = [];
    await selectionLookup("こと", wrap(dict!), (r) => found.push(label(r.entries[0])), {
      prefix: "本を読む",
      suffix: "が好きだ",
      extendedDb: wrap(ext!),
    });
    expect(found[0]).toBe("事 thing");
  });
});

/** Runs without the dictionaries, so in CI too. */
describe("the order of entries that share a kana spelling", () => {
  type Row = {
    gloss: string;
    kanji?: string;
    kana?: string[];
    common?: boolean;
    misc?: (string | null)[];
    level?: number;
    frequency?: number;
  };

  /** The glosses of a tap on か or カ, where the entries are numbered in the order given. */
  const order = async (rows: Row[], surface = "か") => {
    const db = new Database(":memory:");
    db.exec(`
      CREATE TABLE entries (id INTEGER PRIMARY KEY, common INTEGER, jlpt_level INTEGER);
      CREATE TABLE kanji (entry_id INTEGER, text TEXT, common INTEGER, tags TEXT);
      CREATE TABLE kana (entry_id INTEGER, text TEXT, romaji TEXT, common INTEGER, tags TEXT);
      CREATE TABLE senses (entry_id INTEGER, part_of_speech TEXT, glosses TEXT, field TEXT, misc TEXT, info TEXT);
      CREATE TABLE pitch_accents (entry_id INTEGER, reading TEXT, pitch_number INTEGER);
    `);
    // Dictionaries before version 32 have no such column.
    if (rows.some(({ frequency }) => frequency !== undefined))
      db.exec("ALTER TABLE entries ADD COLUMN frequency INTEGER");
    rows.forEach((row, i) => {
      const { gloss, kanji, kana = ["か"], common = true, misc = [null], level = null } = row;
      db.prepare("INSERT INTO entries (id, common, jlpt_level) VALUES (?, ?, ?)").run(
        i,
        Number(common),
        level,
      );
      if (row.frequency !== undefined)
        db.prepare("UPDATE entries SET frequency = ? WHERE id = ?").run(row.frequency, i);
      if (kanji) db.prepare("INSERT INTO kanji VALUES (?, ?, 1, NULL)").run(i, kanji);
      for (const text of kana) {
        db.prepare("INSERT INTO kana VALUES (?, ?, 'ka', 1, NULL)").run(i, text);
      }
      for (const tag of misc) {
        db.prepare("INSERT INTO senses VALUES (?, '[\"n\"]', ?, NULL, ?, NULL)").run(
          i,
          JSON.stringify([{ lang: "eng", text: gloss }]),
          tag,
        );
      }
    });
    const [top] = await smartLookupWithOffset(`。${surface}。`, 1, wrap(db));
    db.close();
    return top.entries.map((entry) => entry.senses[0].glosses[0].text);
  };

  it("puts words written in kana first, then those with one such sense", async () => {
    const rows = [
      { gloss: "mosquito", kanji: "蚊" },
      { gloss: "smell", kanji: "香", misc: [null, "uk"] },
      { gloss: "that", kanji: "彼", misc: ["uk, arch"] },
      { gloss: "question", misc: [null] },
    ];
    expect(await order(rows)).toEqual(["that", "question", "smell", "mosquito"]);
  });

  it("goes by the frequency the dictionary has, and by the level where it has none", async () => {
    const kana = ["かんじ"];
    const script = { gloss: "Chinese character", kanji: "漢字", kana, level: 5 };
    const sense = { gloss: "feeling", kanji: "感じ", kana, level: 3 };
    expect(await order([sense, script], "かんじ")).toEqual(["Chinese character", "feeling"]);
    const counted = [
      { ...script, frequency: 334 },
      { ...sense, frequency: 427 },
    ];
    expect(await order(counted, "かんじ")).toEqual(["feeling", "Chinese character"]);
  });

  it("does not put them before a common word", async () => {
    const rows = [
      { gloss: "mosquito", kanji: "蚊" },
      { gloss: "suffix", common: false },
    ];
    expect(await order(rows)).toEqual(["mosquito", "suffix"]);
  });

  it("does not put a rare word in katakana before a common one in hiragana", async () => {
    const rows = [
      { gloss: "mosquito", kanji: "蚊" },
      { gloss: "yam", kanji: "薯", kana: ["いも", "カ"], common: false, misc: ["uk"] },
      { gloss: "question" },
    ];
    expect(await order(rows, "カ")).toEqual(["question", "mosquito", "yam"]);
  });
});
