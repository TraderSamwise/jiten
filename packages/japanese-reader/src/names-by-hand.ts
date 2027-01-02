/**
 * Names whose usual reading the data cannot tell: nobody was seen with 陽斗, so its first entry was ひと, and 正子 is a person
 * on a page, though a word too, しょうし. The furigana and a tap ask this. See reader-lookup-decisions.md.
 */
import { NAME_SEEN_OFTEN, TITLE } from "./auto-name";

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
 * Persons in the kanji of a word that no text has, or that is read so as well, 大石 and 山下. 立花, 武夫, 純一, 麻衣 and
 * 山中 are words in the texts, and only a title makes persons of them.
 */
const PERSON_OVER_WORD: ReadonlyMap<string, string> = new Map([
  ["正子", "まさこ"],
  ["伸子", "のぶこ"],
  ["愛子", "あいこ"],
  ["晶子", "あきこ"],
  ["光子", "みつこ"],
  ["和子", "かずこ"],
  ["綾子", "あやこ"],
  ["順子", "じゅんこ"],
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
  ["三輪", "みわ"],
  ["大石", "おおいし"],
  ["山下", "やました"],
  ["山内", "やまうち"],
  ["山名", "やまな"],
  ["白石", "しらいし"],
  ["牧野", "まきの"],
]);

/** Words for somebody, which have a title themselves: 博士さま, 次男さん, 八幡様 and 一行様. */
const SAID_OF_SOMEBODY = new Set(
  "博士 武士 武人 貴人 達人 賢人 聖人 邦人 大将 家長 国司 公子 大黒 八幡 一行 次男 三男 五男 中間".split(
    " ",
  ),
);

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
  return { nameType: nameType === "unclass" ? "given" : nameType, freq: NAME_SEEN_OFTEN };
}

/** Whether a page means the person by `word`, though the dictionary has a word in the same kanji. */
export const isPersonOverWord = (word: string, kana: string) => PERSON_OVER_WORD.get(word) === kana;

/** Whether `word` can be a person before a title, 大作君 だいさく. One kanji is too often a word, 神さま and 金さん. */
export const mayBePersonWithTitle = (word: string) =>
  /^\p{Script=Han}{2,}$/u.test(word) && !SAID_OF_SOMEBODY.has(word);

/** Not behind a profession, as 新人選手 and 宣伝部長 are words. */
export const hasTitleBehind = (behind: string) => TITLE.test(behind);
