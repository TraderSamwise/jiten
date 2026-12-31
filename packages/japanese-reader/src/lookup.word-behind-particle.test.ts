import Database from "better-sqlite3";
import { afterAll, describe, expect, it } from "vitest";

import { DICT_DB_PATH, EXT_DB_PATH, hasBothDbs } from "../../../test/dictionary-db";
import type { ReaderSqlDb } from "./backend";
import { autoLookupWithOffset, selectionLookup, smartLookupWithOffset } from "./lookup";

const dict = hasBothDbs ? new Database(DICT_DB_PATH, { readonly: true }) : null;
const ext = hasBothDbs ? new Database(EXT_DB_PATH, { readonly: true }) : null;
afterAll(() => {
  dict?.close();
  ext?.close();
});
const wrap = (db: Database.Database): ReaderSqlDb => ({
  async getAllAsync<T>(sql: string, params?: unknown[]): Promise<T[]> {
    return db.prepare(sql).all(...(params ?? [])) as T[];
  },
  async getFirstAsync<T>(sql: string, params?: unknown[]): Promise<T | null> {
    return (db.prepare(sql).get(...(params ?? [])) as T) ?? null;
  },
});

/** What a tap finds on each character in brackets, once each, the same in both modes. */
async function taps(sentence: string) {
  const [before, part] = sentence.split(/[[\]]/);
  const text = sentence.replace(/[[\]]/g, "");
  const answers = [];
  for (const lookup of [autoLookupWithOffset, smartLookupWithOffset]) {
    const found = new Set<string>();
    for (let i = 0; i < part.length; i++) {
      const [top] = await lookup(text, before.length + i, wrap(dict!), wrap(ext!));
      found.add(top.matchedText);
    }
    answers.push([...found]);
  }
  expect(answers[0]).toEqual(answers[1]);
  return answers[0];
}

describe.skipIf(!hasBothDbs)("a particle behind a noun, and a word in kana", () => {
  it.each([
    ["彼女[はいつも]笑っている。", ["は", "いつも"]],
    ["彼[はとても]面白い。", ["は", "とても"]],
    ["私[はこの]本が好きだ。", ["は", "この"]],
    ["彼女[はまだ]来ない。", ["は", "まだ"]],
    ["人[はここ]にいる。", ["は", "ここ"]],
    ["庭に犬[がいる]。", ["が", "いる"]],
    ["家に誰か友人[がいます]。", ["が", "います"]],
    ["時間[はない]。", ["は", "ない"]],
    ["値段[はいくら]ですか。", ["は", "いくら"]],
    ["彼[はまったく]知らない。", ["は", "まったく"]],
    ["それ[はいい]考えだ。", ["それは", "いい"]],
    ["彼ら[はいつ]来ますか。", ["は", "いつ"]],
    ["Ｔｏｍ[はいつも]笑っている。", ["は", "いつも"]],
    ["彼女[はいま]も笑っている。", ["は", "いま"]],
    ["勉強する[ことは]大切だ。", ["こと", "は"]],
    ["休む[ことはなかった]。", ["ことはなかった"]],
    ["医者[になった]。", ["に", "なった"]],
    ["友達[になって]ください。", ["に", "なって"]],
    ["彼[はもう]来た。", ["は", "もう"]],
    ["スマホ[はどう]？", ["は", "どう"]],
    ["今日[のうち]に帰る。", ["の", "うち"]],
    ["彼[のせい]だ。", ["の", "せい"]],
    ["車の中[にあった]。", ["に", "あった"]],
    ["天気[はいい]。", ["は", "いい"]],
    ["明日[はくる]？", ["は", "くる"]],
    ["今日[はさむい]。", ["は", "さむい"]],
    ["仕事[はやめた]。", ["は", "やめた"]],
    ["電気[がついた]。", ["が", "ついた"]],
    ["見て[はいけない]。", ["は", "いけない"]],
    ["猫[はいる]？", ["は", "いる"]],
    ["彼[はいった]。", ["は", "いった"]],
    ["私[はいらない]。", ["は", "いらない"]],
    ["彼[にない]のは時間だ。", ["に", "ない"]],
    ["問題[はこう]です。", ["は", "こう"]],
    ["今日[はむしろ]寒い。", ["は", "むしろ"]],
    ["私[はいとこ]と来た。", ["は", "いとこ"]],
  ])("%s", async (sentence, words) => {
    expect(await taps(sentence)).toEqual(words);
  });

  it.each([
    ["東京[には]いない。", ["には"]],
    ["私[にとって]も大事だ。", ["にとって"]],
    ["父は学生[でした]。", ["でした"]],
    ["本当[でしょうか]。", ["でしょうか"]],
    ["俺[もう]帰る。", ["もう"]],
    ["彼[とても]いい人だよ。", ["とても"]],
    ["昨日[はなした]ことだけど。", ["はなした"]],
    ["今日[はしって]きた。", ["はしって"]],
    ["風呂[はいる]ね。", ["はいる"]],
    ["先生[がた]がいる。", ["がた"]],
    ["返事は「[はい]」だ。", ["はい"]],
    ["彼は学生[である]。", ["である"]],
    ["昨日[はなした]人。", ["はなした"]],
    ["毎日[はやく]起きる。", ["はやく"]],
    ["日本[にぎやか]だね。", ["にぎやか"]],
    ["今日[はがき]出した？", ["はがき"]],
    ["今日[でかける]？", ["でかける"]],
    ["前の道[とおった]？", ["とおった"]],
    ["酒[のみます]か。", ["のみます"]],
    ["薬[のんだ]？", ["のんだ"]],
    ["靴[はいて]外に出な。", ["はいて"]],
    ["俺[はなす]の苦手。", ["はなす"]],
    ["荷物[はこぶ]の手伝って。", ["はこぶ"]],
    ["バイク[のって]みたい。", ["のって"]],
    ["風邪[はやって]るね。", ["はやってる"]],
    ["荷物[とどいた]？", ["とどいた"]],
    ["声[でかい]よ。", ["でかい"]],
    ["部屋[におい]取れない。", ["におい"]],
    ["彼女[はなれて]住んでる。", ["はなれて"]],
    ["ドレス[にあって]るよ。", ["にあってる"]],
    ["車[はいれない]よ。", ["はいれない"]],
    ["給料[はいった]ら払うね。", ["はいったら"]],
    ["ベッド[はいった]？", ["はいった"]],
    ["海[はいろう]よ。", ["はいろう"]],
    ["一緒に[いよう]なんて。", ["いよう"]],
    ["靴[はこう]よ。", ["はこう"]],
    ["来月[はたち]になる。", ["はたち"]],
  ])("%s is as it was", async (sentence, words) => {
    expect(await taps(sentence)).toEqual(words);
  });

  it.each([
    ["もう[終わったらしい]よ。", ["終わった", "らしい"]],
    ["彼は学生[だったらしい]。", ["だった", "らしい"]],
    ["忘れて[しまったらしい]。", ["しまった", "らしい"]],
    ["雨[だったらしく]道がぬれている。", ["だった", "らしく"]],
    ["忘れ[ないように]書く。", ["忘れない", "ように"]],
    ["安[いけど]買わない。", ["安い", "けど"]],
    ["安い[けどこれ]は買わない。", ["けど", "これ"]],
    ["忘れませ[んように]。", ["忘れません", "ように"]],
    ["知りません[けどさ]。", ["けど", "さ"]],
    ["知ら[ないように]話す。", ["知らない", "ように"]],
    ["うそを[つくような]人ではない。", ["うそをつく", "よう", "ような"]],
    ["聞いたことも[ないような]話。", ["ない", "よう", "ような"]],
  ])("%s has a border behind the ending", async (sentence, words) => {
    expect(await taps(sentence)).toEqual(words);
  });

  it.each([
    ["[長ったらしい]話だ。", ["長ったらしい"]],
    ["[にくったらしい]やつだ。", ["にくったらしい"]],
    ["[いやみったらしい]言い方。", ["いやみったらしい"]],
    ["私だけ[どきどき]してる。", ["どきどきしてる"]],
    ["[あたらしい]本がほしい。", ["あたらしい"]],
    ["これだけ[どこ]にもない。", ["どこにもない"]],
    ["それが[ひつよう]だ。", ["ひつよう"]],
    ["[じゅうよう]なことだ。", ["じゅうよう"]],
    ["[どうように]考える。", ["どうように"]],
    ["[たいよう]にむかう。", ["たいよう"]],
    ["[せいよう]では違うよ。", ["せいよう"]],
    ["子供[せんよう]だ。", ["せんよう"]],
    ["この[ないよう]でいい？", ["ないよう"]],
    ["幸せを[もたらし]かねない。", ["もたらし"]],
    ["これだけ[どう]見てもおかしい。", ["どう見ても"]],
  ])("%s has none", async (sentence, words) => {
    expect((await taps(sentence))[0]).toEqual(words[0]);
  });

  it("finds the words of a drag too", async () => {
    const found: string[] = [];
    const options = { prefix: "彼女", suffix: "笑っている。", extendedDb: wrap(ext!) };
    await selectionLookup("はいつも", wrap(dict!), (r) => found.push(r.matchedText), options);
    expect(found).toEqual(["は", "いつも"]);
  });
});
