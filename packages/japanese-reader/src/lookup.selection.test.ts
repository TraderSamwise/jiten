/**
 * What a drag selection is answered with.
 *
 * Selecting 展開 in チェーン展開の新古書店 answered チェーン展開: the expansion
 * step runs first and returns on its first hit, so a selection that is itself a
 * word never got asked about. A drag says where the word ends.
 *
 * These run the shipping function. The cases in lib/smart-lookup.test.ts
 * re-implement the walk to check its shape, which cannot see this.
 */
import Database from "better-sqlite3";
import { afterAll, describe, expect, it } from "vitest";

import { DICT_DB_PATH, EXT_DB_PATH, hasBothDbs } from "../../../test/dictionary-db";
import {
  autoSelectionLookup as autoSelection,
  selectionLookup,
  smartLookupWithOffset,
} from "./lookup";

async function autoSelectionLookup(
  dict: ReturnType<typeof wrap>,
  text: string,
  prefix: string,
  suffix: string,
) {
  return autoSelection(text, dict, wrap(ext!), { prefix, suffix });
}

const dict = hasBothDbs ? new Database(DICT_DB_PATH, { readonly: true }) : null;
const ext = hasBothDbs ? new Database(EXT_DB_PATH, { readonly: true }) : null;
afterAll(() => {
  dict?.close();
  ext?.close();
});

const wrap = (db: Database.Database) => ({
  async getAllAsync<T>(sql: string, params?: unknown[]): Promise<T[]> {
    return db.prepare(sql).all(...(params ?? [])) as T[];
  },
  async getFirstAsync<T>(sql: string, params?: unknown[]): Promise<T | null> {
    return (db.prepare(sql).get(...(params ?? [])) as T) ?? null;
  },
});

async function select(text: string, prefix = "", suffix = ""): Promise<string[]> {
  const out: string[] = [];
  await selectionLookup(text, wrap(dict!), (result) => out.push(result.matchedText), {
    prefix,
    suffix,
    extendedDb: wrap(ext!),
  });
  return out;
}

describe.skipIf(!hasBothDbs)("a selection that is itself a word", () => {
  it("is answered with itself, first", async () => {
    expect(await select("展開", "チェーン", "の新古書店")).toEqual(["展開", "チェーン展開"]);
  });

  it("keeps the longer word as the second answer, not the only one", async () => {
    expect(await select("べた", "食", "。")).toEqual(["べた", "食べた"]);
  });

  // A one-character drag is not a boundary anybody drew: the reader emits a
  // selection for a single character, and the expansion is what it is for.
  it("does not apply to a one-character drag", async () => {
    expect(await select("意", "注", "にも程がある")).toEqual(["注意"]);
    expect(await select("本", "日", "の文化")).toEqual(["日本"]);
  });

  it("does not repeat itself when nothing longer is there", async () => {
    expect(await select("散歩", "の", "に誘わ")).toEqual(["散歩"]);
  });
});

/** Every answer as span and headword: "なった 成る". */
async function answers(text: string, prefix = "", suffix = ""): Promise<string[]> {
  const out: string[] = [];
  await selectionLookup(
    text,
    wrap(dict!),
    ({ matchedText, entries }) =>
      out.push(`${matchedText} ${entries[0].kanji[0]?.text ?? entries[0].kana[0].text}`),
    { prefix, suffix, extendedDb: wrap(ext!) },
  );
  return out;
}

describe.skipIf(!hasBothDbs)("a drag does not inflect what never inflects", () => {
  it.each([
    ["きゅうかくをみる", "", "", "きゅうかく 嗅覚"],
    ["手が自由になった", "急に", "。その", "なった 成る"],
    ["何をやっても同じ", "ものなら", "事だと", "やって 遣る"],
    ["すればよかったと", "大人しく", "思って", "よかった 良い"],
    ["到底人に好かれる", "おれは", "性で", "好かれる 好く"],
  ])("in %s", async (text, prefix, suffix, expected) => {
    expect(await answers(text, prefix, suffix)).toContain(expected);
  });

  it("still answers a drag over one word with that word", async () => {
    expect((await answers("きゅうかく", "犬の", "をみる"))[0]).toBe("きゅうかく 嗅覚");
  });

  // Their tags do not say how they inflect, or not that they do.
  it.each([
    ["", "信ずれば", "救われる", "信ずれば 信ずる"],
    ["理解", "し得た", "", "し得た し得る"],
    ["", "人気のあった", "店", "人気のあった 人気のある"],
    ["それは", "ひどすぎた", "と思う", "ひどすぎた 酷すぎる"],
    ["まだ", "早すぎた", "", "早すぎた 早過ぎる"],
    ["それを", "なし得た", "人", "なし得た なし得る"],
    ["そう", "ざあました", "わね", "ざあました ざます"],
    ["行く", "って言った", "のに", "って言った って言う"],
  ])("%s[%s]%s keeps the word", async (prefix, text, suffix, expected) => {
    expect((await answers(text, prefix, suffix))[0]).toBe(expected);
  });

  it.each([
    ["元気そうでした", "そうでした そうです"],
    ["まだ学生でしてね", "でして です"],
    ["でございましょう", "でございましょう で御座います"],
  ])("keeps %s", async (text, expected) => {
    expect(await answers(text)).toContain(expected);
  });

  it("knows でした as the past of です", async () => {
    expect(await answers("だいぶの山奥でした", "それは", "。案内して")).toContain("でした です");
  });
});

describe.skipIf(!hasBothDbs)("a tap on です and でございます", () => {
  it.each([
    ["だいぶの山奥|でした。", "でした", "です"],
    ["左様|でございました。", "でございました", "でございます"],
    ["問題|でございません。", "でございません", "でござる"],
    ["はい、|そうでした。", "そうでした", "そうです"],
    ["英語で|しましょう", "しましょう", "する"],
    ["好い|んでしょう", "んでし", "のです"],
  ])("in %s", async (marked, span, reading) => {
    const at = marked.indexOf("|");
    const text = marked.replace("|", "");
    const [tapped] = await smartLookupWithOffset(text, at, wrap(dict!), wrap(ext!));
    expect([tapped.matchedText, tapped.entries[0].kana[0].text]).toEqual([span, reading]);
  });
});

describe.skipIf(!hasBothDbs)("auto mode, which is what a drag actually runs", () => {
  // The reader's default mode calls autoSelectionLookup, not selectionLookup,
  // and nothing covered it until review pointed that out.
  it("answers the selection first there too", async () => {
    const results = await autoSelectionLookup(wrap(dict!), "展開", "チェーン", "の新古書店");
    expect(results.map((r) => r.matchedText)).toEqual(["展開", "チェーン展開"]);
  });
});

describe.skipIf(!hasBothDbs)("a selection that is not a word", () => {
  it("still reaches past its edges", async () => {
    expect(await select("色い", "茶", "シャツ")).toEqual(["茶色い"]);
    expect(await select("くもない", "若", "という")).toEqual(["若くもない"]);
  });

  it("still walks a long selection word by word", async () => {
    expect(await select("若くもないというのに姿", "", "勢がよく")).toEqual([
      "若くもない",
      "というのに",
      "姿勢",
    ]);
  });
});
