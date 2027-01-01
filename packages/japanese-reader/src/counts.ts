/**
 * The reading of a count that is no word of the dictionary: 18歳 じゅうはっさい, 三冊 さんさつ.
 *
 * It is the number up to its last digit and the reading that the counter has with that digit,
 * so nothing is read by rule but where the two meet. See docs/reader-lookup-decisions.md.
 */
import type { ReaderSqlDb } from "./backend";
import { isOfNumber, kanjiNumeralReading, NUMERAL, numberInKanji } from "./numerals";
import type { ReaderDictEntry } from "./types";

/** 数 and 幾, and 二三 "two or three". */
const VAGUE_NUMBER = /^(?:[数數幾]|[一二三四五六七八九]{2})/;

const NOT_A_COUNT = new RegExp(
  `[枝子宿]$|^[一二三四五六七八九十][勝戸]$|${VAGUE_NUMBER.source}男$`,
);

/** The counters whose every count from 11 to 999 was checked. A wrong reading is worse than none. */
const COUNTERS: Record<string, string> = {
  年: "ねん",
  歳: "さい",
  才: "さい",
  円: "えん",
  人: "にん",
  分: "ふん",
  世紀: "せいき",
  度: "ど",
  代: "だい",
  名: "めい",
  番: "ばん",
  回: "かい",
  冊: "さつ",
  号: "ごう",
  倍: "ばい",
  本: "ほん",
  枚: "まい",
  個: "こ",
  点: "てん",
  匹: "ひき",
  階: "かい",
  時間: "じかん",
  週間: "しゅうかん",
  ヶ月: "かげつ",
  ヵ月: "かげつ",
  カ月: "かげつ",
  ケ月: "かげつ",
  か月: "かげつ",
  箇月: "かげつ",
  個月: "かげつ",
  台: "だい",
  秒: "びょう",
  種類: "しゅるい",
  棟: "とう",
  夜: "や",
  軒: "けん",
  杯: "はい",
  足: "そく",
  羽: "わ",
  頭: "とう",
  体: "たい",
  種: "しゅ",
  巻: "かん",
  社: "しゃ",
  脚: "きゃく",
  首: "しゅ",
  戸: "こ",
  畳: "じょう",
};
/** Those of them that are words as well, 足 and 頭, and so no counter in 世界一足が速い and 第一頭. */
const ALSO_A_WORD = "軒杯足羽頭体種巻社脚首戸畳";
export const isAlsoAWord = (counter: string) => ALSO_A_WORD.includes(counter);
/** Where the table has the plain sound, さんけん, さんそく and さんわ. */
const THREE: Record<string, string> = { 軒: "さんげん", 足: "さんぞく", 羽: "さんば" };
/** Whether `reading` of a count is voiced as さんぞく is, where the dictionary has さんそく first. */
const isVoicedAsThree = (reading: string, counter: string) =>
  counter in THREE && reading.endsWith(THREE[counter].slice(1));
/**
 * Whether a count is said as `counted`, though the dictionary has `listed` first: はっぽん behind はちほん, and さんぞく
 * behind さんそく. But しちにん is as good as ななにん.
 */
export const isSaidAsCounted = (
  counted: string,
  listed: string,
  { counter, counterReading }: Pick<CountOnPage, "counter" | "counterReading">,
) =>
  (listed.endsWith(counterReading) && counted.includes("っ")) || isVoicedAsThree(counted, counter);
/** 何 changes the sound behind it as 三 does, but for 何羽 なんわ. */
const BEHIND_NAN: Record<string, string> = {
  本: "ぼん",
  匹: "びき",
  杯: "ばい",
  軒: "げん",
  足: "ぞく",
  分: "ぷん",
  階: "がい",
};

/** Counters that are only read by themselves behind a number, 三 and けん. No count of them was checked. */
const BY_ITSELF: Record<string, string> = {
  話: "わ",
  色: "しょく",
  床: "しょう",
  問: "もん",
  位: "い",
  条: "じょう",
  項: "こう",
  国: "こく",
  丈: "じょう",
  等: "とう",
  基: "き",
  尾: "び",
  品: "ひん",
  型: "がた",
  間: "けん",
  町: "ちょう",
  弾: "だん",
  語: "ご",
  音: "おん",
  節: "せつ",
  石: "こく",
  片: "へん",
  児: "じ",
  城: "じょう",
};
/** 何話した, 五分の一位, 五万位 くらい, 幾条 いくすじ, 大八等 and PS5等 など, and 三石, a place, where 三百石 is rice. */
const NOT_BY_ITSELF: Record<string, RegExp> = {
  話: /\|(?:し(?!か)|さ[なずせれ]|せ[るばなま]|そう|す(?!べて)|っ)/,
  位: /(?:の.|[万億]|[\u4e00-\u9fff][数數])\|/,
  色: /幾\|/,
  条: /幾\|/,
  石: /[^十百千万]\|/,
  等: /(?:(?![第勲二三四五六七八九十百])[\u4e00-\u9fff].|[、，・A-Za-zＡ-Ｚａ-ｚ][0-9０-９一二三四五六七八九十百]+)\|/,
};
/** 世界一足が速い, 万一家が燃えたら and 安全第一床に注意: the 一 is of the word in front. */
const WORD_IN_ONE =
  /(?:(?<![0-9０-９〇一二三四五六七八九十百千何数])万|唯|世界|日本|統|均|単|随|画|純|択|逐)一$|再三$/;
const AFTER_FIRST = /第一\|[足床音頭城色国]/;
/** Counters whose usual reading is right as it is, and that 何 なん and 数 すう stand before. */
const AS_USUAL = "便曲箱段泊章字桁票件里尺寸艘隻輛騎丁頁";
/** No count: 何足りない, 何巻いてるの, 何位置, 何段取り, 何頭に来てるの and 何首突っ込んでるの. */
const NO_COUNTER_BUT = new RegExp(
  "^(?:足(?:[りるしすせさっ引]|を引)|巻[いくきけっ]|曲(?:が[りるっられろ]|[げるっ])|畳[んむみめ]|泊(?:ま(?!で)|[めっ])|問[いうえっ題]|" +
    "頭(?:に[来き入]|痛)|尾け|基[にづ]|話が違|首(?:[突振都相輪]|かし|にな)|体[操験育重力調格型]|羽[織目]|位置|件名|戸[惑締]|" +
    "段[取ボ落差]|品(?:[定質]|が[なよ])|床[掃屋]|里帰|丁寧|字幕|便[利所箋秘]|章魚|音[楽声色]|弾[いくけむきこっ]|間(?:に合|違)|" +
    "国[民語家際]|型[番通]|節[約電]|片[付方手]|城[下跡]|条[件約文例]|石[碑像])",
);

/** Not in the counter table, where 番 would win over 番組 and 番地. They never change their sound. */
const UNCHANGING = new Set(["番", "号"]);

const ONE_TO_TEN = "一二三四五六七八九十";
const ANY_COUNTER = `(${Object.keys(COUNTERS)
  .sort((a, b) => b.length - a.length)
  .join("|")})`;
const ANY_NUMBER =
  "([0-9０-９〇一二三四五六七八九十百千万億兆][0-9０-９,，〇一二三四五六七八九十百千万億兆]*)";
const COUNT = new RegExp(ANY_NUMBER + ANY_COUNTER, "g");
const ONLY_COUNT = new RegExp(`^${ANY_NUMBER}${ANY_COUNTER}$`);
const COUNTER_NEXT = new RegExp(`^${ANY_COUNTER}`);
/** 何マイル and 数ペニー. Not 何トンボ and 何センチメンタル. */
const UNITS =
  "(?:キロ|ミリ|センチ(?!メンタル)|メートル|マイル|フィート|ヤード|インチ|エーカー|ヘクタール|グラム|トン(?![ボネカガ])|ポンド|オンス|リットル|" +
  "カロリー|ワット|ボルト|ドル(?!フィン)|セント|ペニー|ペンス|ユーロ|ルーブル|パーセント|ページ|ブロック|[かカヵヶケ]国|区画|株(?!式))";
/** Not 何色 なにいろ, 何国, 何語, 何等, 何家, 何町, 何話した and 数珠つなぎ. */
const BEHIND_WHAT = new RegExp(
  `^(?:[${AS_USUAL}羽軒頭社杯脚巻体種戸畳床足問位項基尾品首間条節片丈弾]|話(?!し(?!か)|さ[なずせれ]|せ|そう|す(?!べて)|っ)|${UNITS})`,
);
/** 数 is すう before these too, 数町 and 数か国. */
const BEHIND_SOME = /^[町国色型城児音石]/;

export interface CountOnPage {
  start: number;
  end: number;
  /** In kanji, however the page writes it. */
  number: string;
  counter: string;
  /** How the counter is read on its own. */
  counterReading: string;
  /** 五歳 in 十四、五歳 is no count by itself. */
  isRestOfRange: boolean;
}

/**
 * Where a number goes on over the bar between two characters. It does not in 3|四半期, １．|一般的,
 * 万一|何か and 十|数える: 何, 数 and 幾 are of a number beside a power of ten only.
 */
const NUMBER_GOES_ON = new RegExp(
  [
    "[0-9０-９〇一二三四五六七八九十百千万億]\\|[0-9０-９十百千万億]",
    "[〇一二三四五六七八九十百千万億]\\|[〇一二三四五六七八九]",
    "[0-9０-９][.．]\\|[0-9０-９]",
    "[何数數幾]\\|[十百千万億]",
    "[十百千万億]\\|([何幾]|[数數](?![えへ]))",
  ].join("|"),
);

/** A number, the one before it and the comma between them: 五 is fifteen in 十四、五歳. */
const RANGE =
  /([0-9０-９〇一二三四五六七八九十百千万億兆]+)[、,，・]([0-9０-９〇一二三四五六七八九十百千万億][0-9０-９,，〇一二三四五六七八九十百千万億]*)$/;
const POWERS = ["", "十", "百", "千", "万", "億"];

/** Whether `number` only goes on from the end of the one before: 十四、五, 百四、五十. Not 二、三 or 10、11. */
export function isRestOfRange(before: string, number: string): boolean {
  const [, first, second] = RANGE.exec(before + number) ?? [];
  if (!first || second !== number) return false;
  if (/兆./.test(first)) return true;
  const [, power, last] =
    /([十百千万億])([一二三四五六七八])$/.exec(numberInKanji(first) ?? "") ?? [];
  // In 十四、五万 the 万 is of both.
  const [, next, nextPower] =
    /^([二三四五六七八九])([十百千]?)[万億]?$/.exec(numberInKanji(second) ?? "") ?? [];
  return (
    ONE_TO_TEN.indexOf(next) === ONE_TO_TEN.indexOf(last) + 1 &&
    POWERS.indexOf(nextPower) < POWERS.indexOf(power)
  );
}

/**
 * Whether the span begins inside a number and runs on past it: 二人 in 十二人, 5倍 in 3.5倍,
 * 十人 in 何十人, 三人 in 十二、三人. That is a smaller count than the page has. 二 and 十二 stay inside the number.
 */
export function beginsInsideNumber(before: string, span: string): boolean {
  if ([...span].every(isOfNumber)) return false;
  const [number] = /^([0-9０-９]+|[一二三四五六七八九十百千]+)/.exec(span) ?? [];
  return (
    NUMBER_GOES_ON.test(`${before.slice(-2)}|${span}`) ||
    (!!number && isRestOfRange(before, number))
  );
}

/**
 * What may begin in the counter and run on behind the count, 番組 in 3番組 and 年間 in 20年間. If one is a
 * common word it is no count. 目, 中 and 頃 are of the whole count: 十二人目 is not 人目, the public
 * eye, 10人中 not 人中, in public, and 2005年頃 not 年頃, of age. 月間 is no word in 六ヶ月間.
 */
export function wordsOutOfCounter(counter: string, behind: string): string[] {
  const after = /^(?![目中頃])[\u4e00-\u9fff]{0,3}/.exec(behind)?.[0] ?? "";
  return [...after].map((_, to) => counter + after.slice(0, to + 1));
}

/** Whether how `surface` stands between others can matter: it has a number in it, or a counter in front. */
export function concernsCount(surface: string): boolean {
  return (
    NUMERAL.test(surface) ||
    surface.startsWith("何") ||
    COUNTER_NEXT.test(surface) ||
    surface in BY_ITSELF
  );
}

/** Whether the 一 that `before` ends in is of a word in front of `counter`, 世界一 and 第一. */
const isOfWordInOne = (before: string, counter: string) =>
  WORD_IN_ONE.test(before) || AFTER_FIRST.test(`${before}|${counter}`);

/** How a counter is read by itself behind a number that is not read with it, 人 in 何百人. */
export function counterBehindNumber(
  before: string,
  surface: string,
  behind: string,
): string | null {
  // Ａ社 and ボーイング社.
  if (surface === "社" && /[A-Za-zＡ-Ｚａ-ｚァ-ヶー]$/.test(before)) return COUNTERS[surface];
  if (!isOfNumber(before.slice(-1))) return null;
  const reading = COUNTERS[surface];
  if (reading && !isAlsoAWord(surface)) return reading;
  if (isOfWordInOne(before, surface)) return null;
  if (NOT_BY_ITSELF[surface]?.test(`${before}|${behind}`)) return null;
  if (/[何数數]$/.test(before) && NO_COUNTER_BUT.test(surface + behind)) return null;
  return reading ?? BY_ITSELF[surface] ?? null;
}

/** 何軒 なんげん, 何足 なんぞく and 何階 なんがい, which the table has with the plain sound. */
export function readingOfHowMany(surface: string): string | null {
  const voiced = surface[0] === "何" && BEHIND_NAN[surface.slice(1)];
  return voiced ? `なん${voiced}` : null;
}

/** The same with its sound behind 何, for the page: 本 ぼん in 何本. */
export function counterOnPage(before: string, surface: string, behind: string): string | null {
  const reading = counterBehindNumber(before, surface, behind);
  return (reading && before.endsWith("何") && BEHIND_NAN[surface]) || reading;
}

/**
 * The count that says whether `name` can be one: itself, and 三本 for 数本 and 二三本, which the counter table does
 * not have. Not 十勝, 二戸 and 三宿, which are places, nor 数子, 二三枝 and 幾男, who are people. But 六男 is the sixth son.
 */
export function countLikeName(name: string): string | null {
  if (NOT_A_COUNT.test(name)) return null;
  const [, number, counter] =
    /^([数數幾何]|[一二三四五六七八九十百千万億]+)([^一二三四五六七八九十百千万億]+)$/.exec(name) ??
    [];
  if (!number) return null;
  return VAGUE_NUMBER.test(number) ? `三${counter}` : name;
}

/** Whether `name` begins with a number that is read by itself, 数 in 数本 and 二 in 二三年. */
export function beginsWithVagueNumber(name: string): boolean {
  return VAGUE_NUMBER.test(name);
}

/** Whether `count` goes on from the number in front: 三間 in 二、三間 and 五間 in 四五間, but not 八代 in 浩一、八代. */
export function goesOnFromNumber(before: string, count: string): boolean {
  if (/[数數何幾〇一二三四五六七八九十百千万億]$/.test(before)) return true;
  const [last] = /[一二三四五六七八](?=[、,，]$)/.exec(before) ?? [];
  return !!last && ONE_TO_TEN.indexOf(count[0]) === ONE_TO_TEN.indexOf(last) + 1;
}

/** The counter that `text` begins with. */
export function counterAtStart(text: string): string | null {
  return COUNTER_NEXT.exec(text)?.[0] ?? null;
}

/** The same behind 何 なん and 数 すう, which are read so before more counters than were checked. */
export function counterBehindWhat(text: string): string | null {
  const counter = counterAtStart(text);
  if (counter && !isAlsoAWord(counter)) return counter;
  return NO_COUNTER_BUT.test(text) ? null : (BEHIND_WHAT.exec(text)?.[0] ?? null);
}

/** What follows 二方面 and 二大将, where 一方|面積, 一方|面と向かって and 一大|将棋 are more words than could be named. */
const ENDS_HERE = "(?=$|[のをはがにへもでや]|と(?!向|む)|から|まで|\\P{L})";
/**
 * Words whose first kanji a number in front takes for its own, as 二部, 四大, 三世 and 4分 are listed or counted. But 一部|屋根, 四大|会計,
 * 九大|学長, 一言|語る, 二世|代表, 十分|野外 and 一方|面白い are cut where they should be.
 */
const NUMBERED_WORD = new RegExp(
  "^(?:部(?:屋(?![根外内台敷号上形])|門(?![下外限前])|隊(?![員列])|署(?!名)|分(?![かけ科]))|大(?:会(?![談議見社計派場戦館長食合頭])|陸(?![軍上橋])|学(?![問説長派部生園者都寮会術友食]))|" +
    `時限(?![りるら定度界])|(?:方面|大将)${ENDS_HERE}|種族|` +
    "世(?:代(?![表理わ])|帯(?!刀|同(?![居士時])))|言語(?![らりるれろっ気尾])|種目(?![立新標的安障]|を引|に見)|球団(?![子体])|分野(?![球菜原外心性営次党良]))",
  "u",
);
const ENDS_IN_NUMBER = /[0-9０-９〇一二三四五六七八九十百千何数]$/;

/** Whether `span` is a number and the first kanji of such a word: 2部 in 2部屋, 4大 in 4大会 and 4分 in 4分野. */
export function cutsNumberedWord(span: string, behind: string): boolean {
  return (
    ENDS_IN_NUMBER.test(span.slice(0, -1)) &&
    NUMBERED_WORD.test(span.slice(-1) + behind.slice(0, 3))
  );
}

/** 何部屋ありますか and 何段階ですか, but 何大学, 何大陸 and 何方面 are なに. */
export const countsWithWhat = (text: string) =>
  text.startsWith("段階") || (NUMBERED_WORD.test(text) && !/^(?:大[学陸将]|方面)/.test(text));

/** How a number is read by itself before a counter or 割る, 四 in 四分の一: よん, and not し as the word. 数夜 is すうや. */
export function numberBeforeCounter(surface: string, behind: string): string | null {
  // 数億, and 数軒.
  if (/^[数數]$/.test(surface)) {
    const isMore = BEHIND_SOME.test(behind) && !NO_COUNTER_BUT.test(behind);
    const isCount = /^[十百千万億兆]/.test(behind) || NUMBERED_WORD.test(behind) || isMore;
    return isCount || counterBehindWhat(behind) ? "すう" : null;
  }
  const room =
    behind.startsWith("部屋") && { 一: "ひと", 二: "ふた" }[numberInKanji(surface) ?? ""];
  if (room) return room;
  // As in 四時 and 九時.
  const hour = behind.startsWith("時限") && { 四: "よ", 九: "く" }[numberInKanji(surface) ?? ""];
  if (hour) return hour;
  if (!COUNTER_NEXT.test(behind) && !/^割[るれ]/.test(behind) && !NUMBERED_WORD.test(behind))
    return null;
  const number = numberInKanji(surface);
  return number && kanjiNumeralReading(number);
}

/** 三時頃, 何時頃, ７時半頃 and 中旬頃. */
const POINT_IN_TIME =
  /(?:[0-9０-９〇一二三四五六七八九十百千何](?:世紀|年代|[ヶヵカケか箇]月|[年月日時分歳才週代])(?:半|過ぎ)?|[上中下]旬|元年|[月年代](?:初め|始め|末|半ば))$/;

/** What stands behind minutes, where 五分 by itself is ごぶ and 十分 じゅうぶん. ほど only behind 五 and 十: 一分ほど減る is いちぶ. */
const BEHIND_MINUTES =
  /^(?:間(?!に合|違|隔を)|前(?!向|もって|進)|後(?!悔|ろ|退)|以内|おき|ごと|毎|近く(?!で)|足らず)/;
/** 打率三割五分前後, 三十七度五分ほど and 一寸五分以内: a tenth of what stands in front. */
const TENTH_OF = /[割度寸尺厘]$/;
const ABOUT = /^(?:前後|以内|近く|足らず|ほど|程)/;
const MINUTES_TO_TEN =
  "いっぷん にふん さんぷん よんぷん ごふん ろっぷん ななふん はっぷん きゅうふん じゅっぷん".split(
    " ",
  );
const IN_MONTH = /^(?:末|[上中下]旬)/;

/** How a count in kanji that is a word as well is read here: 五分 in 五分間, and 一月 in 一月末. Else null. */
export function countInPlace(word: string, before: string, behind: string): string | null {
  if (word === "一月") return IN_MONTH.test(behind) ? "いちがつ" : null;
  const [, front, last] = /^([二三四五六七八九十]*)([一二三四五六七八九十])分$/.exec(word) ?? [];
  if (!last || (TENTH_OF.test(before) && ABOUT.test(behind))) return null;
  const isMinutes =
    BEHIND_MINUTES.test(behind) ||
    (/[五十]/.test(last) && /^(?:ほど|程)/.test(behind)) ||
    (/あと$/.test(before) && /^(?:で|だ|しか|の(?![0-9０-９〇一二三四五六七八九十]))/.test(behind));
  const inFront = front && kanjiNumeralReading(front);
  return isMinutes && inFront !== null
    ? `${inFront}${MINUTES_TO_TEN[ONE_TO_TEN.indexOf(last)]}`
    : null;
}

/**
 * 後 is ご and 間 is かん right behind a length of time: 二日後, 半年間, 一時間半後. Not in 一番後ろ or 二人の間. And 頃 is ごろ,
 * 末 まつ in ６月末, and 付 づけ in 10日付.
 */
export function readingBehindTime(before: string, char: string): string | null {
  if (char === "頃") return POINT_IN_TIME.test(before) ? "ごろ" : null;
  if (char === "末")
    return /[0-9０-９〇一二三四五六七八九十何](?:年|月)$/.test(before) ? "まつ" : null;
  if (char === "付") return /[0-9０-９〇一二三四五六七八九十何]日$/.test(before) ? "づけ" : null;
  const isTime =
    /[0-9０-９〇一二三四五六七八九十百千万億何数數幾半](世紀|年|[ヶヵカケか箇個]?月|週間|日|時間|分|秒)半?$/;
  // 半分後で is あとで, half of it later.
  if (!isTime.test(before) || (char === "後" && before.endsWith("半分"))) return null;
  return { 後: "ご", 間: "かん" }[char] ?? null;
}

/** Whether `kana` behind a suffix begins no longer word: ご and に in 二日後に, not のちに, and not うしろ in 後ろ. */
export function isParticleBehindSuffix(kana: string): boolean {
  return /^([のがをにはへともでや]|から)$/.test(kana);
}

/** 第2 in 第21回 and 中1 in 中15人: a word that ends inside a number in digits. */
export function endsInsideNumber(span: string, after: string): boolean {
  return /[0-9０-９]$/.test(span) && /^[0-9０-９]/.test(after) && ![...span].every(isOfNumber);
}

/** ５０ in ５００ and １５ in １５００. What ends with the number is a part of it, 500 of 1500, and so is one digit. */
export function stopsInsideDigits(span: string, after: string): boolean {
  return /^[0-9０-９]{2,}$/.test(span) && /^[0-9０-９]/.test(after);
}

/** 中3, the third year of middle school, in 50人中3人: a word that ends inside a count. */
export function endsInsideCount(text: string, start: number, end: number): boolean {
  if (!NUMERAL.test(text.slice(start + 1, end))) return false;
  const count = countAt(text, end - 1);
  return !!count && count.start > start && count.end > end;
}

/** 6割 in 6割る2 and ６割れば: a number is divided there, and 割 is no tenth. */
export function endsInsideDivision(span: string, after: string): boolean {
  return DIVIDED.test(span) && /^[るれ]/.test(after);
}
const DIVIDED = new RegExp(`${NUMERAL.source}割$`);

/** Whether the span runs from a sum of money into する, ３００円|しない "costs less": 円 is no noun that takes it, as 勉強 is. */
export function joinsSumAndSuru(text: string, start: number, end: number): boolean {
  for (let yen = text.indexOf("円", start); yen >= 0 && yen + 1 < end; ) {
    const behind = text.slice(yen + 1, yen + 3);
    if (isOfNumber(text[yen - 1] ?? "") && /^(?:し(?!か)|す[るれ])/.test(behind)) return true;
    yen = text.indexOf("円", yen + 1);
  }
  return false;
}

/** 足りる, 足す, 巻く and 畳む, but not 一足しかない, 三足すべて, 二足さがる, 三巻くらい and 三畳みたい. */
const BEGINS_ANOTHER = new RegExp(
  "^(?:足(?:[りるらせ]|し(?!か)|す(?![べぐごきて])|さ(?=[なれせ]))|巻(?:い(?=[たてちま])|く(?!らい)|き(?!ちん|っと|り)|け(?=[るばたな]))|" +
    "畳(?:[んむめ]|み(?!たい|ん))|体[操験育重力調格型]|羽織|戸[惑締])",
);
/** Whether `counter` begins a verb or a word with what is behind it: 二十足らず, あと５足りない, 二巻きする and 三畳んだ. */
export const beginsAnotherWord = (counter: string, behind: string) =>
  isAlsoAWord(counter) && BEGINS_ANOTHER.test(counter + behind.slice(0, 4));

/** The count that is all of `surface`. */
export function countOf(surface: string): CountOnPage | null {
  const count = ONLY_COUNT.test(surface) ? countAt(surface, 0) : null;
  return count?.end === surface.length ? count : null;
}

/** The count that the character at `at` is part of, unless its number is not all there or not one. */
export function countAt(text: string, at: number): CountOnPage | null {
  for (const match of text.matchAll(COUNT)) {
    const [written, run, counter] = match;
    const end = match.index + written.length;
    if (at >= end) continue;
    // 1,500円 is one number, but 2,3人 is two or three.
    const digits = numberInKanji(run) ? run : run.slice(run.search(/[^,，]*$/));
    const start = end - counter.length - digits.length;
    const number = numberInKanji(digits);
    if (at < start || !number) return null;
    const before = text.slice(0, start);
    // 何百人, 何一人 and 数10人. But 数 is of 日数 in 日数四週間.
    if (/[何幾]$/.test(before)) return null;
    if (/[数數]$/.test(before) && !/^[一二三四五六七八九]/.test(digits)) return null;
    // 3.5倍 and 1・25倍.
    if (/[0-9０-９〇一二三四五六七八九十百千万億][.．・]?$/.test(before)) return null;
    // 1、500円 and 一、五〇〇円.
    const isGroup = /^[0-9０-９〇一二三四五六七八九]{3}(?![0-9０-９〇一二三四五六七八九])/.test(
      digits,
    );
    if (isGroup && /[0-9０-９〇一二三四五六七八九][,，、]$/.test(before)) return null;
    // 40分の1, 五万分一 and 百万分率 are fractions, but 十五分一〇秒 and 十分一人で are not.
    const isFraction =
      /^([のノ][0-9０-９〇一二三四五六七八九十百千万億]|率|一(?![〇つ\u4e00-\u9fff]))/;
    if (counter === "分" && isFraction.test(text.slice(end))) return null;
    if (isAlsoAWord(counter) && isOfWordInOne(before + digits, counter)) return null;
    if (beginsAnotherWord(counter, text.slice(end))) return null;
    // 二戸 and 八戸 are places, and 戸 is no more than こ with names off.
    if (counter === "戸" && /^[一二三四五六七八九]$/.test(digits)) return null;
    // 3種目 is three events, and not the third kind.
    if (isAlsoAWord(counter) && cutsNumberedWord(digits + counter, text.slice(end))) return null;
    // Minutes have no 第, so 分 is of 分団 in 第2分団.
    if (counter === "分" && before.endsWith("第")) return null;
    return {
      start,
      end,
      number,
      counter,
      counterReading: COUNTERS[counter],
      isRestOfRange: isRestOfRange(before, digits),
    };
  }
  return null;
}

/** How the counter is read with each of 1 to 10, or null where that is not known. */
export async function readingsToTen(
  { counter, counterReading }: Pick<CountOnPage, "counter" | "counterReading">,
  extDb: ReaderSqlDb,
  lookupOnce: (word: string) => Promise<ReaderDictEntry[]>,
): Promise<string[] | null> {
  const numbers = [...ONE_TO_TEN];
  if (UNCHANGING.has(counter)) {
    return numbers.map((number) => kanjiNumeralReading(number) + counterReading);
  }
  // The table has no 分 either, but the dictionary has １分 to １０分.
  if (counter === "分") {
    const words = [..."１２３４５６７８９", "１０"].map((number) => lookupOnce(`${number}分`));
    const readings = (await Promise.all(words)).map((entries) => {
      const kana = entries.flatMap((entry) => entry.kana.map(({ text }) => text));
      // じゅっぷん rather than じっぷん, as the table has it with every counter.
      return kana.find((text) => /[ふぷ]ん$/.test(text))?.replace(/^じっ/, "じゅっ");
    });
    return readings.every((reading) => reading !== undefined) ? readings : null;
  }
  const spelled = counter === "才" ? "歳" : counter.replace(/^[ヵカケか箇個]月$/, "ヶ月");
  const rows = await extDb.getAllAsync<{ number_kanji: string; reading: string }>(
    `SELECT number_kanji, reading FROM counter_readings WHERE counter_kanji = ? AND counter_reading = ?`,
    [spelled, counterReading],
  );
  const known = new Map(rows.map((row) => [row.number_kanji, row.reading]));
  if (THREE[counter]) known.set("三", THREE[counter]);
  return numbers.every((number) => known.has(number)) ? numbers.map((n) => known.get(n)!) : null;
}

/** 二十四 and さい: にじゅうよん up to the last digit, then what 四歳 is. */
export function readingOfCount(number: string, counter: string, toTen: string[]): string | null {
  const last = number.slice(-1);
  const front = number.slice(0, -1);
  const digit = ONE_TO_TEN.indexOf(last);
  if (digit >= 0) {
    if (!front) return toTen[digit];
    // ひとり and ふたり, but じゅういちにん and じゅうににん.
    const reading = counter === "人" && digit < 2 ? ["いちにん", "ににん"][digit] : toTen[digit];
    return kanjiNumeralReading(front) + reading;
  }
  const whole = kanjiNumeralReading(number);
  if (!whole) return null;
  // 百 changes as 六 does, ろっぴき and ひゃっぴき, and 千 and 万 as 三, さんびき and せんびき.
  const asSix = last === "百" || last === "億";
  const [, joint, rest] =
    (asSix ? /^ろ([くっ])(.+)$/ : /^さ(ん)(.+)$/).exec(toTen[asSix ? 5 : 2]) ?? [];
  // 億 before a sound that changes is not sure, and 千階 is not せんがい as 三階 is さんがい.
  if (!joint || (last === "億" && joint === "っ") || (counter === "階" && joint === "ん"))
    return null;
  return whole.slice(0, -1) + joint + rest;
}

export async function readCount(
  count: CountOnPage,
  extDb: ReaderSqlDb,
  lookupOnce: (word: string) => Promise<ReaderDictEntry[]>,
): Promise<string | null> {
  const toTen = await readingsToTen(count, extDb, lookupOnce);
  return toTen && readingOfCount(count.number, count.counter, toTen);
}

/** Counters that the dictionary does not tag as one. */
const UNTAGGED =
  /^(円|分|世紀|番|号|週|秒|月|時|文?字|里|割|匁|丈|尋|角|辺|進|方|夫|戦|言|パーセント)/;

/**
 * Whether a count can go on so behind 十, 百, 千, 万 or 億. 円 does in 千円, 貨 does not in 百貨店.
 * 葉 is for leaves, but 千葉 is the place.
 */
export async function startsWithCounter(
  text: string,
  lookupOnce: (word: string) => Promise<ReaderDictEntry[]>,
): Promise<boolean> {
  if (text.startsWith("葉")) return false;
  if (UNTAGGED.test(text)) return true;
  for (let length = 1; length <= Math.min(3, text.length); length++) {
    const entries = await lookupOnce(text.slice(0, length));
    if (
      entries.some(({ senses }) => senses.some(({ partOfSpeech }) => partOfSpeech.includes("ctr")))
    )
      return true;
  }
  return false;
}
