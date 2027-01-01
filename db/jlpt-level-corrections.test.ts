import { afterEach, beforeEach, describe, expect, it } from "vitest";
import Database from "better-sqlite3";
import * as fs from "fs";
import * as path from "path";
import type { SQLiteDatabase } from "expo-sqlite";
import migration from "../scripts/dict-migrations/027-correct-jlpt-levels";
import { parseCsvLine } from "../scripts/lib/jlpt";
import { DICT_DB_PATH, hasDictDb } from "../test/dictionary-db";
import { runClientDictMigrations } from "./dict-client-migrations";
import { DICT_VERSION } from "./dict-version";
import { CORRECT_JLPT_LEVELS_SQL } from "./jlpt-level-corrections";

const readData = (file: string) =>
  fs
    .readFileSync(path.resolve(__dirname, "../data", file), "utf-8")
    .trim()
    .split("\n")
    .slice(1)
    .map(parseCsvLine);

const LIST = readData("jlpt-words.csv");
/** Level by entry, as the list in the repository has it. */
const LISTED = new Map(LIST.map(([id, , , level]) => [Number(id), Number(level)]));

/** Words whose level is that of the list only from version 30 on. Migration 27 is from before. */
const NOT_YET = new Set(
  ["jlpt-audit-frequency.csv", "jlpt-audit-greetings.csv"]
    .flatMap(readData)
    .map(([id]) => Number(id)),
);
const isAsListed = (id: number, level?: number) => NOT_YET.has(id) || LISTED.get(id) === level;

const STONE = 1382440;
const KOKU = 1382450;
const MINUTE = 1502840;

describe("the list of JLPT levels", () => {
  it.each([
    ["入る", "いる", 1465580, 1, "is not はいる, as an audit had it"],
    ["難い", "かたい", 1582640, 1, "is not -がたい, as an audit had it"],
    ["米", "べい", 2150610, 2, "is not pinned to N5 with こめ"],
    ["二次", "にじ", 1461870, 2, "does not take the count of 虹, which it lists as a search form"],
    ["２０", "にじゅう", 1462000, 4, "has the level of ３０, though it has no count"],
  ])("%s %s", (_kanji, _reading, id, level) => {
    expect(LISTED.get(id)).toBe(level);
  });

  it.each([
    ["部隊", "ぶたい", 1499430, 2],
    ["兵", "へい", 2067560, 2],
    ["陛下", "へいか", 1508740, 1],
    ["棟", "むね", 1448350, 1],
    ["コンビニ", "", 1053280, 5],
    ["迷う", "まよう", 1532710, 4],
    ["お酒", "おさけ", 1329015, 5],
    ["可能性", "かのうせい", 1191080, 3],
    ["前方", "ぜんぽう", 1394010, 2],
    ["日本語", "にほんご", 1464530, 5],
    ["電話番号", "でんわばんごう", 1443940, 5],
    ["人前", "にんまえ", 1368480, 2],
    ["お早う", "おはよう", 1612820, 5],
    ["お早うございます", "おはようございます", 1002340, 5],
    ["お帰り", "おかえり", 1612780, 4],
  ])(
    "%s %s is as it was read, not as novels or the published list have it",
    (_kanji, _reading, id, level) => {
      expect(LISTED.get(id)).toBe(level);
    },
  );

  it("has no word in N5 or N4 for its frequency alone", () => {
    const unread = LIST.filter(([, , , , , source]) => source === "frequency");
    expect(unread.length).toBeGreaterThan(13_000);
    expect(unread.filter(([, , , level]) => Number(level) > 3)).toEqual([]);
  });

  it("has no level for a mix-up in the published list, これ as the interjection", () => {
    expect([2216120, 2216210, 2784220, 1394730].filter((id) => LISTED.has(id))).toEqual([]);
  });
});

describe("the corrected JLPT levels", () => {
  let raw: Database.Database;

  beforeEach(() => {
    raw = new Database(":memory:");
    raw.exec(`
      CREATE TABLE dict_meta (key TEXT PRIMARY KEY, value TEXT);
      INSERT INTO dict_meta VALUES ('version', '26');
      CREATE TABLE entries (id INTEGER PRIMARY KEY, jlpt_level INTEGER);
      CREATE TABLE kanji_characters (literal TEXT PRIMARY KEY, jlpt_level INTEGER);
      INSERT INTO kanji_characters VALUES ('石', 5), ('緯', 4), ('水', 5);
    `);
    const insert = raw.prepare("INSERT INTO entries VALUES (?, 0)");
    for (const id of LISTED.keys()) insert.run(id);
    raw.exec(`UPDATE entries SET jlpt_level = 4 WHERE id = ${STONE}`);
  });

  afterEach(() => raw.close());

  const levels = () =>
    new Map(
      raw.prepare("SELECT id, jlpt_level FROM entries WHERE jlpt_level > 0").raw().all() as [
        number,
        number,
      ][],
    );
  const kanji = () =>
    Object.fromEntries(raw.prepare("SELECT * FROM kanji_characters").raw().all() as [string, 1][]);

  function expectCorrected() {
    const set = levels();
    expect(set.size).toBe(303 + 1);
    expect([...set].filter(([id, level]) => !isAsListed(id, level))).toEqual([]);
    expect([STONE, KOKU, MINUTE].map((id) => set.get(id))).toEqual([4, 3, 5]);
    expect(kanji()).toEqual({ 石: 4, 緯: 2, 水: 5 });
  }

  it("are set before it is published", async () => {
    expect(migration.version).toBeLessThanOrEqual(DICT_VERSION);
    await migration.migrate(raw);
    expectCorrected();
  });

  it("are set on a phone", async () => {
    const db = {
      execAsync: async (sql: string) => void raw.exec(sql),
      getFirstAsync: async (sql: string) => raw.prepare(sql).get() ?? null,
    } as unknown as SQLiteDatabase;
    expect(await runClientDictMigrations(db, 26, 27)).toBe(27);
    expectCorrected();
  });
});

describe.skipIf(!hasDictDb)("the JLPT levels of the built dictionary", () => {
  it("are those of the list, and each kanji has the easiest of its common words", () => {
    const db = new Database(DICT_DB_PATH, { readonly: true });
    const version = db.prepare("SELECT value FROM dict_meta WHERE key = 'version'").pluck().get();
    const hasList = Number(version) >= 30;
    const corrected = (table: string, key: string) => {
      if (hasList) return "jlpt_level";
      const level = CORRECT_JLPT_LEVELS_SQL.filter((sql) => sql.startsWith(`UPDATE ${table} `)).map(
        (sql) => {
          const [, value, ids] = /jlpt_level = (\d) WHERE \w+ IN (\(.*\))$/.exec(sql)!;
          return `WHEN ${key} IN ${ids} THEN ${value}`;
        },
      );
      return `(CASE ${level.join(" ")} ELSE jlpt_level END)`;
    };
    const words = new Map(
      db
        .prepare(`SELECT id, ${corrected("entries", "id")} FROM entries WHERE jlpt_level > 0`)
        .raw()
        .all() as [number, number][],
    );
    const isRight = (id: number) =>
      hasList ? words.get(id) === LISTED.get(id) : isAsListed(id, words.get(id));
    expect([...LISTED.keys()].filter((id) => !isRight(id))).toEqual([]);
    if (hasList) expect([...words.keys()].filter((id) => !LISTED.has(id))).toEqual([]);

    const easiest = new Map<string, number>();
    const spellings = db
      .prepare(
        `SELECT k.text, e.id FROM kanji k JOIN entries e ON e.id = k.entry_id AND e.common
         ${hasList ? "WHERE k.common" : ""}`,
      )
      .raw()
      .all() as [string, number][];
    for (const [text, id] of spellings) {
      for (const literal of text.match(/[\u4e00-\u9fff]/g) ?? []) {
        easiest.set(literal, Math.max(easiest.get(literal) ?? 0, words.get(id) ?? 0));
      }
    }
    const kanjiLevels = db
      .prepare(
        `SELECT literal, ${corrected("kanji_characters", "literal")}
         FROM kanji_characters WHERE grade BETWEEN 1 AND 8`,
      )
      .raw()
      .all() as [string, number][];
    db.close();
    const wrong = kanjiLevels.filter(([c, level]) => easiest.has(c) && easiest.get(c) !== level);
    expect(wrong).toEqual([]);
  });
});
