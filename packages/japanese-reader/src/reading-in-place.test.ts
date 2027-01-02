/** One spelling that is two words is read by what stands around it, on the page and on a tap. */
import Database from "better-sqlite3";
import { afterAll, describe, expect, it } from "vitest";

import { DICT_DB_PATH, EXT_DB_PATH, hasBothDbs } from "../../../test/dictionary-db";
import { applyFuriganaToHtml, extractSurfacesFromHtml, resolveFuriganaBatch } from "./furigana";
import { defaultReaderFuriganaSettings } from "./furigana-types";
import { autoLookupWithOffset } from "./lookup";

/** The word behind the bar, how it is read there in the dictionary form, and the kana over its kanji. */
const PLACES: [text: string, word: string, over: string][] = [
  ["重い扉が音もなく|開いた。", "あく", "あ"],
  ["父は黙って窓を|開けた。", "あける", "あ"],
  ["霧が晴れて視界が|開けた。", "ひらける", "ひら"],
  ["昨夜から雪が|降ります。", "ふる", "ふ"],
  ["冷たい雨が朝から|降った。", "ふる", "ふ"],
  ["次の駅で電車を|降りた。", "おりる", "お"],
  ["妹は隣町の高校に|通っている。", "かよう", "かよ"],
  ["家の前を馬車が|通った。", "とおる", "とお"],
  ["長いトンネルを|通って学校に着く。", "とおる", "とお"],
  ["弟が|通う小さな学校だ。", "かよう", "かよ"],
  ["医者に言われて煙草はもう|止めた。", "やめる", "や"],
  ["角の手前で車を|止めた。", "とめる", "と"],
  ["大学で長い実験を|行った。", "おこなう", "おこな"],
  ["弟と町へ|行った。", "いく", "い"],
  ["朝早く駅前を|行った。", "いく", "い"],
  ["式の|後、写真を撮った。", "あと", "あと"],
  ["彼女は|金の腕輪をはめた。", "きん", "きん"],
  ["旅に出る|金は足りる。", "かね", "かね"],
  ["代表が遺憾の意を|表した。", "あらわす", "あらわ"],
  ["細かい数は次の|表に示す。", "ひょう", "ひょう"],
  ["祭りで|表の通りに人が多い。", "おもて", "おもて"],
  ["日程を下の|表の通り、変更する。", "ひょう", "ひょう"],
  ["戸棚に|空の瓶が並ぶ。", "から", "から"],
  ["見上げた|空は青い。", "そら", "そら"],
  ["祭りは|年に三回ある。", "ねん", "ねん"],
  ["変な|風に笑うな。", "ふう", "ふう"],
  ["窓から冷たい|風が入る。", "かぜ", "かぜ"],
  ["骨董屋が高い|値をつけた。", "ね", "ね"],
  ["同じ|種の鳥が多い。", "しゅ", "しゅ"],
  ["袋の中の|種を庭に埋めた。", "たね", "たね"],
  ["借金の|額が増えた。", "がく", "がく"],
  ["汗が|額を流れた。", "ひたい", "ひたい"],
  ["冬の朝に起きるのは|辛い。", "つらい", "つら"],
  ["この料理はとても|辛い。", "からい", "から"],
  ["兄は|辛いものが好きだ。", "からい", "から"],
  ["見ているのは|辛いものがある。", "つらい", "つら"],
  ["村は損害を大きく|被った。", "こうむる", "こうむ"],
  ["矢が|的に当たった。", "まと", "まと"],
  ["妹はもう|床に入った。", "とこ", "とこ"],
  ["猫が|床で寝ている。", "ゆか", "ゆか"],
  ["先生の指導の|下で学ぶ。", "もと", "もと"],
  ["机の|下で猫が鳴く。", "した", "した"],
  ["ガスの|臭いは消えた。", "におい", "にお"],
  ["この|臭い靴を捨てろ。", "くさい", "くさ"],
  ["議長は野党の要求を|退けた。", "しりぞける", "しりぞ"],
  ["庭の柿が赤く|熟した。", "じゅくす", "じゅく"],
  ["ここから|何マイルありますか。", "なん", "なん"],
  ["店は|数ブロック先だ。", "すう", "すう"],
  ["兄は風呂に|入り、すぐに寝た。", "はいる", "はい"],
  ["台所の水道は|開けたままだ。", "あける", "あ"],
  ["賊は|辛くも山へ逃げた。", "からくも", "から"],
  ["この汁をもっと|辛くしてください。", "からい", "から"],
  ["妹は少し|後れて着いた。", "おくれる", "おく"],
  ["母の|側に立って歌う。", "そば", "そば"],
  ["弟は敵の|側についた。", "がわ", "がわ"],
  ["子供は横へ|退いた。", "どく", "ど"],
  ["友達が部屋に|入りました。", "はいる", "はい"],
  ["彼は九州の|出だ。", "で", "で"],
  ["ニューヨークの５番|街で買った。", "", "がい"],
  ["村は|大論争になった。", "", "だい"],
  ["家の|大廊下を歩く。", "", "おお"],
  ["客の|御意見を聞く。", "", "ご"],
  ["客に|御提灯を見せる。", "", "お"],
  ["丸い|形をした石。", "かたち", "かたち"],
  ["アッという|間の出来事だ。", "あっというま", "ま"],
  ["川のこちら|側に家がある。", "がわ", "がわ"],
  ["母は年より|若くなった。", "わかい", "わか"],
  ["冬の雨の中、馬車から|降りた。", "おりる", "お"],
  ["粉雪のホームに|降りた。", "おりる", "お"],
  ["窓を|開けば川が見える。", "ひらく", "ひら"],
  ["朝には庭の花が|開いた。", "ひらく", "ひら"],
  ["門はまだ|開かない。", "あく", "あ"],
  ["長い橋を馬車で|通った。", "とおる", "とお"],
  ["案が会議に|通った。", "とおる", "とお"],
  ["声が震えるのを|止められない。", "とめる", "と"],
  ["兄の出ていくのを|止めた。", "とめる", "と"],
  ["甘い物を食べるのを|止めた。", "やめる", "や"],
  ["南極へ|行った研究者に会う。", "いく", "い"],
  ["港を見学に|行った。", "いく", "い"],
  ["手術を無事に|行った。", "おこなう", "おこな"],
  ["昨日、|金が足りなくて困った。", "かね", "かね"],
  ["彼は|金や銀行の話が嫌いだ。", "かね", "かね"],
  ["この輪は|金でできている。", "きん", "きん"],
  ["祭りの|表の行列を見た。", "おもて", "おもて"],
  ["桜の|空の下で昼寝をする。", "そら", "そら"],
  ["妹の生まれた|年に三人で越した。", "とし", "とし"],
  ["その|年二度目の雪だ。", "とし", "とし"],
  ["湿った|風に髪が揺れる。", "かぜ", "かぜ"],
  ["妹は祖母の|側につきっきりだ。", "そば", "そば"],
  ["掃いた|側から葉が落ちる。", "そばから", "そば"],
  ["教わる|側から見た話だ。", "がわ", "がわ"],
  ["血糖の|値が高い。", "あたい", "あたい"],
  ["魚の|値が高い。", "ね", "ね"],
  ["辛くない、|辛いのが好きだ。", "からい", "から"],
  ["ピザが|辛い。", "からい", "から"],
  ["食べるのも|辛い。", "つらい", "つら"],
  ["仕事が|辛い。帰りにカレーを買う。", "つらい", "つら"],
  ["「昔はよかった」|的に話す。", "", "てき"],
  ["わたし|的にはこれでよい。", "", "てき"],
  ["|床にはいろいろな箱がある。", "ゆか", "ゆか"],
  ["|床にはいつくばって鍵を探す。", "ゆか", "ゆか"],
  ["|床を並べて眠る。", "とこ", "とこ"],
  ["署名の|下に印を押す。", "した", "した"],
  ["ちょっと|退いてちょうだい。", "どく", "ど"],
  ["朝には潮が|退いた。", "ひく", "ひ"],
  ["兵はみな後ろへ|退いた。", "しりぞく", "しりぞ"],
  ["夜に|入り、風が出た。", "いり", "い"],
];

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

describe.skipIf(!hasBothDbs)("one spelling, two words", () => {
  it.each(PLACES)("the page and a tap read %s as %s", async (marked, word, over) => {
    const at = marked.indexOf("|");
    const text = marked.replace("|", "");
    const html = `<p>${text}</p>`;
    const surfaces = extractSurfacesFromHtml(html, every);
    const found = await resolveFuriganaBatch(surfaces, wrap(dict!), wrap(ext!), {});
    const page = applyFuriganaToHtml(html, new Map(Object.entries(found)), every, {
      ...defaultReaderFuriganaSettings,
      sourceDefault: true,
      ruleLevels: { ...defaultReaderFuriganaSettings.ruleLevels, matchAnyKanji: levels },
    });
    // The ruby tags gone, what stands over the kanji is in front of what follows it.
    const plain = page.replace(/<ruby[^>]*>(.*?)<rt>(.*?)<\/rt><\/ruby>/g, "$1($2)");
    expect(plain.replace(/<[^>]+>/g, "")).toContain(`${text[at]}(${over})`);
    if (!word) return;
    const [tapped] = await autoLookupWithOffset(text, at, wrap(dict!), wrap(ext!));
    expect(tapped.entries[0].kana[0].text).toBe(word);
  });
});
