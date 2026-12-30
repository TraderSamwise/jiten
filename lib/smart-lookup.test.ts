/**
 * Reader lookup integration tests against real dictionary.db
 *
 * These tests verify the full pipeline: text → substrings → deinflection →
 * dictionary search → ranked results. Uses better-sqlite3 to query the
 * actual dictionary database (same as scripts/search.test.ts).
 *
 * These simulate what happens when a user taps on text in the reader, and they
 * run against packages/japanese-reader — the code the app actually ships. The
 * file is named for lib/smart-lookup.ts, which moved into that package.
 */

import { describe, test, expect, beforeAll, afterAll } from "vitest";
import Database from "better-sqlite3";
import * as path from "path";
import type { SQLiteDatabase } from "expo-sqlite";
import {
  autoLookupWithOffset,
  selectionLookup,
  smartLookupWithOffset,
} from "../packages/japanese-reader/src/lookup";
import type { LookupResult } from "../packages/japanese-reader/src/types";
import { hasBothDbs } from "../test/dictionary-db";

const DB_PATH = path.resolve(__dirname, "..", "assets", "dictionary.db");
const EXT_DB_PATH = path.resolve(__dirname, "..", "assets", "dictionary-extended.db");

// Every suite here queries the built dictionaries, which a fresh checkout and CI
// do not have. Skipping is honest; failing would claim the code is broken.
const describeWithDb = hasBothDbs ? describe : describe.skip;

// ─── What an answer says, in short ───

interface AnswerEntry {
  entryId: number;
  kanjiTexts: string[];
  kanaTexts: string[];
  glossTexts: string[];
}

interface Answer {
  matchedText: string;
  reasons: string[];
  results: AnswerEntry[];
}

let db: Database.Database;
let extDb: Database.Database;
let dictDbAsync: SQLiteDatabase;
let extendedDbAsync: SQLiteDatabase;

beforeAll(() => {
  db = new Database(DB_PATH, { readonly: true });
  extDb = new Database(EXT_DB_PATH, { readonly: true });
  dictDbAsync = wrapBetterSqlite(db);
  extendedDbAsync = wrapBetterSqlite(extDb);
});

afterAll(() => {
  db.close();
  extDb.close();
});

function wrapBetterSqlite(db: Database.Database): SQLiteDatabase {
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

function toAnswer({ matchedText, deinflectReasons, entries }: LookupResult): Answer {
  return {
    matchedText,
    reasons: deinflectReasons,
    results: entries.map((entry) => ({
      entryId: entry.id,
      kanjiTexts: entry.kanji.map(({ text }) => text),
      kanaTexts: entry.kana.map(({ text }) => text),
      glossTexts: entry.senses.flatMap(({ glosses }) => glosses.map(({ text }) => text)),
    })),
  };
}

/** What the reader answers for a tap. */
async function tap(text: string, tapOffset = 0): Promise<Answer[]> {
  const results = await smartLookupWithOffset(text, tapOffset, dictDbAsync, extendedDbAsync);
  return results.map(toAnswer);
}

/** What the reader answers for a drag. */
async function drag(text: string, context: { prefix?: string; suffix?: string } = {}) {
  const answers: Answer[] = [];
  await selectionLookup(text, dictDbAsync, (result) => answers.push(toAnswer(result)), {
    ...context,
    extendedDb: extendedDbAsync,
  });
  return answers;
}

// Helper: check if any hit contains a specific kanji or kana in its results
function hitsContainWord(hits: Answer[], word: string): boolean {
  return hits.some((h) =>
    h.results.some((r) => r.kanjiTexts.includes(word) || r.kanaTexts.includes(word)),
  );
}

function hitsContainGloss(hits: Answer[], substring: string): boolean {
  return hits.some((h) =>
    h.results.some((r) =>
      r.glossTexts.some((g) => g.toLowerCase().includes(substring.toLowerCase())),
    ),
  );
}

// ═══════════════════════════════════════════════════════════════════
// 1. BASIC WORD LOOKUP — tapping on a dictionary-form word
// ═══════════════════════════════════════════════════════════════════

describeWithDb("Basic word lookup (dictionary form)", () => {
  test("猫 — finds 'cat'", async () => {
    const hits = await tap("猫です");
    expect(hitsContainWord(hits, "猫")).toBe(true);
    expect(hitsContainGloss(hits, "cat")).toBe(true);
  });

  test("食べる — finds 'to eat'", async () => {
    const hits = await tap("食べる");
    expect(hitsContainWord(hits, "食べる")).toBe(true);
    expect(hitsContainGloss(hits, "eat")).toBe(true);
  });

  test("運河 — finds 'canal'", async () => {
    const hits = await tap("運河の近く");
    expect(hitsContainWord(hits, "運河")).toBe(true);
    expect(hitsContainGloss(hits, "canal")).toBe(true);
  });

  test("美しい — finds 'beautiful'", async () => {
    const hits = await tap("美しい花");
    expect(hitsContainWord(hits, "美しい")).toBe(true);
    expect(hitsContainGloss(hits, "beautiful")).toBe(true);
  });

  test("学校 — finds 'school'", async () => {
    const hits = await tap("学校に行く");
    expect(hitsContainWord(hits, "学校")).toBe(true);
    expect(hitsContainGloss(hits, "school")).toBe(true);
  });
});

// ═══════════════════════════════════════════════════════════════════
// 2. INFLECTED VERB LOOKUP — the key reader feature
// ═══════════════════════════════════════════════════════════════════

describeWithDb("Inflected verb lookup", () => {
  test("食べました (past polite) → 食べる", async () => {
    const hits = await tap("食べました。");
    expect(hitsContainWord(hits, "食べる")).toBe(true);
    // Should have deinflection reason
    const hit = hits.find((h) => h.results.some((r) => r.kanjiTexts.includes("食べる")));
    expect(hit?.reasons.length).toBeGreaterThan(0);
  });

  test("書いた (godan past) → 書く", async () => {
    const hits = await tap("書いた手紙");
    expect(hitsContainWord(hits, "書く")).toBe(true);
  });

  test("読んでいる (progressive) → includes 読む", async () => {
    const hits = await tap("読んでいる本");
    // Should find 読む through deinflection chain
    expect(hitsContainWord(hits, "読む")).toBe(true);
  });

  test("走っている (progressive godan-る) → 走る", async () => {
    const hits = await tap("走っている");
    expect(hitsContainWord(hits, "走る")).toBe(true);
  });

  test("話さない (negative) → 話す", async () => {
    const hits = await tap("話さないでください");
    expect(hitsContainWord(hits, "話す")).toBe(true);
  });

  test("帰ります (polite) → 帰る", async () => {
    const hits = await tap("帰ります");
    expect(hitsContainWord(hits, "帰る")).toBe(true);
  });

  test("泳いで (te-form) → 泳ぐ", async () => {
    const hits = await tap("泳いでいる");
    expect(hitsContainWord(hits, "泳ぐ")).toBe(true);
  });

  test("遊んだ (past) → 遊ぶ", async () => {
    const hits = await tap("遊んだ後");
    expect(hitsContainWord(hits, "遊ぶ")).toBe(true);
  });

  test("待って (te-form) → 待つ", async () => {
    const hits = await tap("待ってください");
    expect(hitsContainWord(hits, "待つ")).toBe(true);
  });
});

// ═══════════════════════════════════════════════════════════════════
// 3. IRREGULAR VERB LOOKUP
// ═══════════════════════════════════════════════════════════════════

describeWithDb("Irregular verb lookup", () => {
  test("した (suru past) → する", async () => {
    const hits = await tap("した事");
    expect(hitsContainWord(hits, "為る") || hitsContainWord(hits, "する")).toBe(true);
  });

  test("勉強しました (compound suru) → 勉強", async () => {
    const hits = await tap("勉強しました");
    // Should find 勉強する or 勉強
    expect(hitsContainWord(hits, "勉強") || hitsContainGloss(hits, "study")).toBe(true);
  });

  test("来た (kuru past) → 来る", async () => {
    const hits = await tap("来た人");
    expect(hitsContainWord(hits, "来る")).toBe(true);
  });

  test("行った (iku special past) → 行く", async () => {
    const hits = await tap("行った事がある");
    expect(hitsContainWord(hits, "行く")).toBe(true);
  });
});

// ═══════════════════════════════════════════════════════════════════
// 4. ADJECTIVE LOOKUP
// ═══════════════════════════════════════════════════════════════════

describeWithDb("Adjective lookup", () => {
  test("高かった (past) → 高い", async () => {
    const hits = await tap("高かった建物");
    expect(hitsContainWord(hits, "高い")).toBe(true);
  });

  test("寒くない (negative) → 寒い", async () => {
    const hits = await tap("寒くないです");
    expect(hitsContainWord(hits, "寒い")).toBe(true);
  });

  test("美味しくて (te-form) → 美味しい", async () => {
    const hits = await tap("美味しくて安い");
    expect(hitsContainWord(hits, "美味しい")).toBe(true);
  });
});

// ═══════════════════════════════════════════════════════════════════
// 5. LONGEST MATCH PREFERENCE
//    The system should prefer longer matches over shorter ones
// ═══════════════════════════════════════════════════════════════════

describeWithDb("Longest match preference", () => {
  test("学校 is found before 学 when tapping on 学校", async () => {
    const hits = await tap("学校に行く");
    // First hit should be for the longer match
    const firstKanjiHit = hits.find((h) => h.results.some((r) => r.kanjiTexts.length > 0));
    if (firstKanjiHit) {
      // Matched text should be longer (学校) not shorter (学)
      expect(firstKanjiHit.matchedText.length).toBeGreaterThanOrEqual(2);
    }
  });

  test("食べ物 is found as compound before 食べ or 食", async () => {
    const hits = await tap("食べ物を買う");
    expect(hitsContainWord(hits, "食べ物")).toBe(true);
  });
});

// ═══════════════════════════════════════════════════════════════════
// 6. REAL READING SCENARIOS
//    Simulating actual sentences a user might encounter while reading
// ═══════════════════════════════════════════════════════════════════

describeWithDb("Real reading scenarios", () => {
  test("吾輩は猫である — finds the novel title entry", async () => {
    const hits = await tap("吾輩は猫である");
    // The full phrase is a dictionary entry (I Am a Cat by Natsume Soseki)
    expect(hitsContainWord(hits, "吾輩は猫である")).toBe(true);
  });

  test("吾輩 — standalone lookup finds the word", async () => {
    const hits = await tap("吾輩は");
    expect(hitsContainWord(hits, "吾輩")).toBe(true);
  });

  test("それから — conjunction", async () => {
    const hits = await tap("それから彼は");
    expect(hitsContainWord(hits, "それから") || hitsContainGloss(hits, "and then")).toBe(true);
  });

  test("分からなかった — negative past of 分かる", async () => {
    const hits = await tap("分からなかった");
    expect(hitsContainWord(hits, "分かる") || hitsContainWord(hits, "分る")).toBe(true);
  });

  test("思っていた — past progressive of 思う", async () => {
    const hits = await tap("思っていた");
    expect(hitsContainWord(hits, "思う")).toBe(true);
  });

  test("見つけられなかった — potential negative past of 見つける", async () => {
    const hits = await tap("見つけられなかった");
    // Through chain: 見つけられなかった → 見つけられる → 見つける
    expect(
      hitsContainWord(hits, "見つける") ||
        hitsContainWord(hits, "見つけられる") ||
        hitsContainGloss(hits, "find"),
    ).toBe(true);
  });

  test("kana-only word: おはよう", async () => {
    const hits = await tap("おはようございます");
    expect(
      hitsContainWord(hits, "お早う") ||
        hitsContainGloss(hits, "good morning") ||
        hitsContainGloss(hits, "morning"),
    ).toBe(true);
  });

  test("三日目 → finds 三日 with みっか", async () => {
    const hits = await tap("三日目");
    expect(hits.length).toBeGreaterThan(0);
    expect(hitsContainWord(hits, "三日")).toBe(true);
    expect(hits[0].matchedText).toBe("三日");
    expect(hits[0].results.some((result) => result.kanaTexts.includes("みっか"))).toBe(true);
  });
});

// ═══════════════════════════════════════════════════════════════════
// 7. RESULT DEDUPLICATION
// ═══════════════════════════════════════════════════════════════════

describeWithDb("Result deduplication", () => {
  test("same entry is not returned multiple times", async () => {
    const hits = await tap("食べました");
    const allEntryIds = hits.flatMap((h) => h.results.map((r) => r.entryId));
    const unique = new Set(allEntryIds);
    expect(allEntryIds.length).toBe(unique.size);
  });

  test("食べる: multiple paths lead to same entry, but entry appears once", async () => {
    // 食べた could match via ichidan past and other rules
    // The same 食べる entry should only appear once
    const hits = await tap("食べた");
    const taberuEntries = hits.flatMap((h) =>
      h.results.filter((r) => r.kanjiTexts.includes("食べる")),
    );
    const entryIds = taberuEntries.map((e) => e.entryId);
    const unique = new Set(entryIds);
    expect(entryIds.length).toBe(unique.size);
  });
});

// ═══════════════════════════════════════════════════════════════════
// 8. EARLY STOP BEHAVIOR
// ═══════════════════════════════════════════════════════════════════

describeWithDb("Early stop behavior", () => {
  test("stops trying shorter substrings after finding results", async () => {
    // For a long text, once we find matches we shouldn't keep going to length 1
    // This is a behavioral property — we check it by verifying we don't find
    // results for very short substrings when long ones already matched
    const hits = await tap("食べました。彼は走っている。");

    // We should have found 食べる (from 食べました)
    expect(hitsContainWord(hits, "食べる")).toBe(true);

    // The earliest (longest) matchedText should be long, not 1-2 chars
    expect(hits[0].matchedText.length).toBeGreaterThan(1);
  });
});

// ═══════════════════════════════════════════════════════════════════
// 9. KATAKANA AND LOANWORDS
// ═══════════════════════════════════════════════════════════════════

describeWithDb("Katakana and loanwords", () => {
  test("コーヒー — coffee", async () => {
    const hits = await tap("コーヒーを飲む");
    expect(hitsContainWord(hits, "コーヒー")).toBe(true);
    expect(hitsContainGloss(hits, "coffee")).toBe(true);
  });

  test("テレビ — television", async () => {
    const hits = await tap("テレビを見る");
    expect(hitsContainWord(hits, "テレビ")).toBe(true);
  });
});

// ═══════════════════════════════════════════════════════════════════
// 10. EDGE CASES
// ═══════════════════════════════════════════════════════════════════

describeWithDb("Lookup edge cases", () => {
  test("single character: 日", async () => {
    const hits = await tap("日");
    expect(hits.length).toBeGreaterThan(0);
  });

  test("particle-only: は", async () => {
    const hits = await tap("は");
    // は should match the topic particle
    expect(hits.length).toBeGreaterThan(0);
  });

  test("a long text answers no more than 15 characters", async () => {
    const longText = "私は毎朝六時に起きて朝ご飯を食べてから学校に行きます。";
    const hits = await tap(longText);
    // Should not crash and should find something
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0].matchedText.length).toBeLessThanOrEqual(15);
  });
});

// ═══════════════════════════════════════════════════════════════════
// 11. TAP-OFFSET GREEDY LOOKUP (smartLookupWithOffset)
//     Simulates tapping on a character mid-word with backward context
// ═══════════════════════════════════════════════════════════════════

describeWithDb("Tap-offset greedy lookup (smartLookupWithOffset)", () => {
  test("tapping 積 in 蓄積させること → finds 蓄積, not 積もる", async () => {
    // Simulate: text = "蓄積させること", tapOffset = 1 (tapped 積)
    const text = "蓄積させること";
    const tapOffset = 1; // index of 積
    const hits = await tap(text, tapOffset);
    expect(hits.length).toBeGreaterThan(0);
    // Should find 蓄積 (accumulation)
    expect(hitsContainWord(hits, "蓄積")).toBe(true);
    // Should NOT match 積もる (the false positive from the bug)
    expect(hitsContainWord(hits, "積もる")).toBe(false);
  });

  test("tapping 蓄 in 蓄積させること → still finds 蓄積", async () => {
    const text = "蓄積させること";
    const tapOffset = 0; // index of 蓄
    const hits = await tap(text, tapOffset);
    expect(hits.length).toBeGreaterThan(0);
    expect(hitsContainWord(hits, "蓄積")).toBe(true);
  });

  test("tapping い in 誘いなど → prefers 誘い over 異な", async () => {
    const text = "誘いなど";
    const tapOffset = 1; // index of い
    const hits = await tap(text, tapOffset);
    expect(hits.length).toBeGreaterThan(0);
    expect(hitsContainWord(hits, "誘い")).toBe(true);
    expect(hitsContainWord(hits, "異なる")).toBe(false);
    expect(hits[0].matchedText).toBe("誘い");
  });

  test("tapping い in くいなど → prefers くい over いな", async () => {
    const text = "くいなど";
    const tapOffset = 1; // index of い
    const hits = await tap(text, tapOffset);
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0].matchedText).toBe("くい");
  });

  test("tapping ち in 珍妙な → prefers 珍妙 over 珍", async () => {
    const text = "珍妙なのか";
    const tapOffset = 1; // index of ち in ちんみょう
    const hits = await tap(text, tapOffset);
    expect(hits.length).toBeGreaterThan(0);
    expect(hitsContainWord(hits, "珍妙")).toBe(true);
    expect(hitsContainWord(hits, "珍")).toBe(false);
    expect(hits[0].matchedText).toBe("珍妙");
  });

  test("tapping 家 in 家臣に対して → prefers 家臣 over 家", async () => {
    const text = "家臣に対して";
    const tapOffset = 0; // index of 家
    const hits = await tap(text, tapOffset);
    expect(hits.length).toBeGreaterThan(0);
    expect(hitsContainWord(hits, "家臣")).toBe(true);
    expect(hitsContainWord(hits, "家")).toBe(false);
    expect(hits[0].matchedText).toBe("家臣");
  });

  test("tapping き in 浮き輪を → prefers 浮き輪 over 浮き", async () => {
    const text = "浮き輪を";
    const tapOffset = 1; // index of き in うきわ
    const hits = await tap(text, tapOffset);
    expect(hits.length).toBeGreaterThan(0);
    expect(hitsContainWord(hits, "浮き輪")).toBe(true);
    expect(hitsContainWord(hits, "浮き")).toBe(false);
    expect(hits[0].matchedText).toBe("浮き輪");
  });

  test("tapping 大 in 大皿に → prefers 大皿 over 大", async () => {
    const text = "大皿に";
    const tapOffset = 0; // index of 大
    const hits = await tap(text, tapOffset);
    expect(hits.length).toBeGreaterThan(0);
    expect(hitsContainWord(hits, "大皿")).toBe(true);
    expect(hitsContainWord(hits, "大")).toBe(false);
    expect(hits[0].matchedText).toBe("大皿");
  });

  test("tapping 軒 in 一軒に → prefers 一軒 over 軒", async () => {
    const text = "一軒に";
    const tapOffset = 1; // index of 軒
    const hits = await tap(text, tapOffset);
    expect(hits.length).toBeGreaterThan(0);
    expect(hitsContainWord(hits, "一軒")).toBe(true);
    expect(hitsContainWord(hits, "軒")).toBe(false);
    expect(hits[0].matchedText).toBe("一軒");
  });

  test("tapping 杯 in 乾杯して → is the verb, not 杯", async () => {
    const text = "乾杯して";
    const tapOffset = 1; // index of 杯
    const hits = await tap(text, tapOffset);
    expect(hits.length).toBeGreaterThan(0);
    expect(hitsContainWord(hits, "乾杯")).toBe(true);
    expect(hitsContainWord(hits, "杯")).toBe(false);
    expect(hits[0].matchedText).toBe("乾杯して");
  });

  test("tapping 日 in 三日に → prefers 三日 with みっか", async () => {
    const text = "三日に";
    const tapOffset = 1; // index of 日
    const hits = await tap(text, tapOffset);
    expect(hits.length).toBeGreaterThan(0);
    expect(hitsContainWord(hits, "三日")).toBe(true);
    expect(hits[0].matchedText).toBe("三日");
    expect(hits[0].results.some((result) => result.kanaTexts.includes("みっか"))).toBe(true);
  });
});

describeWithDb("Production counter-aware lookup", () => {
  test("tap lookup prefers 発する over suffix-only 競る in 発せられる", async () => {
    const text = "発せられるかわからない";
    for (const tapOffset of [1, 2, 3, 4]) {
      const hits = await smartLookupWithOffset(text, tapOffset, dictDbAsync, extendedDbAsync);
      expect(hits.length).toBeGreaterThan(0);
      expect(hits[0].matchedText).toBe("発せられる");
      expect(hits[0].entries[0].kanji.some((kanji) => kanji.text === "発する")).toBe(true);
      expect(hits[0].entries[0].kanji.some((kanji) => kanji.text === "競る")).toBe(false);
    }
  });

  test("tap lookup prefers 照らす over single-kanji name 照 in 照らされながら", async () => {
    const text = "照らされながら";
    for (const tapOffset of [0, 1, 2, 3, 4, 5, 6]) {
      const hits = await smartLookupWithOffset(text, tapOffset, dictDbAsync, extendedDbAsync);
      expect(hits.length).toBeGreaterThan(0);
      expect(hits[0].matchedText).toBe("照らされながら");
      expect(hits[0].entries[0].kanji.some((kanji) => kanji.text === "照らす")).toBe(true);
    }

    const autoHits = await autoLookupWithOffset(text, 0, dictDbAsync, extendedDbAsync);
    expect(autoHits.length).toBeGreaterThan(0);
    expect(autoHits[0].lookupKind).toBe("word");
    expect(autoHits[0].matchedText).toBe("照らされながら");
  });

  test("tap lookup prefers 終わる over 終=つい in 終わらなければ", async () => {
    const text = "終わらなければいいのに";
    for (const tapOffset of [0, 1, 2, 3, 4, 5, 6]) {
      const hits = await smartLookupWithOffset(text, tapOffset, dictDbAsync, extendedDbAsync);
      expect(hits.length).toBeGreaterThan(0);
      expect(hits[0].matchedText).toBe("終わらなければ");
      expect(hits[0].entries[0].kanji.some((kanji) => kanji.text === "終わる")).toBe(true);
      expect(hits[0].entries[0].kana.some((kana) => kana.text === "おわる")).toBe(true);
    }
  });

  test("tap lookup prefers しか over deinflected 叱る in しかなかった", async () => {
    const text = "欲しいしかなかった";
    for (const tapOffset of [3, 4]) {
      const hits = await smartLookupWithOffset(text, tapOffset, dictDbAsync, extendedDbAsync);
      expect(hits.length).toBeGreaterThan(0);
      expect(hits[0].matchedText).toBe("しか");
      expect(hits[0].entries[0].kana.some((kana) => kana.text === "しか")).toBe(true);
      expect(hits[0].entries[0].senses[0]?.partOfSpeech).toContain("prt");
    }
  });

  test("tap lookup prefers 一軒 over 軒 using counter hints", async () => {
    const hits = await smartLookupWithOffset("一軒に", 1, dictDbAsync, extendedDbAsync);
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0].matchedText).toBe("一軒");
    expect(
      hits[0].entries.some((entry) => entry.kanji.some((kanji) => kanji.text === "一軒")),
    ).toBe(true);
  });

  test("tap lookup prefers 三日 with みっか using counter hints", async () => {
    const hits = await smartLookupWithOffset("三日に", 1, dictDbAsync, extendedDbAsync);
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0].matchedText).toBe("三日");
    expect(hits[0].entries.some((entry) => entry.kana.some((kana) => kana.text === "みっか"))).toBe(
      true,
    );
  });

  test("lookup handles digit counters like ３日に", async () => {
    const hits = await smartLookupWithOffset("３日に", 1, dictDbAsync, extendedDbAsync);
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0].matchedText).toBe("３日");
    expect(hits[0].entries.some((entry) => entry.kana.some((kana) => kana.text === "みっか"))).toBe(
      true,
    );
  });

  test("full lookup returns 二人 with ふたり", async () => {
    const hits = await smartLookupWithOffset("二人で", 0, dictDbAsync, extendedDbAsync);
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0].matchedText).toBe("二人");
    expect(hits[0].entries.some((entry) => entry.kana.some((kana) => kana.text === "ふたり"))).toBe(
      true,
    );
  });

  test("prose lookup prefers 頭=あたま over the counter entry", async () => {
    const hits = await smartLookupWithOffset("頭で考えたんだ", 0, dictDbAsync, extendedDbAsync);
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0].matchedText).toBe("頭");
    expect(hits[0].entries[0].kana.some((kana) => kana.text === "あたま")).toBe(true);
    expect(hits[0].entries[0].senses[0]?.partOfSpeech).not.toContain("ctr");
  });

  test("prose lookup prefers 額=ひたい over 額=がく", async () => {
    const hits = await smartLookupWithOffset("額に汗がにじむ", 0, dictDbAsync, extendedDbAsync);
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0].matchedText).toBe("額");
    expect(hits[0].entries[0].kana.some((kana) => kana.text === "ひたい")).toBe(true);
  });

  test("prose lookup prefers 具=ぐ over 具=つま before a kanji continuation", async () => {
    const hits = await smartLookupWithOffset("具天使徐卯", 0, dictDbAsync, extendedDbAsync);
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0].matchedText).toBe("具");
    expect(hits[0].entries[0].kanji.some((kanji) => kanji.text === "具")).toBe(true);
    expect(hits[0].entries[0].kana.some((kana) => kana.text === "ぐ")).toBe(true);
  });
});

// ═══════════════════════════════════════════════════════════════════
// 12. 若くもない DISAMBIGUATION
//     若く is both a kanji form of 如く (shiku, "to match") and the
//     adverbial form of 若い (wakai, "young"). The common word should win.
// ═══════════════════════════════════════════════════════════════════

describeWithDb("若くもない disambiguation — prefer common 若い over rare 如く", () => {
  test("若くもない → finds 若い (young), not 如く (to match)", async () => {
    const hits = await tap("若くもないという");
    expect(hits.length).toBeGreaterThan(0);
    expect(hitsContainWord(hits, "若い")).toBe(true);
    expect(hitsContainWord(hits, "如く")).toBe(false);
  });

  test("若く as isolated selection → prefers 若い over 如く", async () => {
    const hits = await tap("若く");
    expect(hits.length).toBeGreaterThan(0);
    // Should find 若い (common, priority 65) not 如く (uncommon, priority 0)
    expect(hitsContainWord(hits, "若い")).toBe(true);
  });

  test("tapping く in 若くもない → finds 若い", async () => {
    // With correct backward context, tapOffset=1 points to く
    const text = "若くもないという";
    const tapOffset = 1; // index of く
    const hits = await tap(text, tapOffset);
    expect(hits.length).toBeGreaterThan(0);
    expect(hitsContainWord(hits, "若い")).toBe(true);
    expect(hitsContainWord(hits, "如く")).toBe(false);
  });

  test("tapping 若 in 若くもない → finds 若い", async () => {
    const text = "若くもないという";
    const tapOffset = 0; // index of 若
    const hits = await tap(text, tapOffset);
    expect(hits.length).toBeGreaterThan(0);
    expect(hitsContainWord(hits, "若い")).toBe(true);
  });
});

// ═══════════════════════════════════════════════════════════════════
// 13. EXACT-UNCOMMON VS DEINFLECTED-COMMON KANA LOOKUPS
//     いかれる exists as an uncommon exact slang entry, but prose usually
//     intends the inflected 行く path.
// ═══════════════════════════════════════════════════════════════════

describeWithDb("kana inflection disambiguation — prefer common deinflected words", () => {
  test("tapping い in いかれるって → finds 行く, not the exact slang いかれる", async () => {
    const text = "いかれるって";
    const tapOffset = 0;
    const hits = await tap(text, tapOffset);
    expect(hits.length).toBeGreaterThan(0);
    expect(hitsContainWord(hits, "行く")).toBe(true);
    expect(hits[0].results[0].kanaTexts).not.toContain("いかれる");
  });
});

// ═══════════════════════════════════════════════════════════════════
// 14. SELECTION LOOKUP WITH BOUNDARY EXPANSION
//     Simulates drag-selection where the user's selection starts or
//     ends mid-word, and prefix/suffix context is used to find the
//     correct word spanning the boundary.
// ═══════════════════════════════════════════════════════════════════

describeWithDb("Selection lookup with boundary expansion (drag selection)", () => {
  test("selecting くもないという with prefix 若 → first word is 若い, not 曇る", async () => {
    const results = await drag("くもないという", { prefix: "若" });
    expect(results.length).toBeGreaterThan(0);
    // First result should be 若い (young), found by expanding into prefix
    expect(hitsContainWord([results[0]], "若い")).toBe(true);
    expect(hitsContainWord([results[0]], "曇る")).toBe(false);
  });

  test("selecting 色い with prefix 茶 → expansion step finds 茶色い", async () => {
    const results = await drag("色い", { prefix: "茶" });
    expect(results.length).toBeGreaterThan(0);
    expect(hitsContainWord(results, "茶色い")).toBe(true);
  });

  test("selecting くもない with prefix 若 → finds 若い", async () => {
    const results = await drag("くもない", { prefix: "若" });
    expect(results.length).toBeGreaterThan(0);
    expect(hitsContainWord(results, "若い")).toBe(true);
  });

  test("selecting べた with prefix 食 → expansion step finds 食べる", async () => {
    const results = await drag("べた", { prefix: "食" });
    expect(results.length).toBeGreaterThan(0);
    expect(hitsContainWord(results, "食べる")).toBe(true);
  });

  test("no prefix → normal word walk works", async () => {
    const results = await drag("若くもないという");
    expect(results.length).toBeGreaterThan(0);
    expect(hitsContainWord(results, "若い")).toBe(true);
  });

  test("selecting 若くもないというのに姿 with suffix 勢がよく → last word is 姿勢, not 姿", async () => {
    const results = await drag("若くもないというのに姿", {
      suffix: "勢がよく",
    });
    expect(results.length).toBeGreaterThan(0);
    const lastResult = results[results.length - 1];
    // matchedText should be 姿勢 (extending into suffix), not just 姿
    expect(lastResult.matchedText).toBe("姿勢");
  });
});

// ═══════════════════════════════════════════════════════════════════
// 12. ENTRY ORDER WITHIN ONE MATCH
// ═══════════════════════════════════════════════════════════════════

/**
 * When one spelling belongs to several entries the reader shows entries[0]
 * first, so its order has to mean something. Rank by the same signal the
 * dictionary tab sorts on — priority plus a common bonus — rather than by
 * entry id, which is arbitrary and put 自ら under おのずから instead of みずから.
 */
describeWithDb("Entry order within one match", () => {
  test("自ら leads with みずから, not おのずから", async () => {
    const hits = await smartLookupWithOffset("自ら選んだ", 0, dictDbAsync, extendedDbAsync);
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0].matchedText).toBe("自ら");
    expect(hits[0].entries[0].kana[0]?.text).toBe("みずから");
  });

  test("自ずから still leads with おのずから", async () => {
    const hits = await smartLookupWithOffset("自ずから", 0, dictDbAsync, extendedDbAsync);
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0].entries[0].kana[0]?.text).toBe("おのずから");
  });

  test("both readings of 自ら stay reachable", async () => {
    const hits = await smartLookupWithOffset("自ら選んだ", 0, dictDbAsync, extendedDbAsync);
    const readings = hits[0].entries.flatMap((entry) => entry.kana.map((kana) => kana.text));
    expect(readings).toContain("みずから");
    expect(readings).toContain("おのずから");
  });

  test("entries are ordered by priority, highest first", async () => {
    const hits = await smartLookupWithOffset("上手に", 0, dictDbAsync, extendedDbAsync);
    expect(hits.length).toBeGreaterThan(0);
    const commonFlags = hits[0].entries.map((entry) => entry.common);
    const firstUncommon = commonFlags.indexOf(false);
    if (firstUncommon !== -1) {
      expect(commonFlags.slice(firstUncommon).every((flag) => !flag)).toBe(true);
    }
  });
});

describeWithDb("i-adjective ～そう in the reader", () => {
  test("恥ずかしそうに resolves 恥ずかしい, not the noun 恥", async () => {
    const hits = await smartLookupWithOffset(
      "恥ずかしそうに身をよじって",
      0,
      dictDbAsync,
      extendedDbAsync,
    );
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0].matchedText).toBe("恥ずかしそう");
    expect(hits[0].entries[0].kanji[0]?.text).toBe("恥ずかしい");
  });

  test("止まらずに leads with とまる, not とどまる", async () => {
    const hits = await smartLookupWithOffset(
      "一度も止まらずに必死で",
      3,
      dictDbAsync,
      extendedDbAsync,
    );
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0].entries[0].kana[0]?.text).toBe("とまる");
  });
});

/**
 * A book may spell a word inside a set phrase in kana — 気を持たせる written
 * 気をもたせる — which matches neither the entry's kanji form nor its kana form.
 * Rewriting the one remaining kanji as its reading reaches the kana form.
 */
describeWithDb("kana-spelled words inside a phrase", () => {
  test("気をもたせる resolves 気を持たせる", async () => {
    const hits = await smartLookupWithOffset(
      "いいかげんに気をもたせるのはやめてくれよ",
      6,
      dictDbAsync,
      extendedDbAsync,
    );
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0].matchedText).toBe("気をもたせる");
    expect(hits[0].entries[0].kanji[0]?.text).toBe("気を持たせる");
  });

  test("気を持たせる written in kanji still resolves", async () => {
    const hits = await smartLookupWithOffset(
      "いいかげんに気を持たせるのはやめて",
      6,
      dictDbAsync,
      extendedDbAsync,
    );
    expect(hits[0].matchedText).toBe("気を持たせる");
  });

  /** きが is the common word 飢餓, and must not outrank the tapped 気. */
  test("a two-character span is not rewritten into an unrelated word", async () => {
    const hits = await smartLookupWithOffset("元気がある", 2, dictDbAsync, extendedDbAsync);
    expect(hits[0].entries[0].kanji[0]?.text).not.toBe("飢餓");
  });
});

/**
 * A set phrase is written with whichever particle the sentence wants — が for
 * the subject of a relative clause becomes の, は and も trade places — so the
 * text often carries a particle the dictionary entry does not.
 */
describeWithDb("particle-substituted phrases", () => {
  test("目の玉の飛び出る resolves 目の玉が飛び出る", async () => {
    const hits = await smartLookupWithOffset(
      "目の玉の飛び出るような値段だった",
      2,
      dictDbAsync,
      extendedDbAsync,
    );
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0].matchedText).toBe("目の玉の飛び出る");
    expect(hits[0].entries[0].kanji[0]?.text).toBe("目の玉が飛び出る");
  });

  test("役には立たない resolves 役にも立たない", async () => {
    const hits = await smartLookupWithOffset(
      "とても役には立たないと思った",
      3,
      dictDbAsync,
      extendedDbAsync,
    );
    expect(hits[0].matchedText).toBe("役には立たない");
    expect(hits[0].entries[0].kanji[0]?.text).toBe("役にも立たない");
  });

  /** のか swapped is がか, the common noun 画家 — a swap must not invent a word. */
  test("a short span is not swapped into an unrelated common word", async () => {
    const hits = await smartLookupWithOffset("そうなのかと思う", 3, dictDbAsync, extendedDbAsync);
    expect(hits[0]?.entries[0]?.kanji[0]?.text).not.toBe("画家");
  });

  test("a swap only counts when it lands on a multi-word expression", async () => {
    // はい -> がい reaches 害, 街, 外 — all common nouns, none an expression.
    const hits = await smartLookupWithOffset("それでもはいると", 4, dictDbAsync, extendedDbAsync);
    const top = hits[0]?.entries[0]?.kanji[0]?.text;
    expect(["害", "街", "外"]).not.toContain(top);
  });
});

/**
 * Kana straight after a kanji is usually that kanji's okurigana, so a span
 * starting there is cutting a word in half — 死ぬまで answered as ぬま, 白くって
 * as くって. Every one of these taps lands one character past the kanji.
 */
describeWithDb("spans that start inside a word's okurigana", () => {
  const tap = async (text: string, offset: number) =>
    (await smartLookupWithOffset(text, offset, dictDbAsync, extendedDbAsync))[0]?.matchedText;

  test("死ぬまで: tapping ま gives まで, not ぬま", async () => {
    expect(await tap("しかし創痕は死ぬまで消えぬ", 8)).toBe("まで");
  });

  test("云うから: tapping か gives から, not うから", async () => {
    expect(await tap("見たくないと云うから、親類へ", 8)).toBe("から");
  });

  test("白くって: tapping っ gives って, not くって", async () => {
    expect(await tap("兄はやに色が白くって、芝居の", 8)).toBe("って");
  });

  test("倒してやった: tapping や gives やった, not してやった", async () => {
    expect(await tap("向うへ倒してやった。山城屋の", 6)).toBe("やった");
  });

  /** 廃せば was reached only once せば stopped winning from inside 廃す. */
  test("廃せばいい: tapping せ reaches the verb itself", async () => {
    expect(await tap("つまらない、廃せばいいのにと", 7)).toBe("廃せば");
  });

  /** A particle after a kanji is not okurigana — 手 and に are two words. */
  test("手に付いて: tapping に still gives に", async () => {
    expect(await tap("今だに親指は手に付いている", 7)).toBe("に");
  });

  /** The whole proved tail is closed, not only its first character. */
  test("囃したから: tapping か gives から, not たから", async () => {
    expect(await tap("虫やーい。と囃したからである", 9)).toBe("から");
  });

  /** ～ながら is an ending of 云う, so い and な both answer with the whole form. */
  test("云いながら: tapping い or な reaches the verb, not いながら", async () => {
    expect(await tap("おりますからと云いながら革鞄を", 8)).toBe("云いながら");
    expect(await tap("おりますからと云いながら革鞄を", 9)).toBe("云いながら");
  });

  /**
   * One inflection step is the word conjugating itself; two is a chain through
   * an auxiliary. 倒して is 倒す in its te-form, but 倒してや also reaches 倒す and
   * would close や, handing the tap the straddling してやった.
   */
  test("倒してやった: や is still やった with the whole clause in the window", async () => {
    expect(await tap("足搦をかけて向うへ倒してやった。山城屋の", 12)).toBe("やった");
  });

  /**
   * Without the one-step bound 込んでい proves itself a word, closes the い that
   * starts いい加減, and the tap answers 加減.
   */
  test("込んでいい加減: the tail stops before the next word's first kana", async () => {
    expect(await tap("錘と糸を抛り込んでいい加減にしゃくると", 10)).toBe("いい加減");
  });

  test("帰ろうと: tapping と gives と, not ろうと", async () => {
    expect(await tap("宿へ帰ろうと思ったが", 5)).toBe("と");
  });
});

/**
 * ～とく / ～どく is the spoken contraction of ～ておく. 置いとくからだよ reached
 * nothing as a word, so the bare kanji 置 fell through to the surname おき.
 */
describeWithDb("te-oku contraction in the reader", () => {
  const tap = async (text: string, offset: number) =>
    (await smartLookupWithOffset(text, offset, dictDbAsync, extendedDbAsync))[0];

  test("置いとく resolves 置く, from any character of it", async () => {
    for (const offset of [5, 6, 7, 8]) {
      const hit = await tap("シナリオか置いとくからだよ", offset);
      expect(hit?.matchedText).toBe("置いとく");
      expect(hit?.entries[0]?.kanji[0]?.text).toBe("置く");
    }
  });

  test("飼っとく resolves 飼う", async () => {
    const hit = await tap("バッタを床の中に飼っとく奴が", 9);
    expect(hit?.matchedText).toBe("飼っとく");
    expect(hit?.entries[0]?.kanji[0]?.text).toBe("飼う");
  });

  /**
   * 書いとく is an entry in its own right, so undoing the contraction must not
   * answer with 買い手, which is merely the commoner of the two.
   */
  test("a reading that needs no guess wins over undoing the contraction", async () => {
    const hit = await tap("履歴書にもかいときましたが", 6);
    expect(hit?.entries[0]?.kana[0]?.text).toBe("かいとく");
  });
});

describeWithDb("numbers are not names in the reader", () => {
  /** 四十三 is the given name よそぞう in JMnedict and a number everywhere else. */
  test("tapping a spelled-out number does not offer a name", async () => {
    const hits = await autoLookupWithOffset(
      "四十三でも、五十八でも",
      1,
      dictDbAsync,
      extendedDbAsync,
    );
    expect(hits[0]?.lookupKind).not.toBe("name");
  });

  test("a name that merely contains numerals still resolves", async () => {
    const hits = await autoLookupWithOffset("五十嵐さんが来た", 1, dictDbAsync, extendedDbAsync);
    expect(hits.some((hit) => hit.lookupKind === "name")).toBe(true);
  });
});
