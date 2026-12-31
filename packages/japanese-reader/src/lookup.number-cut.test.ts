/** No answer begins inside a number and runs on past it: 二人 is not in 十二人. */
import Database from "better-sqlite3";
import { afterAll, describe, expect, it } from "vitest";

import { DICT_DB_PATH, EXT_DB_PATH, hasBothDbs } from "../../../test/dictionary-db";
import { autoLookupWithOffset, selectionLookup, smartLookupWithOffset } from "./lookup";

const open = (path: string) => (hasBothDbs ? new Database(path, { readonly: true }) : null);
const dict = open(DICT_DB_PATH);
const ext = open(EXT_DB_PATH);
afterAll(() => {
  dict?.close();
  ext?.close();
});

const wrap = (db: Database.Database) => ({
  getAllAsync: async <T>(sql: string, params: unknown[] = []) =>
    db.prepare(sql).all(...params) as T[],
  getFirstAsync: async <T>(sql: string, params: unknown[] = []) =>
    (db.prepare(sql).get(...params) as T) ?? null,
});

/** What a tap on each character of the count between the bars answers. */
async function taps(marked: string, lookup = smartLookupWithOffset): Promise<string[]> {
  const [before, count, after] = marked.split("|");
  const answers: string[] = [];
  for (let at = before.length; at < before.length + count.length; at++) {
    const [result] = await lookup(before + count + after, at, wrap(dict!), wrap(ext!));
    answers.push(result.matchedText);
  }
  return answers;
}

/** The words of a drag over what is between the bars. */
async function drag(marked: string): Promise<string[]> {
  const [prefix, selected, suffix] = marked.split("|");
  const words: string[] = [];
  await selectionLookup(selected, wrap(dict!), (result) => words.push(result.matchedText), {
    prefix,
    suffix,
    extendedDb: wrap(ext!),
  });
  return words;
}

describe.skipIf(!hasBothDbs)("a count inside a larger number", () => {
  it.each([
    ["3.|5倍|の速さ", ["5", "倍"]],
    ["もう|何十人|も", ["何十", "何十", "人"]],
    ["|数十人|いる", ["数十", "数十", "人"]],
    ["|幾千年|も", ["幾千", "幾千", "年"]],
    ["彼は|十何人|かの", ["十", "何", "人"]],
    ["|十数人|が", ["十数", "十数", "人"]],
    ["|５千円|も", ["５千円", "５千円", "５千円"]],
    ["|三千円札|で", ["三千円", "三千円", "三千円", "札"]],
    ["|七三郎|との対抗", ["七三", "七三", "郎"]],
  ])("is no answer to a tap in %s", async (marked, answers) => {
    expect(await taps(marked)).toEqual(answers);
  });

  it.each([
    ["もう何十|人|もの", ["人"]],
    ["百万|方マイル|の", ["方", "マイル"]],
    ["三百六十|五日休まず|に", ["十五", "日", "休まずに"]],
  ])("is no word of the drag in %s", async (marked, words) => {
    expect(await drag(marked)).toEqual(words);
  });

  it("is no name either where names are looked up as well", async () => {
    expect(await taps("憲法第|百三条|に", autoLookupWithOffset)).toEqual(["百", "三", "条"]);
  });

  it("is the answer to a drag over that and no more", async () => {
    expect((await drag("会議は十|二人|の役員で"))[0]).toBe("二人");
  });
});

describe.skipIf(!hasBothDbs)("a word that no number runs into", () => {
  it.each([
    ["生徒が|二人|いる", ["二人", "二人"]],
    ["|二十歳|の春", ["二十歳", "二十歳", "二十歳"]],
    ["|百万円|を", ["百万円", "百万円", "百万円"]],
    ["|七五三|の日", ["七五三", "七五三", "七五三"]],
    ["午後|三時|に", ["三時", "三時"]],
    ["J2|千葉|の監督", ["千葉", "千葉"]],
    ["大手4|百貨店|が", ["百貨店", "百貨店", "百貨店"]],
    ["二|億万長者|の", ["億万長者", "億万長者", "億万長者", "億万長者"]],
    ["４|四半期|連続", ["四半期", "四半期", "四半期"]],
    ["トップ10|一覧|", ["一覧", "一覧"]],
    ["１．|一般的|な", ["一般的", "一般的", "一般的"]],
    ["終わった.|5倍|の", ["5倍", "5倍"]],
    ["万一|何か|あれば", ["何か", "何か"]],
    ["参加人数|二人|で", ["二人", "二人"]],
    ["目を閉じて百|数えて|", ["数えて", "数えて", "数えて"]],
    ["|何一つ|ない", ["何一つ", "何一つ", "何一つ"]],
  ])("is whole in %s", async (marked, answers) => {
    expect(await taps(marked)).toEqual(answers);
  });
});
