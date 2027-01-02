/** 指示した is しじ with する, 消すため a form of 消す, and もう食べた no う食, tooth decay. */
import Database from "better-sqlite3";
import { afterAll, describe, expect, it } from "vitest";

import { DICT_DB_PATH, EXT_DB_PATH, hasBothDbs } from "../../../test/dictionary-db";
import { matchBookmarksInHtml } from "./bookmarks";
import {
  applyFuriganaToHtml,
  defaultReaderFuriganaSettings,
  extractSurfacesFromHtml,
  resolveFuriganaBatch,
} from "./furigana";
import { autoLookupWithOffset, selectionLookup } from "./lookup";
import { isNounBeforeSuru, nounBeforeSuru } from "./short-okurigana";
import { cutsFormOfEat } from "./word-and-particle";

describe("a verb spelled like a noun with する", () => {
  it("has that noun in front of its す", () => {
    const forms =
      "した して しました され させ せず せよ せん せざる せしめた すべき すまい すれば すりゃ すら".split(
        " ",
      );
    for (const form of forms) expect(nounBeforeSuru("指示す", `指示${form}`), form).toBe("指示");
    const ofVerb = "す さない さず そう せば すな すなら すと せ".split(" ");
    for (const form of ofVerb) expect(nounBeforeSuru("指示す", `指示${form}`), form).toBeNull();
    expect(["示す", "指し示す", "指示"].map((word) => nounBeforeSuru(word, "指示した"))).toEqual([
      null,
      null,
      null,
    ]);
  });

  const verb = { kana: "さししめす", common: true, isUsual: false };
  const noun = { kana: "しじ", common: true, isUsual: true };
  it.each([
    ["指示した", verb, noun, true],
    ["相対した, the headword of its verb", { ...verb, isUsual: true }, noun, false],
    ["産出した, a rare noun", verb, { ...noun, common: false }, false],
    ["貸出した", { ...verb, kana: "かしだす" }, { ...noun, kana: "かしだし" }, false],
  ])("is that noun or not: %s", (_, asVerb, asNoun, expected) => {
    expect(isNounBeforeSuru(asVerb, asNoun)).toBe(expected);
  });
});

it("tells う食 from the end of a word before 食べる", () => {
  expect(
    ["べた", "べ物", "わない", "っている", "うか", "らった"].every((b) => cutsFormOfEat("う食", b)),
  ).toBe(true);
  expect(["の治療", "を予防", "", "症", "らしい"].some((b) => cutsFormOfEat("う食", b))).toBe(
    false,
  );
  expect(cutsFormOfEat("お食", "べ")).toBe(false);
});

const dict = hasBothDbs ? new Database(DICT_DB_PATH, { readonly: true }) : null;
const ext = hasBothDbs ? new Database(EXT_DB_PATH, { readonly: true }) : null;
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
const levels = { n5: true, n4: true, n3: true, n2: true, n1: true, nonJouyou: true };
const every = { all: true, chars: new Set<string>() };

describe.skipIf(!hasBothDbs)("with the dictionary", () => {
  it.each([
    "もう食[た]べた。",
    "もう食べ物[たべもの]がない。",
    "そういう食べ方[たべかた]だ。",
    "う食[しょく]の治療[ちりょう]。",
    "はっきりと指示[しじ]しました。",
    "指示[しじ]された。",
    "指示[しじ]すべきだ。",
    "指示[しじ]すれば。",
    "脱出[だっしゅつ]せんとする。",
    "脱出[だっしゅつ]せざるをえない。",
    "風邪[かぜ]を伝染[うつ]すなよ。",
    "脱出[だっしゅつ]したい。",
    "病気[びょうき]に感染[かんせん]して。",
    "描写[びょうしゃ]しつつ。",
    "本[ほん]を貸出[かしだ]した。",
    "相対[あいたい]して。",
    "火[ひ]を消[け]すため。",
    "必[かなら]ず消[け]すように。",
    "怒[いか]りを表[あらわ]すため。",
    "敬意[けいい]を表[ひょう]する。",
    "敬意[けいい]を表[ひょう]すりゃ。",
    "風邪[かぜ]を感染[うつ]さないで。",
    "血[ち]が噴出[ふきだ]す。",
    "血[ち]が噴出[ふきだ]そうとする。",
    "血[ち]が噴出[ふきだ]すなら。",
    "経営[けいえい]を立直[たてなお]したい。",
  ])("the page has %s", async (page) => {
    const html = `<p>${page.replace(/\[.*?\]/g, "")}</p>`;
    const options = { includeNames: false, includeCounters: false };
    const surfaces = extractSurfacesFromHtml(html, every);
    const found = await resolveFuriganaBatch(surfaces, wrap(dict!), wrap(ext!), options);
    const painted = applyFuriganaToHtml(html, new Map(Object.entries(found)), every, {
      ...defaultReaderFuriganaSettings,
      sourceDefault: true,
      ruleLevels: { ...defaultReaderFuriganaSettings.ruleLevels, matchAnyKanji: levels },
    });
    const read = painted.replace(/<ruby[^>]*>(.*?)<rt>(.*?)<\/rt><\/ruby>/g, "$1[$2]");
    expect(read.replace(/<[^>]*>/g, "")).toBe(page);
  });

  it.each([
    ["指し示す", "指示しました。", null],
    ["指示", "指示しました。", "指示"],
    ["移す", "感染した。", null],
    ["移す", "感染さないで。", "感染さない"],
    ["抜け出す", "脱出すべきだ。", null],
    ["脱出", "脱出すべきだ。", "脱出"],
  ])("a saved %s is marked so in %s, without furigana too: %s", async (saved, text, marked) => {
    const ids = dict!.prepare("SELECT entry_id FROM kanji WHERE text = ?").pluck().all(saved);
    const { placements } = await matchBookmarksInHtml(wrap(dict!), `<p>${text}</p>`, {
      version: saved,
      hasEntryId: (id) => ids.includes(id),
    });
    const spans = placements.flatMap(({ run, spans }) =>
      spans.map(([start, length]) => run.slice(start, start + length)),
    );
    expect(spans).toEqual(marked === null ? [] : [marked]);
  });

  it.each([
    ["はっきりと|指示しました。", "しじ"],
    ["部屋から|脱出したい。", "だっしゅつ"],
    ["病気に|感染している。", "かんせん"],
    ["本を|貸出した。", "かしだす"],
    ["火を|消すため", "けす"],
    ["風邪を|感染さないで", "うつす"],
    ["指示|すべきだ。", "すべき"],
    ["|指示すればいい", "しじ"],
  ])("a tap on %s answers %s, and so does a drag", async (marked, reading) => {
    const text = marked.replace("|", "");
    const at = marked.indexOf("|");
    const [tapped] = await autoLookupWithOffset(text, at, wrap(dict!), wrap(ext!));
    expect(tapped.entries[0].kana[0].text).toBe(reading);
    const dragged: string[] = [];
    await selectionLookup(
      tapped.matchedText,
      wrap(dict!),
      ({ entries }) => dragged.push(entries[0].kana[0].text),
      { prefix: text.slice(0, at), suffix: text.slice(at + tapped.matchedText.length) },
    );
    expect(dragged[0]).toBe(reading);
  });
});
