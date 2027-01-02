/** JTN-313: a place is proved by its second entry, 新宿 by 新宿駅, for a tap, a drag and the furigana. */
import Database from "better-sqlite3";
import { afterAll, describe, expect, it } from "vitest";

import { DICT_DB_PATH, EXT_DB_PATH, hasBothDbs } from "../../../test/dictionary-db";
import type { ReaderSqlDb } from "./backend";
import { resolveFuriganaBatch } from "./furigana";
import { autoLookupWithOffset, autoSelectionLookup, smartLookupWithOffset } from "./lookup";
import { readingsOfPlaces } from "./place-names";
import type { LookupResult } from "./types";

const wrap = (db: Database.Database): ReaderSqlDb => ({
  getAllAsync: async <T>(sql: string, params: unknown[] = []) =>
    db.prepare(sql).all(...params) as T[],
  getFirstAsync: async <T>(sql: string, params: unknown[] = []) =>
    (db.prepare(sql).get(...params) as T) ?? null,
});

describe("the second entry of a place", () => {
  const db = new Database(":memory:");
  afterAll(() => void db.close());
  db.exec("CREATE TABLE names (id INTEGER PRIMARY KEY, kanji TEXT, kana TEXT)");
  for (const [kanji, kana] of [
    ["新宿駅", "しんじゅくえき"],
    ["波子駅", "はしえき"],
    ["熱海市", "あたみし"],
    ["今船駅", "いまふねえき"],
    ["今治市", "いまばりし"],
    ["品川駅", "しながわえき"],
    ["本町区", "ほんちょうく"],
    ["本町駅", "ほんまちえき"],
  ])
    db.prepare("INSERT INTO names (kanji, kana) VALUES (?, ?)").run(kanji, kana);
  const place = (kana: string) => ({ kana, nameType: "place,surname" });
  const proven = async (
    name: string,
    listed: { kana: string; nameType: string; freq?: number }[],
  ) => (await readingsOfPlaces(wrap(db), new Map([[name, listed]]))).get(name);

  it("says which of the readings it is", async () => {
    expect(await proven("新宿", [place("あらじゅく"), place("しんじゅく")])).toBe("しんじゅく");
    expect(await proven("本町", [place("ほんちょう"), place("ほんまち")])).toBeUndefined();
    expect(await proven("新宿", [place("あらじゅく")])).toBeUndefined();
    expect(await proven("青山", [place("あおやま")])).toBeUndefined();
  });

  it("is not enough for a station that is a given name or begins with 今, but for a city", async () => {
    const given = (kana: string) => ({ kana, nameType: "fem" });
    expect(await proven("波子", [given("なみこ"), place("はし")])).toBeUndefined();
    expect(await proven("熱海", [given("あつみ"), place("あたみ")])).toBe("あたみ");
    expect(await proven("今船", [place("いまふね")])).toBeUndefined();
    expect(await proven("今治", [place("いまばり")])).toBe("いまばり");
  });

  it("is not asked where people were seen with the name", async () => {
    expect(await proven("品川", [{ ...place("しながわ"), freq: 28 }])).toBeUndefined();
  });

  it("fails as no place", async () => {
    const closed: ReaderSqlDb = {
      getAllAsync: () => Promise.reject(new Error("closed")),
      getFirstAsync: () => Promise.reject(new Error("closed")),
    };
    expect((await readingsOfPlaces(closed, new Map([["新宿", [place("しんじゅく")]]]))).size).toBe(
      0,
    );
  });
});

const dict = hasBothDbs ? new Database(DICT_DB_PATH, { readonly: true }) : null;
const ext = hasBothDbs ? new Database(EXT_DB_PATH, { readonly: true }) : null;
afterAll(() => {
  dict?.close();
  ext?.close();
});

describe.skipIf(!hasBothDbs)("a place without a count", () => {
  const show = ({ lookupKind, matchedText, nameMatches, entries }: LookupResult) =>
    lookupKind === "name"
      ? `${matchedText} ${nameMatches?.[0]?.kana}`
      : `${matchedText} (${entries[0]?.kana[0]?.text})`;
  const tap = async (marked: string, lookup = autoLookupWithOffset) => {
    const at = marked.indexOf("|");
    return show((await lookup(marked.replace("|", ""), at, wrap(dict!), wrap(ext!)))[0]);
  };

  it.each([
    ["彼女は|新宿まで歩いた。", "新宿 しんじゅく"],
    ["彼女は新|宿まで歩いた。", "新宿 しんじゅく"],
    ["東京の|池袋にいる。", "池袋 いけぶくろ"],
    ["|熱海へ行く。", "熱海 あたみ"],
    ["|帯広に住む。", "帯広 おびひろ"],
    ["|麹町六番町の家。", "麹町 こうじまち"],
    ["|向島の堤を歩く。", "向島 むこうじま"],
    ["|新宿駅で会う。", "新宿駅 しんじゅくえき"],
    // 昨日 stands alone, and 施 and 赤 do not.
    ["昨日|新宿に行った。", "新宿 しんじゅく"],
    ["施|薬院の医者。", "施薬 (せやく)"],
    ["赤|坂城の復旧。", "坂 (さか)"],
    ["彼らは|今船に乗っている。", "今 (いま)"],
    ["|波子は笑った。", "波 (なみ)"],
  ])("a tap in %s is %s", async (marked, expected) => {
    expect(await tap(marked)).toBe(expected);
  });

  it("is no name in word mode, as before", async () => {
    expect(await tap("彼女は|新宿まで歩いた。", smartLookupWithOffset)).toBe("新 (しん)");
  });

  it.each([
    ["新宿", "新宿 しんじゅく"],
    ["品川", "品川 しながわ"],
    ["諸葛亮", "諸葛亮 しょかつりょう, ジューガー・リャン"],
    ["波子", "波 (なみ)"],
    ["日本", "日本 (にほん)"],
    ["虎ノ門", "虎ノ門 とらのもん"],
    ["市ヶ谷", "市ヶ谷 いちがや"],
    ["自由が丘", "自由が丘 じゆうがおか"],
    ["家の前", "家 (いえ)"],
  ])("a drag over exactly %s is %s", async (name, expected) => {
    const around = { prefix: "昨日", suffix: "に行った。" };
    const found = await autoSelectionLookup(name, wrap(dict!), wrap(ext!), around);
    expect(show(found[0])).toBe(expected);
  });

  it("a drag over 明日来 of 明日来る is no name", async () => {
    const found = await autoSelectionLookup("明日来", wrap(dict!), wrap(ext!), {
      suffix: "るかな",
    });
    expect(found.map(show)).toEqual(["明日 (あした)", "来る (くる)"]);
  });

  it("is read so on the page with names, and not at all without", async () => {
    const places = {
      新宿: "しんじゅく",
      池袋: "いけぶくろ",
      向島: "むこうじま",
      自由が丘: "じゆうがおか",
      寿町: "ことぶきちょう",
      波子: "なみこ",
    };
    const asked = [...Object.keys(places)];
    const [withNames, without] = await Promise.all(
      [true, false].map((includeNames) =>
        resolveFuriganaBatch(asked, wrap(dict!), wrap(ext!), { includeNames }),
      ),
    );
    for (const [name, reading] of Object.entries(places)) {
      expect(withNames[name]?.reading).toBe(reading);
      expect(without[name]).toBeUndefined();
    }
  });
});
