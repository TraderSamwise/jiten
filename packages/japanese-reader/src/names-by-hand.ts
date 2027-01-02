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
const NOT_BEHIND: ReadonlyMap<string, RegExp> = new Map([["大輔", /[部務内蔵膳]$/]]);
const NOT_BEFORE: ReadonlyMap<string, RegExp> = new Map([
  ["本田", /^(?:[にへ](?:植|移|定植)|移植|準備|整地)/],
  ["牧野", /^(?:法|組合|改良|管理|で放牧)/],
  ["伸子", /^(?:張|で(?:張|布|反物))/],
  ["晶子", /^(?:径|サイズ|の(?:大きさ|サイズ|成長|粒|径))/],
]);

/** Words for somebody, which have a title themselves: 博士さま, 次男さん, 八幡様 and 一行様. */
const SAID_OF_SOMEBODY = new Set(
  "博士 武士 武人 貴人 達人 賢人 聖人 邦人 大将 家長 国司 公子 大黒 八幡 一行 次男 三男 五男 中間".split(
    " ",
  ),
);

/** A title behind a word, and not 様式, 様々, 君主, 氏族 or 氏名. Nor a profession, as 新人選手 and 宣伝部長 are words. */
const TITLE_BEHIND_WORD =
  /^(?:さん(?!ざん)|ちゃん(?!と)|くん|さま(?!ざま)|先生|君(?![主臨子国王]|が代)|[様樣](?![式々子相態変な])|氏(?![名族神寺])|殿(?![堂様内下])|[嬢孃])/;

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
export const mayBePersonWithTitle = (word: string) =>
  /^\p{Script=Han}{2,}$/u.test(word) && !SAID_OF_SOMEBODY.has(word);

/** Whether a word that can be a person is one between `before` and `behind`: 大作君, and 正子 anywhere. */
export function isPersonHere(word: string, before: string, behind: string): boolean {
  if (TITLE_BEHIND_WORD.test(behind) && mayBePersonWithTitle(word)) return true;
  if (!PERSON_OVER_WORD.has(word)) return false;
  return !NOT_BEHIND.get(word)?.test(before) && !NOT_BEFORE.get(word)?.test(behind);
}
