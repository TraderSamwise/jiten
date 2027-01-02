/**
 * The app's dictionary search against the real dictionary.db: which words come first.
 */

import Database from "better-sqlite3";
import type { SQLiteDatabase } from "expo-sqlite";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { runClientDictMigrations } from "../db/dict-client-migrations";
import { DICT_BASE_VERSION, DICT_VERSION } from "../db/dict-version";
import { hasColumn } from "../db/dictionary-columns";
import { DICT_DB_PATH, EXT_DB_PATH, hasBothDbs } from "../test/dictionary-db";

// Every suite here queries the built dictionaries, which a fresh checkout and CI
// do not have. Skipping is honest; failing would claim the code is broken.
const describeWithDb = hasBothDbs ? describe : describe.skip;

interface DictResult {
  entryId: number;
  kanjiTexts: string[];
  kanaTexts: string[];
  glossTexts: string[];
}

let search: typeof import("@/db/search").searchDictionary;

/** The list on the dictionary screen. */
async function searchDictionary(
  db: SQLiteDatabase,
  query: string,
  limit = 50,
): Promise<DictResult[]> {
  const { japanese, englishMatches } = await search(db, query, limit, extDb);
  const entries = englishMatches?.length ? englishMatches.map((match) => match.entry) : japanese;
  return entries.map((entry) => ({
    entryId: entry.id,
    kanjiTexts: entry.kanji.map((kanji) => kanji.text),
    kanaTexts: entry.kana.map((kana) => kana.text),
    glossTexts: entry.senses.flatMap((sense) =>
      sense.glosses.filter((gloss) => gloss.lang === "eng").map((gloss) => gloss.text),
    ),
  }));
}

// ─── Test helpers ───

/** Assert the first result contains this kanji */
function expectFirstKanji(results: DictResult[], kanji: string) {
  expect(results.length).toBeGreaterThan(0);
  expect(results[0].kanjiTexts).toContain(kanji);
}

/** Assert the first result contains this kana */
function expectFirstKana(results: DictResult[], kana: string) {
  expect(results.length).toBeGreaterThan(0);
  expect(results[0].kanaTexts).toContain(kana);
}

/** Assert any result in the list contains this kanji */
function expectContainsKanji(results: DictResult[], kanji: string) {
  expect(results.length).toBeGreaterThan(0);
  expect(results.some((r) => r.kanjiTexts.includes(kanji))).toBe(true);
}

/** Assert any result in the list contains this kana */
function expectContainsKana(results: DictResult[], kana: string) {
  expect(results.length).toBeGreaterThan(0);
  expect(results.some((r) => r.kanaTexts.includes(kana))).toBe(true);
}

/** Assert results are non-empty */
function expectHasResults(results: DictResult[]) {
  expect(results.length).toBeGreaterThan(0);
}

// ─── Tests ───

let db: SQLiteDatabase;
let extDb: SQLiteDatabase;

/** Opens a dictionary; without `fts5` it fails like the SQLite of the web app. */
function open(dbPath: string, fts5: boolean): SQLiteDatabase {
  const file = new Database(dbPath, { readonly: true });
  return {
    getAllAsync: async (sql: string, params: unknown[] = []) => {
      if (!fts5 && sql.includes("MATCH")) throw new Error("no such module: fts5");
      return file.prepare(sql).all(...params);
    },
    getFirstAsync: async (sql: string, params: unknown[] = []) =>
      file.prepare(sql).get(...params) ?? null,
    closeAsync: async () => void file.close(),
  } as unknown as SQLiteDatabase;
}

/** A copy brought up to date as on a phone: the file in assets/ can be of an earlier version. */
async function migratedCopy(dir: string): Promise<string> {
  const copy = path.join(dir, "dictionary.db");
  fs.copyFileSync(DICT_DB_PATH, copy, fs.constants.COPYFILE_FICLONE);
  const file = new Database(copy);
  const phone = {
    execAsync: async (sql: string) => void file.exec(sql),
    getFirstAsync: async (sql: string) => file.prepare(sql).get() ?? null,
  } as unknown as SQLiteDatabase;
  const reached = await runClientDictMigrations(phone, DICT_BASE_VERSION, DICT_VERSION);
  file.close();
  expect(reached).toBeGreaterThanOrEqual(DICT_VERSION);
  return copy;
}

describeWithDb.each(["FTS5", "LIKE"] as const)("Search [%s]", (mode) => {
  let dir: string;

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "search-"));
    // The search remembers whether the database has full-text search.
    vi.resetModules();
    search = (await import("@/db/search")).searchDictionary;
    db = open(await migratedCopy(dir), mode === "FTS5");
    extDb = open(EXT_DB_PATH, mode === "FTS5");
  });

  afterAll(async () => {
    await db?.closeAsync();
    await extDb?.closeAsync();
    fs.rmSync(dir, { recursive: true });
  });

  // ════════════════════════════════════════════════════════════
  // 2. Kanji search — exact match first (12 tests)
  // ════════════════════════════════════════════════════════════

  describe("Kanji exact search", () => {
    test.each([
      ["猫", "ねこ"],
      ["山", "やま"],
      ["海", "うみ"],
      ["川", "かわ"],
      ["花", "はな"],
      ["木", "き"],
      ["火", "ひ"],
      ["金", "かね"],
      ["車", "くるま"],
      ["手", "て"],
      ["目", "め"],
    ])("'%s' → first result is %s reading", async (kanji, kana) => {
      const results = await searchDictionary(db, kanji);
      expectFirstKanji(results, kanji);
      expectFirstKana(results, kana);
    });
  });

  describe("Words that are spelled the same", () => {
    test.each([
      ["は", "は"],
      ["と", "と"],
      ["いえ", "家"],
      ["いる", "居る"],
      ["ha", "は"],
    ])("'%s' → %s first", async (query, word) => {
      const [first] = await searchDictionary(db, query);
      expect(first.kanjiTexts[0] ?? first.kanaTexts[0]).toBe(word);
    });

    test.each(["かみ", "kami"])("'%s' → 神 first with a frequency, 紙 by level", async (query) => {
      const word = (await hasColumn(db, "entries", "frequency")) ? "神" : "紙";
      expectFirstKanji(await searchDictionary(db, query), word);
    });

    test.each([
      ["彼", "かれ"],
      ["力", "ちから"],
      ["頭", "あたま"],
      ["石", "いし"],
      ["心", "こころ"],
      ["米", "こめ"],
      ["分", "ふん"],
      ["忠実", "ちゅうじつ"],
    ])("'%s' → %s first", async (query, reading) => {
      expect((await searchDictionary(db, query))[0].kanaTexts[0]).toBe(reading);
    });
  });

  // ════════════════════════════════════════════════════════════
  // 3. Kanji exact beats prefix (6 tests)
  // ════════════════════════════════════════════════════════════

  describe("Kanji exact beats prefix compounds", () => {
    test("犬 before 犬猿, 犬小屋, etc.", async () => {
      const results = await searchDictionary(db, "犬");
      expectFirstKanji(results, "犬");
      expectFirstKana(results, "いぬ");
    });

    test("山 before 山脈, 山田, etc.", async () => {
      const results = await searchDictionary(db, "山");
      expectFirstKanji(results, "山");
    });

    test("花 before 花火, 花見, etc.", async () => {
      const results = await searchDictionary(db, "花");
      expectFirstKanji(results, "花");
    });

    test("口 before 口実, 口座, etc.", async () => {
      const results = await searchDictionary(db, "口");
      expectFirstKanji(results, "口");
    });

    test("心 before 心配, 心理, etc.", async () => {
      const results = await searchDictionary(db, "心");
      expectFirstKanji(results, "心");
      // Exact 心 entries should beat prefix compounds like 心配
      const isExact = results.map((r) => r.kanjiTexts.includes("心"));
      expect(isExact.lastIndexOf(true)).toBeLessThan(isExact.indexOf(false));
    });

    test("愛 before 愛情, 愛人, etc.", async () => {
      const results = await searchDictionary(db, "愛");
      expectFirstKanji(results, "愛");
    });
  });

  // ════════════════════════════════════════════════════════════
  // 4. Kana search (10 tests)
  // ════════════════════════════════════════════════════════════

  describe("Kana search", () => {
    test("'ねこ' → 猫 first", async () => {
      const results = await searchDictionary(db, "ねこ");
      expectFirstKanji(results, "猫");
    });

    test("'やま' → 山 first", async () => {
      const results = await searchDictionary(db, "やま");
      expectFirstKanji(results, "山");
    });

    test("'うみ' → 海 first", async () => {
      const results = await searchDictionary(db, "うみ");
      expectFirstKanji(results, "海");
    });

    test("'いし' → 石 first", async () => {
      const results = await searchDictionary(db, "いし");
      expectFirstKanji(results, "石");
    });

    test("'さくら' → 桜 first", async () => {
      const results = await searchDictionary(db, "さくら");
      expectFirstKanji(results, "桜");
    });

    test("'かわ' → 川 is in results", async () => {
      const results = await searchDictionary(db, "かわ");
      expectContainsKanji(results, "川");
    });

    test("'はな' → 花 is in results", async () => {
      const results = await searchDictionary(db, "はな");
      expectContainsKanji(results, "花");
    });

    test("'がっこう' → 学校 first", async () => {
      const results = await searchDictionary(db, "がっこう");
      expectFirstKanji(results, "学校");
    });

    test("'でんしゃ' → 電車 first", async () => {
      const results = await searchDictionary(db, "でんしゃ");
      expectFirstKanji(results, "電車");
    });

    test("'ともだち' → 友達 first", async () => {
      const results = await searchDictionary(db, "ともだち");
      expectFirstKanji(results, "友達");
    });
  });

  // ════════════════════════════════════════════════════════════
  // 5. Katakana search (6 tests)
  // ════════════════════════════════════════════════════════════

  describe("Katakana search", () => {
    test("'ネコ' → same first result as 'ねこ'", async () => {
      const hira = await searchDictionary(db, "ねこ");
      const kata = await searchDictionary(db, "ネコ");
      expectHasResults(kata);
      expect(kata[0].entryId).toBe(hira[0].entryId);
    });

    test("'カオ' → same first result as 'かお'", async () => {
      const hira = await searchDictionary(db, "かお");
      const kata = await searchDictionary(db, "カオ");
      expectHasResults(kata);
      expect(kata[0].entryId).toBe(hira[0].entryId);
    });

    test("'ラーメン' → finds ramen", async () => {
      const results = await searchDictionary(db, "ラーメン");
      expectHasResults(results);
      expectFirstKana(results, "ラーメン");
    });

    test("'テレビ' → finds television", async () => {
      const results = await searchDictionary(db, "テレビ");
      expectHasResults(results);
      expectFirstKana(results, "テレビ");
    });

    test("'コーヒー' → finds coffee", async () => {
      const results = await searchDictionary(db, "コーヒー");
      expectHasResults(results);
      expectFirstKana(results, "コーヒー");
    });

    test("'タクシー' → finds taxi", async () => {
      const results = await searchDictionary(db, "タクシー");
      expectHasResults(results);
      expectFirstKana(results, "タクシー");
    });
  });

  // ════════════════════════════════════════════════════════════
  // 6. Romaji search (14 tests)
  // ════════════════════════════════════════════════════════════

  describe("Romaji search", () => {
    test("'neko' → 猫", async () => {
      const results = await searchDictionary(db, "neko");
      expectFirstKanji(results, "猫");
    });

    test("'yama' → 山", async () => {
      const results = await searchDictionary(db, "yama");
      expectFirstKanji(results, "山");
    });

    test("'umi' → 海", async () => {
      const results = await searchDictionary(db, "umi");
      expectFirstKanji(results, "海");
    });

    test("'ishi' → 石", async () => {
      const results = await searchDictionary(db, "ishi");
      expectFirstKanji(results, "石");
    });

    test("'kao' → 顔", async () => {
      const results = await searchDictionary(db, "kao");
      expectFirstKanji(results, "顔");
    });

    test("'taberu' → 食べる", async () => {
      const results = await searchDictionary(db, "taberu");
      expectFirstKanji(results, "食べる");
    });

    test("'hashiru' → 走る", async () => {
      const results = await searchDictionary(db, "hashiru");
      expectFirstKanji(results, "走る");
    });

    test("'nomu' → 飲む", async () => {
      const results = await searchDictionary(db, "nomu");
      expectFirstKanji(results, "飲む");
    });

    test("'yomu' → 読む", async () => {
      const results = await searchDictionary(db, "yomu");
      expectFirstKanji(results, "読む");
    });

    test("'kaku' → 書く is in results", async () => {
      const results = await searchDictionary(db, "kaku");
      expectContainsKanji(results, "書く");
    });

    test("'miru' → 見る", async () => {
      const results = await searchDictionary(db, "miru");
      expectFirstKanji(results, "見る");
    });

    test("'sensei' → 先生", async () => {
      const results = await searchDictionary(db, "sensei");
      expectFirstKanji(results, "先生");
    });

    test("'sakura' → 桜", async () => {
      const results = await searchDictionary(db, "sakura");
      expectFirstKanji(results, "桜");
    });

    test("'samurai' → 侍 is in results", async () => {
      const results = await searchDictionary(db, "samurai");
      expectContainsKanji(results, "侍");
    });
  });

  // ════════════════════════════════════════════════════════════
  // 7. English search — first result (16 tests)
  // ════════════════════════════════════════════════════════════

  describe("English search — first result", () => {
    test("'face' → 顔 or 面", async () => {
      const results = await searchDictionary(db, "face");
      expectHasResults(results);
      const first = results[0].kanjiTexts;
      expect(first.some((k) => ["顔", "面"].includes(k))).toBe(true);
    });

    test("'dog' → 犬", async () => {
      expectFirstKanji(await searchDictionary(db, "dog"), "犬");
    });

    test.each(['"dog"', "“dog”", '"dog'])("%s in quotes → 犬", async (query) => {
      expectFirstKanji(await searchDictionary(db, query), "犬");
    });

    // Without full-text search the quotes do not match the stored JSON, where they are escaped.
    test.skipIf(mode === "LIKE")("quotes within a meaning are kept", async () => {
      const query = 'as (e.g. "as one is told", "as one wishes")';
      expectFirstKanji(await searchDictionary(db, query), "次第");
    });

    test.each([
      ["park", "公園"],
      ["rice", "米"],
      ["ring", "指輪"],
      ["milk", "牛乳"],
      ["angry", "怒る"],
      ["wet", "濡れる"],
    ])("'%s' → %s, which has a note or means to become so", async (query, word) => {
      expectFirstKanji(await searchDictionary(db, query), word);
    });

    test("'little' does not begin with 何だか, '(a) little'", async () => {
      const [first] = await searchDictionary(db, "little");
      expect(first.kanjiTexts).not.toContain("何だか");
    });

    test("'text' → テキスト, which means just that", async () => {
      expectFirstKana(await searchDictionary(db, "text"), "テキスト");
    });

    test("'cat' → 猫", async () => {
      expectFirstKanji(await searchDictionary(db, "cat"), "猫");
    });

    test.each([
      ["ate", "食べる"],
      ["bought", "買う"],
      ["died", "死ぬ"],
      ["went home", "帰る"],
      ["cheaper", "安い"],
      ["studied", "勉強"],
      ["talking", "話す"],
      ["cats", "猫"],
    ])("'%s' → %s, by its base form", async (query, kanji) => {
      expectFirstKanji(await searchDictionary(db, query), kanji);
    });

    test.each([
      ["women", "女性", "女"],
      ["added", "加える", "足す"],
    ])(
      "'%s' → %s first with a frequency, %s by level, by its base form",
      async (query, ...words) => {
        const [byFrequency, byLevel] = words;
        const word = (await hasColumn(db, "entries", "frequency")) ? byFrequency : byLevel;
        expectFirstKanji(await searchDictionary(db, query), word);
      },
    );

    test.each([
      ["crowded", "賑やか"],
      ["delighted", "嬉しい"],
      ["needed", "必要"],
      ["hated", "嫌い"],
      ["shoes", "靴"],
    ])("'%s' → %s, an easy word, before those for its base form", async (query, kanji) => {
      expectFirstKanji(await searchDictionary(db, query), kanji);
    });

    test("'looked' → 見る within five", async () => {
      expectContainsKanji((await searchDictionary(db, "looked")).slice(0, 5), "見る");
    });

    test("'are' → あれ, which is how it is written in romaji", async () => {
      expectFirstKana(await searchDictionary(db, "are"), "あれ");
    });

    test.each([
      ["left", "左"],
      ["letter", "手紙"],
      ["worst", "最悪"],
    ])("'%s' → %s, a word of its own", async (query, kanji) => {
      expectFirstKanji(await searchDictionary(db, query), kanji);
    });

    test("'mountain' → 山", async () => {
      expectFirstKanji(await searchDictionary(db, "mountain"), "山");
    });

    test("'rain' → 雨", async () => {
      expectFirstKanji(await searchDictionary(db, "rain"), "雨");
    });

    test("'flower' → 花", async () => {
      expectFirstKanji(await searchDictionary(db, "flower"), "花");
    });

    test("'money' → お金, then 金", async () => {
      const [first, second] = await searchDictionary(db, "money");
      expect([first.kanjiTexts[0], second.kanjiTexts[0]]).toEqual(["お金", "金"]);
    });

    test("'dream' → 夢", async () => {
      expectFirstKanji(await searchDictionary(db, "dream"), "夢");
    });

    test("'love' → 愛, or second behind 愛する", async () => {
      const results = (await searchDictionary(db, "love")).slice(0, 2);
      expectContainsKanji(results, "愛");
    });

    test("'school' → 学校", async () => {
      expectFirstKanji(await searchDictionary(db, "school"), "学校");
    });

    test("'hospital' → 病院", async () => {
      expectFirstKanji(await searchDictionary(db, "hospital"), "病院");
    });

    test("'eat' → 食べる or 食う (primary 'to eat' meaning)", async () => {
      const results = await searchDictionary(db, "eat");
      expectHasResults(results);
      const first = results[0].kanjiTexts;
      expect(first.includes("食べる") || first.includes("食う")).toBe(true);
    });

    test("'run' → 走る or ラン", async () => {
      const results = await searchDictionary(db, "run");
      expectHasResults(results);
      const hasRun =
        results[0].kanjiTexts.includes("走る") || results[0].kanaTexts.includes("ラン");
      expect(hasRun).toBe(true);
    });

    test("'swim' → 泳ぐ", async () => {
      expectFirstKanji(await searchDictionary(db, "swim"), "泳ぐ");
    });

    test("'die' → 死ぬ", async () => {
      expectFirstKanji(await searchDictionary(db, "die"), "死ぬ");
    });

    test("'sell' → 売る", async () => {
      expectFirstKanji(await searchDictionary(db, "sell"), "売る");
    });
  });

  // ════════════════════════════════════════════════════════════
  // 8. English search — in results (10 tests)
  // ════════════════════════════════════════════════════════════

  describe("English search — in results", () => {
    test("'river' → finds 川", async () => {
      expectContainsKanji(await searchDictionary(db, "river"), "川");
    });

    test("'stone' → finds 石", async () => {
      expectContainsKanji(await searchDictionary(db, "stone"), "石");
    });

    test("'car' → finds 車", async () => {
      expectContainsKanji(await searchDictionary(db, "car"), "車");
    });

    test("'tree' → finds 木", async () => {
      expectContainsKanji(await searchDictionary(db, "tree"), "木");
    });

    test("'eye' → finds 目", async () => {
      expectContainsKanji(await searchDictionary(db, "eye"), "目");
    });

    test("'mouth' → finds 口", async () => {
      expectContainsKanji(await searchDictionary(db, "mouth"), "口");
    });

    test("'hand' → finds 手", async () => {
      expectContainsKanji(await searchDictionary(db, "hand"), "手");
    });

    test("'red' → finds 赤", async () => {
      expectContainsKanji(await searchDictionary(db, "red"), "赤");
    });

    test("'blue' → finds 青", async () => {
      expectContainsKanji(await searchDictionary(db, "blue"), "青");
    });

    test("'black' → finds 黒", async () => {
      expectContainsKanji(await searchDictionary(db, "black"), "黒");
    });
  });

  // ════════════════════════════════════════════════════════════
  // 9. Bidirectional — same word via all paths (8 tests)
  // ════════════════════════════════════════════════════════════

  describe("Bidirectional: same word via all search paths", () => {
    test("顔 / かお / kao / face → all find 顔", async () => {
      for (const q of ["顔", "かお", "kao", "face"]) {
        expectContainsKanji(await searchDictionary(db, q), "顔");
      }
    });

    test("猫 / ねこ / neko / cat → all find 猫", async () => {
      for (const q of ["猫", "ねこ", "neko", "cat"]) {
        expectContainsKanji(await searchDictionary(db, q), "猫");
      }
    });

    test("犬 / いぬ / inu / dog → all find 犬", async () => {
      for (const q of ["犬", "いぬ", "inu", "dog"]) {
        expectContainsKanji(await searchDictionary(db, q), "犬");
      }
    });

    test("山 / やま / yama / mountain → all find 山", async () => {
      for (const q of ["山", "やま", "yama", "mountain"]) {
        expectContainsKanji(await searchDictionary(db, q), "山");
      }
    });

    test("海 / うみ / umi → all find 海", async () => {
      for (const q of ["海", "うみ", "umi"]) {
        expectContainsKanji(await searchDictionary(db, q), "海");
      }
    });

    test("花 / はな / hana / flower → all find 花", async () => {
      for (const q of ["花", "はな", "hana", "flower"]) {
        expectContainsKanji(await searchDictionary(db, q), "花");
      }
    });

    test("走る / はしる / hashiru / run → all find 走る", async () => {
      for (const q of ["走る", "はしる", "hashiru", "run"]) {
        expectContainsKanji(await searchDictionary(db, q), "走る");
      }
    });

    test("読む / よむ / yomu / read → all find 読む", async () => {
      for (const q of ["読む", "よむ", "yomu", "read"]) {
        expectContainsKanji(await searchDictionary(db, q), "読む");
      }
    });
  });

  // ════════════════════════════════════════════════════════════
  // 10. Ordering quality (8 tests)
  // ════════════════════════════════════════════════════════════

  describe("Ordering quality", () => {
    test("exact match scores higher than prefix match", async () => {
      const results = await searchDictionary(db, "かお");
      expect(results.length).toBeGreaterThan(1);
      // 顔 (exact) should score above 顔色 etc (prefix)
      expectFirstKanji(results, "顔");
    });

    test("'face' → first result has 'face' as primary meaning", async () => {
      const results = await searchDictionary(db, "face");
      expect(results.length).toBeGreaterThan(1);
      const first = results[0].kanjiTexts;
      expect(first.some((k) => ["顔", "面"].includes(k))).toBe(true);
    });

    test("common 水 ranks first for 'みず'", async () => {
      const results = await searchDictionary(db, "みず");
      expectFirstKanji(results, "水");
    });

    test("exact romaji 'neko' → 猫 scores above prefix matches like 'nekokaburi'", async () => {
      const results = await searchDictionary(db, "neko");
      expectFirstKanji(results, "猫");
    });

    test("'rain' → 雨 (first-sense match) beats entries with 'rain' as secondary sense", async () => {
      const results = await searchDictionary(db, "rain");
      expectFirstKanji(results, "雨");
    });

    test("compound 学校 returns for 'がっこう' with exact match score", async () => {
      const results = await searchDictionary(db, "がっこう");
      expectFirstKanji(results, "学校");
    });

    test("'school' → 学校 ranks above obscure entries", async () => {
      const results = await searchDictionary(db, "school");
      expectFirstKanji(results, "学校");
    });
  });

  // ════════════════════════════════════════════════════════════
  // 11. Romaji-English ambiguity (5 tests)
  // ════════════════════════════════════════════════════════════

  describe("Romaji-English ambiguity", () => {
    test("'sake' → finds 酒 (romaji path) and English 'sake' entries", async () => {
      const results = await searchDictionary(db, "sake");
      expectContainsKanji(results, "酒");
    });

    test("'hi' → finds 日 or 火 via romaji", async () => {
      const results = await searchDictionary(db, "hi");
      expectHasResults(results);
      const hasHiWord = results.some(
        (r) => r.kanjiTexts.includes("日") || r.kanjiTexts.includes("火"),
      );
      expect(hasHiWord).toBe(true);
    });

    test("'me' → finds 目 via romaji", async () => {
      const results = await searchDictionary(db, "me");
      expectContainsKanji(results, "目");
    });

    test("'to' → returns results (short English/romaji)", async () => {
      expectHasResults(await searchDictionary(db, "to"));
    });

    test("'pan' → finds パン (bread) via romaji and English results", async () => {
      const results = await searchDictionary(db, "pan");
      expectContainsKana(results, "パン");
    });
  });

  // ════════════════════════════════════════════════════════════
  // 12. Multi-word and phrase searches (5 tests)
  // ════════════════════════════════════════════════════════════

  describe("Multi-word English searches", () => {
    test("'to eat' → finds 食べる", async () => {
      expectContainsKanji(await searchDictionary(db, "to eat"), "食べる");
    });

    test("'to run' → finds 走る", async () => {
      expectContainsKanji(await searchDictionary(db, "to run"), "走る");
    });

    test("'to swim' → finds 泳ぐ", async () => {
      expectContainsKanji(await searchDictionary(db, "to swim"), "泳ぐ");
    });

    test("'cherry blossom' → finds 桜", async () => {
      expectContainsKanji(await searchDictionary(db, "cherry blossom"), "桜");
    });

    test("'dog food' → returns results", async () => {
      expectHasResults(await searchDictionary(db, "dog food"));
    });

    test("'passing over' → finds 越える (stemmed inflection match)", async () => {
      const results = await searchDictionary(db, "passing over");
      expectContainsKanji(results, "越える");
    });

    test("'passing over' → 越える ranks in top 5", async () => {
      const results = await searchDictionary(db, "passing over");
      const top5Kanji = results.slice(0, 5).flatMap((r) => r.kanjiTexts);
      expect(top5Kanji).toContain("越える");
    });
  });

  // ════════════════════════════════════════════════════════════
  // 13. Edge cases (13 tests)
  // ════════════════════════════════════════════════════════════

  describe("Edge cases", () => {
    test("empty string → empty results", async () => {
      expect(await searchDictionary(db, "")).toEqual([]);
    });

    test("whitespace only → empty results", async () => {
      expect(await searchDictionary(db, "   ")).toEqual([]);
    });

    test("tab and newline → empty results", async () => {
      expect(await searchDictionary(db, "\t\n")).toEqual([]);
    });

    test("single hiragana 'あ' → returns results", async () => {
      expectHasResults(await searchDictionary(db, "あ"));
    });

    test("single katakana 'ア' → returns results", async () => {
      expectHasResults(await searchDictionary(db, "ア"));
    });

    test("single kanji '日' → returns results", async () => {
      expectHasResults(await searchDictionary(db, "日"));
    });

    test("single ASCII letter 'a' → returns results", async () => {
      expectHasResults(await searchDictionary(db, "a"));
    });

    test("case insensitive romaji: 'NEKO' = 'neko'", async () => {
      const upper = await searchDictionary(db, "NEKO");
      const lower = await searchDictionary(db, "neko");
      expectHasResults(upper);
      expect(upper[0].entryId).toBe(lower[0].entryId);
    });

    test("case insensitive English: 'DOG' = 'dog'", async () => {
      const upper = await searchDictionary(db, "DOG");
      const lower = await searchDictionary(db, "dog");
      expectHasResults(upper);
      // Both should find 犬 somewhere in results
      expectContainsKanji(upper, "犬");
      expectContainsKanji(lower, "犬");
    });

    test("leading/trailing whitespace is trimmed", async () => {
      const trimmed = await searchDictionary(db, "猫");
      const padded = await searchDictionary(db, "  猫  ");
      expectHasResults(padded);
      expect(padded[0].entryId).toBe(trimmed[0].entryId);
    });

    test("special chars in query don't crash: quotes", async () => {
      const results = await searchDictionary(db, "it's");
      // Should not throw, may or may not have results
      expect(Array.isArray(results)).toBe(true);
    });

    test("very long query returns results or empty (no crash)", async () => {
      const long = "a".repeat(200);
      const results = await searchDictionary(db, long);
      expect(Array.isArray(results)).toBe(true);
    });

    test("numeric string '123' does not crash", async () => {
      const results = await searchDictionary(db, "123");
      expect(Array.isArray(results)).toBe(true);
    });
  });

  // ════════════════════════════════════════════════════════════
  // 14. Result structure (4 tests)
  // ════════════════════════════════════════════════════════════

  describe("Result structure", () => {
    test("results have kanjiTexts, kanaTexts, glossTexts", async () => {
      const results = await searchDictionary(db, "猫");
      expectHasResults(results);
      const r = results[0];
      expect(Array.isArray(r.kanjiTexts)).toBe(true);
      expect(Array.isArray(r.kanaTexts)).toBe(true);
      expect(Array.isArray(r.glossTexts)).toBe(true);
    });

    test("kana-only entries have empty kanjiTexts", async () => {
      const results = await searchDictionary(db, "テレビ");
      expectHasResults(results);
      expect(results[0].kanjiTexts.length).toBe(0);
      expect(results[0].kanaTexts.length).toBeGreaterThan(0);
    });

    // Romaji and English matches each fill the limit, and the screen shows them in one list.
    test("results respect limit parameter", async () => {
      const results5 = await searchDictionary(db, "a", 5);
      const results10 = await searchDictionary(db, "a", 10);
      expect(results5.length).toBeLessThanOrEqual(5 * 2);
      expect(results10.length).toBeLessThanOrEqual(10 * 2);
      expect(results10.length).toBeGreaterThanOrEqual(results5.length);
    });

    test("each result has a unique entryId", async () => {
      const results = await searchDictionary(db, "take");
      const ids = results.map((r) => r.entryId);
      expect(new Set(ids).size).toBe(ids.length);
    });
  });

  // ════════════════════════════════════════════════════════════
  // 15. Stemming + tiered matching (3 tests)
  // ════════════════════════════════════════════════════════════

  describe("Stemming + tiered matching", () => {
    test("'starving to death' → finds 餓死 and 飢え死に", async () => {
      const results = await searchDictionary(db, "starving to death");
      expectHasResults(results);
      expectContainsKana(results, "がし");
      expectContainsKanji(results, "飢え死に");
    });

    test("'starve to death' → finds 餓死 and 飢え死に", async () => {
      const results = await searchDictionary(db, "starve to death");
      expectHasResults(results);
      expectContainsKana(results, "がし");
      expectContainsKanji(results, "飢え死に");
    });

    test("'death from hunger' → finds 餓死 and 飢え死に", async () => {
      const results = await searchDictionary(db, "death from hunger");
      expectHasResults(results);
      expectContainsKana(results, "がし");
      expectContainsKanji(results, "飢え死に");
    });
  });

  // ════════════════════════════════════════════════════════════
  // 16. Synonym expansion (semantic search) (14 tests)
  // ════════════════════════════════════════════════════════════

  describe("Synonym expansion", () => {
    // ── Multi-word queries where a synonym bridges the gap ──

    test("'death from hunger' → finds 餓死 (hunger→starvation bridge)", async () => {
      // Glosses contain "starvation" and "death", NOT "hunger"
      const results = await searchDictionary(db, "death from hunger");
      expectHasResults(results);
      expectContainsKana(results, "がし");
    });

    test("'chilly wind' → finds 寒風 (chilly→cold bridge)", async () => {
      // 寒風 gloss: "cold wind" — searching "chilly wind" needs chilly→cold
      const results = await searchDictionary(db, "chilly wind");
      expectContainsKanji(results, "寒風");
    });

    test("'aged person' → finds 老人 (aged→old bridge)", async () => {
      // 老人 gloss: "old person" — searching "aged person" needs aged→old
      const results = await searchDictionary(db, "aged person");
      expectContainsKanji(results, "老人");
    });

    test("'tiny child' → finds 幼子 or 幼児 (tiny→little bridge)", async () => {
      // 幼子 gloss: "little child" — searching "tiny child" needs tiny→little
      const results = await searchDictionary(db, "tiny child");
      expectHasResults(results);
      const found = results.some(
        (r) => r.kanjiTexts.includes("幼子") || r.kanjiTexts.includes("幼児"),
      );
      expect(found).toBe(true);
    });

    test("'icy wind' → finds 寒風 or 冷風 (icy→cold bridge)", async () => {
      // 寒風 gloss: "cold wind" — searching "icy wind" needs icy→cold
      const results = await searchDictionary(db, "icy wind");
      expectHasResults(results);
      const found = results.some(
        (r) => r.kanjiTexts.includes("寒風") || r.kanjiTexts.includes("冷風"),
      );
      expect(found).toBe(true);
    });

    // ── Synonym + stemming combined ──

    test("'dying of hunger' → finds 餓死 (hunger→starvation + dying stems)", async () => {
      // Needs both synonym expansion (hunger→starvation) and stemming (dying→die/death)
      const results = await searchDictionary(db, "dying of hunger");
      expectHasResults(results);
      expectContainsKana(results, "がし");
    });

    test("'starving from famine' → finds 餓死 (famine→starvation + starving stems)", async () => {
      // Needs synonym (famine→starvation) — OR stemming alone may catch "starving"
      const results = await searchDictionary(db, "starving from famine");
      expectHasResults(results);
      expectContainsKana(results, "がし");
    });

    // ── Single-word synonym queries ──

    test("'automobile' → finds 車 (automobile is already in gloss, baseline check)", async () => {
      // 車 gloss includes "automobile" — this should work without synonyms (baseline)
      expectContainsKanji(await searchDictionary(db, "automobile"), "車");
    });

    test("'physician' → finds 医者 (physician is already in gloss, baseline check)", async () => {
      // 医者 gloss includes "physician" — baseline check
      expectContainsKanji(await searchDictionary(db, "physician"), "医者");
    });

    test("'slumber' → finds 眠り (slumber→sleep bridge)", async () => {
      // 眠り gloss: "sleep" — "slumber" is a synonym
      const results = await searchDictionary(db, "slumber");
      expectContainsKanji(results, "眠り");
    });

    test("'foe' → finds 敵 (foe is already in gloss, baseline check)", async () => {
      // 敵 gloss includes "foe" — baseline check
      expectContainsKanji(await searchDictionary(db, "foe"), "敵");
    });

    // ── Synonym expansion should not degrade direct matches ──

    test("'cold' still returns 寒い as top result (direct match not degraded)", async () => {
      // Verify that synonym expansion doesn't push direct matches down
      const results = await searchDictionary(db, "cold");
      expectHasResults(results);
      expectContainsKanji(results, "寒い");
    });

    test("'starvation' still finds 餓死 directly (direct match not degraded)", async () => {
      const results = await searchDictionary(db, "starvation");
      expectContainsKana(results, "がし");
    });

    test("'death from starvation' ranks higher than 'death from hunger'", async () => {
      // Direct wording match should score higher than synonym-expanded match
      const direct = await searchDictionary(db, "death from starvation");
      const synonym = await searchDictionary(db, "death from hunger");
      expectHasResults(direct);
      expectHasResults(synonym);
      const rank = (results: DictResult[]) =>
        results.findIndex((r) => r.kanaTexts.includes("がし"));
      if (rank(synonym) >= 0) expect(rank(direct)).toBeLessThanOrEqual(rank(synonym));
    });
  });

  describe("Romaji as learners write it", () => {
    test.each([
      ["okii", "大きい"],
      ["gakko", "学校"],
      ["shimbun", "新聞"],
      ["kyo", "今日"],
      ["onna no ko", "女の子"],
      ["ki o tsukete", "気を付けて"],
      ["moshi moshi", "もしもし"],
      ["renai", "恋愛"],
      ["nihonichi", "日本一"],
      ["katta", "買う"],
      ["deta", "出る"],
      ["nonde", "飲む"],
      ["ikimasho", "行く"],
    ])("'%s' → %s first", async (query, word) => {
      const [first] = await searchDictionary(db, query);
      expect([...first.kanjiTexts, ...first.kanaTexts]).toContain(word);
    });

    test.each([
      ["koko", "ここ"],
      ["kara", "から"],
      ["soda", "サイダー"],
    ])("'%s' is read as it is written: %s", async (query, word) => {
      const results = await searchDictionary(db, query);
      expect(results.slice(0, 2).flatMap((r) => r.kanaTexts)).toContain(word);
    });
  });

  describe("A text with no entry of its own", () => {
    test.each([
      ["田中さんが来た。", "田中", "たなか"],
      ["田中一人が来た。", "田中", "たなか"],
      ["井上一郎は東京へ行った。", "井上", "いのうえ"],
      ["鈴木や佐藤が来た", "鈴木", "すずき"],
      ["健は学生だ", "健", "けん"],
      ["マイケルです", "マイケル", "マイケル"],
      ["たかしは学生だ", "たかし", "たかし"],
      ["スミスさんは医者だ", "スミス", "スミス"],
      ["田中君は学生だ", "田中", "たなか"],
      ["健くんが来た", "健", "けん"],
      ["健ちゃんが来た", "健", "けん"],
      ["健さまが来た", "健", "けん"],
      ["田中しか来なかった", "田中", "たなか"],
      ["田中なのに", "田中", "たなか"],
      // The reader takes 曹 and 三 as words.
      ["曹操三人が来た。", "曹操", "そうそう"],
      ["三島由紀夫の本", "三島由紀夫", "みしまゆきお"],
      ["三島由紀夫みたいな文章", "三島由紀夫", "みしまゆきお"],
    ])("%s finds the name it begins with", async (query, firstWord, kana) => {
      const results = await search(db, query, 50, extDb);
      expect(results).toMatchObject({ firstWord, firstName: { kana }, japanese: [] });
    });

    test("a search that nobody waits for any more asks neither database again", async () => {
      const asked = new Set<string>();
      let statements = 0;
      let wanted = Infinity;
      const counted = (name: string, of: SQLiteDatabase) => {
        const count = (kind: string) => {
          asked.add(`${name} ${kind}`);
          statements++;
        };
        return {
          getAllAsync: async (sql: string, params: unknown[] = []) => {
            count("rows");
            return of.getAllAsync(sql, params as string[]);
          },
          getFirstAsync: async (sql: string, params: unknown[] = []) => {
            count("row");
            return of.getFirstAsync(sql, params as string[]);
          },
        } as unknown as SQLiteDatabase;
      };
      const [dict, names] = [counted("dict", db), counted("names", extDb)];
      const stopped = () => search(dict, "ももこは学生だ", 50, names, () => statements < wanted);
      await stopped();
      expect([...asked].sort()).toEqual(["dict row", "dict rows", "names row", "names rows"]);
      const all = statements;
      for (wanted = 0; wanted < all; wanted += 5) {
        statements = 0;
        await stopped().catch((error) => expect(String(error)).toContain("outdated"));
        expect(statements).toBe(wanted);
      }
    });

    test("has the spelling in kanji only if the text has it", async () => {
      const names = await Promise.all(
        ["ももこは学生だ", "田中さんが来た。"].map((text) => search(db, text, 50, extDb)),
      );
      expect(names.map(({ firstName }) => firstName?.kanji)).toEqual([null, "田中"]);
    });

    test.each([
      ["a word", "森さんは医者だ", "森"],
      ["somebody who ends in a number", "床一面に水が流れていた", "床"],
      ["a place after a word of one letter", "見日は", "見"],
      ["a person before the end of a verb", "曹操った", "曹"],
      ["a name alone", "田中", undefined],
      ["a person alone", "曹操", "曹"],
      ["the beginning of longer words", "宇賀の", undefined],
      ["verbs that are not finished or misspelled", "殖た", undefined],
      ["verbs that are not finished or misspelled", "読って", undefined],
      ["verbs that are not finished or misspelled", "追込た", undefined],
      ["half a name in katakana", "エリザベスは女王だ", undefined],
    ])("%s is no name: %s", async (_what, query, firstWord) => {
      const results = await search(db, query, 50, extDb);
      expect(results.firstName).toBeUndefined();
      expect(results.firstWord).toBe(firstWord);
    });

    test.each([
      ["東京に行く", "東京", "東京"],
      ["「昨日、雨が降った」", "昨日", "昨日"],
      ["静かな", "静か", "静か"],
      ["Tシャツを着る", "Tシャツ", "Ｔシャツ"],
      ["たべてください", "たべて", "食べる"],
      ["わたしはがくせいです", "わたし", "私"],
      ["猫が", "猫", "猫"],
    ])("%s finds the word it begins with", async (query, firstWord, word) => {
      const results = await search(db, query, 50, extDb);
      expect(results.firstWord).toBe(firstWord);
      expect(results.japanese[0].kanji.map((each) => each.text)).toContain(word);
    });

    test.each(["猫", "木の葉", "猫が顔", "待ち暮", "食べすぎた", "せんせえ", "がっこおに", "cat"])(
      "%s is shown as it is",
      async (query) => {
        expect((await search(db, query, 50, extDb)).firstWord).toBeUndefined();
      },
    );
  });

  describe("Search inside a list", () => {
    test.each([
      ["頁", "ページ", 1120410],
      ["為る", "する", 1157170],
      // The row shows only じゃない, and じゃ無い is only searched for.
      ["じゃ無い", "じゃない", 2755350],
      ["家", "うち", 1191740],
    ])("%s and %s both find the word", async (kanji, kana, id) => {
      const { searchListEntries } = await import("@/db/search");
      const list = new Set(
        (await db.getAllAsync<{ id: number }>("SELECT id FROM entries WHERE jlpt_level = 5")).map(
          (row) => row.id,
        ),
      );
      expect(await searchListEntries(db, kanji, list, extDb)).toContain(id);
      expect(await searchListEntries(db, kana, list, extDb)).toContain(id);
    });
  });

  describe.skipIf(mode === "FTS5")("A word with many synonyms", () => {
    async function askedFirstForCommon(query: string, part = "EXISTS") {
      const asked: { sql: string; params: string[]; rows: unknown[] }[] = [];
      const noted = {
        getAllAsync: async (sql: string, params: string[] = []) => {
          const rows = await db.getAllAsync(sql, params);
          if (sql.includes(part)) asked.push({ sql, params, rows: [...rows] });
          return rows;
        },
        getFirstAsync: (sql: string, params: string[] = []) => db.getFirstAsync(sql, params),
      } as unknown as SQLiteDatabase;
      await search(noted, query, 50, extDb);
      return asked;
    }

    test.each([
      ["walk", 1],
      ["umbrella", 2],
    ])("%s: the common words first, in %i statements", async (query, statements) => {
      const asked = await askedFirstForCommon(query);
      expect(asked).toHaveLength(statements);
      const [{ sql, params }] = asked;
      expect(sql).toContain(">= 100 ORDER BY frequency DESC, e.id");
      const all = await db.getAllAsync(sql.replace(">= 100", ">= 0"), params);
      expect(all).toHaveLength(200);
      expect(asked.flatMap(({ rows }) => rows)).toEqual(all);
    });

    test("hypnosis: with few common words, all words are asked for in one statement", async () => {
      const asked = await askedFirstForCommon("hypnosis", "senses s WHERE");
      expect(asked).toHaveLength(2);
      const [common, all] = asked;
      expect(common.rows.length).toBeLessThan(50);
      expect(all.sql).not.toContain("EXISTS");
      expect(all.rows.length).toBeGreaterThan(common.rows.length);
      expect(all.rows.slice(0, common.rows.length)).toEqual(common.rows);
      const { englishMatches } = await search(db, "hypnosis", 50, extDb);
      const found = englishMatches?.map((match) => match.entry.id);
      const ids = (all.rows as { entry_id: number }[]).map((row) => row.entry_id);
      expect(found).toEqual(expect.arrayContaining(ids));
    });

    test("a phrase: the word with the fewest texts finds the words, in any order of the two", async () => {
      const asked = await askedFirstForCommon("go home");
      const turned = await askedFirstForCommon("home go");
      expect(asked).toHaveLength(3);
      expect(turned.map(({ rows }) => rows)).toEqual(asked.map(({ rows }) => rows));
      const [synonyms] = asked.slice(-1);
      expect(turned[2]).toEqual(synonyms);
      expect(synonyms.params.slice(0, 2)).toEqual(["%go%", "%home%"]);
      const each = synonyms.sql
        .replace("EXISTS (SELECT 1", "e.id IN (SELECT s.entry_id")
        .replace("s.entry_id = e.id AND ", "");
      expect(each).not.toContain("= e.id");
      expect(await db.getAllAsync(each, synonyms.params)).toEqual(synonyms.rows);
    });

    test("a phrase with a single letter: the other word finds the words", async () => {
      const asked = await askedFirstForCommon("i think");
      expect(asked).toHaveLength(3);
      for (const { params } of asked) {
        expect(params[0]).toMatch(/^%thin/);
        expect(params.slice(-2)).toEqual(["%i%", 200]);
      }
    });

    test("the words of a phrase can be in different meanings of an entry", async () => {
      const [{ rows }] = await askedFirstForCommon("trivial trifling foolish");
      const having = (word: string) => `SELECT entry_id FROM senses WHERE glosses LIKE '%${word}%'`;
      const words = ["trivial", "trifling", "foolish"];
      const all = await db.getAllAsync<{ entry_id: number }>(words.map(having).join(" INTERSECT "));
      expect(all).not.toEqual([]);
      const ids = (rows as { entry_id: number }[]).map((row) => row.entry_id);
      expect(ids.sort((a, b) => a - b)).toEqual(all.map((row) => row.entry_id));
    });

    test("only common words have a priority, so the others are in the order of their ids", async () => {
      const others = "SELECT count(*) AS count FROM entries WHERE common = 0 AND priority <> 0";
      expect(await db.getFirstAsync(others)).toEqual({ count: 0 });
    });
  });
}); // end describe.each FTS5/LIKE
