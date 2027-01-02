/**
 * Names whose usual reading the data cannot tell: nobody was seen with 陽斗, so its first entry was ひと, and 正子 is a person
 * on a page, though a word too, しょうし. The furigana and a tap ask this. See reader-lookup-decisions.md.
 */
import { NAME_SEEN_OFTEN } from "./auto-name";

/** Names that nobody, or three people at most, were seen with, by the reading that lists of children's names print for them. */
const USUAL_READING: ReadonlyMap<string, string> = new Map([
  ["陽斗", "はると"],
  ["晴翔", "はると"],
  ["碧斗", "あおと"],
  ["陽大", "ひなた"],
  ["陽仁", "はるひと"],
  ["魁人", "かいと"],
  ["千宙", "ちひろ"],
  ["蓮太郎", "れんたろう"],
  ["陽葵", "ひまり"],
  ["陽和", "ひより"],
  ["彩葉", "いろは"],
  ["柚羽", "ゆずは"],
  ["結彩", "ゆうあ"],
  ["紗菜", "さな"],
  ["咲奈", "さな"],
  ["咲菜", "さな"],
  ["咲来", "さら"],
  ["咲舞", "えま"],
  ["愛舞", "えま"],
  // Of Daibosatsu Pass, and 龍之助 is so too.
  ["竜之助", "りゅうのすけ"],
]);

/**
 * Persons in the kanji of a word that a page hardly ever means, or that is read so as well, 大石 and 山下. Not 光子, 三輪,
 * 順子, 山名, 白石 and 山内, which modern texts have as words too: they are persons only before a title.
 */
const PERSON_OVER_WORD: ReadonlyMap<string, string> = new Map([
  ["正子", "まさこ"],
  ["伸子", "のぶこ"],
  ["愛子", "あいこ"],
  ["晶子", "あきこ"],
  ["和子", "かずこ"],
  ["綾子", "あやこ"],
  ["郁子", "いくこ"],
  ["明美", "あけみ"],
  ["清美", "きよみ"],
  ["清一", "せいいち"],
  ["光一", "こういち"],
  ["大輔", "だいすけ"],
  ["直人", "なおと"],
  ["俊彦", "としひこ"],
  ["勇夫", "いさお"],
  ["竜馬", "りょうま"],
  ["修造", "しゅうぞう"],
  ["本田", "ほんだ"],
  ["藤本", "ふじもと"],
  ["神田", "かんだ"],
  ["大石", "おおいし"],
  ["山下", "やました"],
  ["牧野", "まきの"],
]);

/** Where some of them are the word: 兵部大輔 たいふ, 本田に植える ほんでん, 伸子で張る しんし and 晶子の大きさ しょうし. */
const NOT_BEHIND: ReadonlyMap<string, RegExp> = new Map([
  ["大輔", /[部務内蔵膳法軍]$/],
  ["本山", /[御ご]$/],
  ["十時", /(?:午[前後]|[朝夜晩前後])$/],
  ["牧野", /(?:[町村市県国]営|共同|公共)$/],
]);
const NOT_BEFORE: ReadonlyMap<string, RegExp> = new Map([
  ["本田", /^(?:[にへ](?:植|移|定植)|移植|準備|整地|の(?:雑草|[水土]を)|を耕)/],
  ["神田", /^(?:で(?:稲|お?田植)|の稲[をがは刈穂])/],
  ["牧野", /^(?:法|組合|改良|管理|で放牧|の面積)/],
  ["伸子", /^(?:張|で(?:張|布|反物))/],
  ["晶子", /^(?:径|サイズ|の(?:大きさ|サイズ|成長|粒|径))/],
  ["宮内", /^[殿卿]/],
  ["藤本", /^(?:植物|性)/],
  ["郁子", /^の[実木花]/],
  // A bear cub and a shape. 小熊先生 and 三角君 are persons.
  ["小熊", /^(?:ちゃん|くん|さん)/],
  ["三角", /^(?:さん|くん)/],
  // People are called so too, 二神さん, but with 様 these are gods, a beast, a holy tree and a shrine.
  ...["二神", "三神", "白沢", "白澤", "神木", "本宮"].map((word): [string, RegExp] => [
    word,
    /^(?:様|さま)/,
  ]),
]);

/** Common words that are persons before a title. Any other is the word: 一生君を守る, 正直君には, 照明さん and 英雄様. */
const CALLED_LIKE_COMMON_WORD = new Set(
  (
    "高山 新田 三輪 平野 青山 陽子 根本 中原 川口 二宮 山村 英明 大山 大木 水上 浅見 真理 山川 川原 遠山 難波 水田 内海 下山 " +
    "小口 河原 克明 正則 高見 本山 高原 桑田 田畑 内野 大作 最上 山野 四方 一義 杏子 容子 小竹 下野 米倉 千里 万里 三角 " +
    "直行 俊英 花柳 石神 素子 下地 安保 中元 町村 中道 新居 油井 米蔵 平方 高峰 相場 島内 小形 完治 安住 主計 金石 梨子 川下 " +
    "一元 風太郎 一色 正義 忠義 一男"
  ).split(" "),
);
/** Uncommon ones that are no person even so: words for somebody, 貴人さま, and those that can stand alone, 平生君は. */
const NEVER_CALLED_SO = new Set(
  "武人 貴人 美姫 家長 国司 大黒 五男 平生 七生 万代 千年 年子 太平 高一 牧夫 楫取 松濤 一葉".split(
    " ",
  ),
);

/** A title behind a word, and not 様式, 様々, 様に, 君主, 氏族 or 氏名. Nor a profession, as 新人選手 and 宣伝部長 are words. */
const TITLE_BEHIND_WORD =
  /^(?:さん(?!ざん|さん|ぽ)|ちゃん|くん(?!だり|せい)|さま(?![ざよた])|先生|君(?![主臨子国王]|が代)|[様樣](?![式々子相態変な]|に[^、はも])|氏(?![名族神寺素])|殿(?![堂様内下])|[嬢孃])/;

interface NameRow {
  kanjiForm: string | null;
  kana: string;
  nameType: string | null;
  freq: number | null;
}

/** Whether `kana` is the usual reading of a name that the counts do not know. */
export const isUsualReading = (name: string | null, kana: string) =>
  USUAL_READING.get(name ?? "") === kana;

/** `name` as if people had often been seen with it, if it is the usual reading of a name that the counts do not know. */
export function asSeenToday({ kanjiForm, kana, nameType, freq }: NameRow) {
  if (!isUsualReading(kanjiForm, kana)) return { nameType, freq };
  const type = nameType === "unclass" ? "given" : nameType;
  return { nameType: type, freq: NAME_SEEN_OFTEN, reallySeen: freq };
}

/** How the person is called that a page rather means by `word`, or null. */
export const personOverWord = (word: string) => PERSON_OVER_WORD.get(word) ?? null;

/** Whether `word` can be a person before a title, 大作君 だいさく. One kanji is too often a word, 神さま and 金さん. */
export const mayBePersonWithTitle = (word: string, isCommon: boolean) =>
  /^\p{Script=Han}{2,}$/u.test(word) &&
  (isCommon ? CALLED_LIKE_COMMON_WORD.has(word) : !NEVER_CALLED_SO.has(word));

/** Whether a word that can be a person is one between `before` and `behind`: 大作君, and 正子 anywhere. */
export function isPersonHere(
  word: string,
  before: string,
  behind: string,
  isCommon: boolean,
): boolean {
  if (NOT_BEHIND.get(word)?.test(before) || NOT_BEFORE.get(word)?.test(behind)) return false;
  if (PERSON_OVER_WORD.has(word)) return true;
  return TITLE_BEHIND_WORD.test(behind) && mayBePersonWithTitle(word, isCommon);
}
