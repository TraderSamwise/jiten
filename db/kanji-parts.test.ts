import Database from "better-sqlite3";
import type { SQLiteDatabase } from "expo-sqlite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  getAllRadicalsAsync,
  getKanjiUsingRadicalAsync,
  getPrimitivesForKanjiAsync,
  getRadicalsForKanjiAsync,
  searchByRadicalsAsync,
} from "./kanji-search";
import { loadDecoyPieces, loadPrimitivesForFrames } from "./rtk-frames";

/** Some rows of the published dictionary, as KRADFILE has them. */
const KRADFILE: Record<string, string> = {
  海: "ノ一乙人毋毎汁",
  休: "化木",
  情: "二亠土忙月青",
  汁: "十汁",
  化: "化匕",
  花: "化匕艾",
  傾: "ハ化匕目貝頁",
  都: "老日邦",
  院: "二儿元宀阡",
  火: "火",
  常: "冖口尚巾",
  敞: "冂口尚攵",
};

let raw: Database.Database;
let db: SQLiteDatabase;

beforeAll(() => {
  raw = new Database(":memory:");
  raw.exec(`
    CREATE TABLE kanji_characters (literal TEXT PRIMARY KEY, frequency_rank INTEGER,
      heisig_index INTEGER);
    CREATE TABLE kanji_radicals (literal TEXT, radical TEXT, PRIMARY KEY (literal, radical));
    CREATE TABLE primitives (id INTEGER PRIMARY KEY, display_glyph TEXT);
    CREATE TABLE kanji_primitives (literal TEXT, position INTEGER, glyph TEXT,
      primitive_id INTEGER, keyword TEXT, is_primitive INTEGER);
    INSERT INTO primitives VALUES (225, '鷆');
    INSERT INTO kanji_primitives VALUES
      ('一', 0, NULL, NULL, 'Please consult book.', 0),
      ('飲', 0, NULL, 225, 'food (old, please consult book.)', 1),
      ('飲', 1, '欠', NULL, 'lack', 0);
  `);
  Object.entries(KRADFILE).forEach(([literal, codes], rank) => {
    raw.prepare("INSERT INTO kanji_characters VALUES (?, ?, NULL)").run(literal, rank);
    for (const code of codes) {
      raw.prepare("INSERT INTO kanji_radicals VALUES (?, ?)").run(literal, code);
    }
  });
  db = {
    getAllAsync: async (sql: string, params: unknown[] = []) => raw.prepare(sql).all(...params),
  } as unknown as SQLiteDatabase;
});
afterAll(() => raw.close());

const partsOf = async (literal: string) => (await getRadicalsForKanjiAsync(db, literal)).sort();
const sorted = (parts: string) => [...parts].sort();
const using = async (part: string) => {
  const { kanji, total } = await getKanjiUsingRadicalAsync(db, part);
  expect(total).toBe(kanji.length);
  return kanji.map((k) => k.literal).join("");
};
const search = async (...selected: string[]) =>
  (await searchByRadicalsAsync(db, selected)).map((k) => k.literal).join("");

describe("the parts of a kanji", () => {
  it("are the elements that KRADFILE's stand-ins mean", async () => {
    expect(await partsOf("海")).toEqual(sorted("ノ一乙人毋毎氵"));
    expect(await partsOf("休")).toEqual(sorted("亻木"));
    expect(await partsOf("情")).toEqual(sorted("二亠土忄月青"));
    expect(await partsOf("都")).toEqual(sorted("耂日阝"));
    expect(await partsOf("火")).toEqual(["火"]);
  });

  it("have the whole kanji too where it is really there", async () => {
    expect(await partsOf("花")).toEqual(sorted("亻匕化艹"));
    expect(await partsOf("敞")).toEqual(sorted("冂口⺌尚攵"));
    // 傾 has 亻 and 匕 but no 化, and 常 only the top of 尚.
    expect(await partsOf("傾")).toEqual(sorted("ハ亻匕目貝頁"));
    expect(await partsOf("常")).toEqual(sorted("冖口⺌巾"));
    expect(await partsOf("化")).toEqual(sorted("亻匕"));
  });
});

describe("the kanji with a part", () => {
  it("are listed under the part itself", async () => {
    expect(await using("氵")).toBe("海汁");
    expect(await using("亻")).toBe("休化花傾");
    expect(await using("火")).toBe("");
  });

  it("are listed under a stand-in only if it is really in them", async () => {
    expect(await using("汁")).toBe("");
    expect(await using("化")).toBe("花");
    expect(await using("尚")).toBe("敞");
  });

  it("are found by that part, alone and with others", async () => {
    expect(await search("氵")).toBe("海汁");
    expect(await search("汁")).toBe("");
    expect(await search("亻", "匕")).toBe("化花傾");
    expect(await search("化", "艹")).toBe("花");
    expect(await search("火")).toBe("火");
    expect(await search("亻", "火")).toBe("");
    expect(await search()).toBe("");
  });

  it("have 阝 on either side", async () => {
    expect(await using("阝")).toBe("都院");
    expect(await search("阝", "日")).toBe("都");
  });
});

it("the picker offers each part once, and none of the stand-ins", async () => {
  expect((await getAllRadicalsAsync(db)).sort()).toEqual(
    sorted("ノ一乙人毋毎氵亻木二亠土忄月青十匕艹ハ目貝頁耂日阝儿元宀火冖口⺌巾冂攵"),
  );
});

describe("the note of the RTK app that the book has to say", () => {
  it("is no primitive, in one kanji or in several", async () => {
    expect(await getPrimitivesForKanjiAsync(db, "一")).toEqual([]);
    const several = await loadPrimitivesForFrames(db, ["一", "飲"]);
    expect(several.get("一")).toEqual([]);
    expect(several.get("飲")).toEqual(await getPrimitivesForKanjiAsync(db, "飲"));
  });

  it("is left out of a keyword, on a kanji and on the tiles of a drill", async () => {
    const keywords = (await getPrimitivesForKanjiAsync(db, "飲")).map((p) => p.keyword);
    expect(keywords).toEqual(["food (old)", "lack"]);
    const tiles = (await loadDecoyPieces(db)).map((piece) => piece.keyword);
    expect(tiles.sort()).toEqual(["food (old)", "lack"]);
  });
});
