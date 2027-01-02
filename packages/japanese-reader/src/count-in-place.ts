/**
 * A count in kanji that is a word as well: 五分 is ごふん in 五分待つ and ごぶ in 五分五分, 一日 ついたち in 五月一日. What
 * stands around it tells. Counted in "Counts that a rarer word takes" in docs/reader-lookup-decisions.md.
 */
import { ONE_TO_TEN } from "./counts";
import { kanjiNumeralReading } from "./numerals";

const NUMBER = "0-9０-９〇一二三四五六七八九十";

/** What stands behind minutes. ほど only behind 五 and 十: 一分ほど減る is いちぶ. */
const BEHIND_MINUTES =
  /^(?:間(?!に合|違|隔を)|前(?!向|もって|進)|後(?!悔|ろ|退)|以内|おき|ごと|毎|近く(?!で)|足らず)/;
/** 打率三割五分前後, 三十七度五分ほど and 一寸五分以内: a tenth of what stands in front. 一両一分 is money. */
const TENTH_OF = /[割度寸尺厘両]$/;
const ABOUT = /^(?:前後|以内|近く|足らず|ほど|程)/;
const MINUTES_TO_TEN =
  "いっぷん にふん さんぷん よんぷん ごふん ろっぷん ななふん はっぷん きゅうふん じゅっぷん".split(
    " ",
  );
/** What is done for some minutes, or after them, whatever the number. */
const TAKES_MINUTES = new RegExp(
  "^(?:待[ちつたっ]|遅[れく]|おくれ|かか[るりっら]|掛か|経[つったち過]|た(?:つ|っ[たて])|くださ|下さ|" +
    "も(?:たた|経|かか|しない|すると|待|走|歩|遅)|と(?:たた|経|かか|しない)|しか(?:な[いか]|かか|待|残|あり)|だけ(?:待|休|時間|歩|走)|" +
    "(?:くらい|ぐらい|ばかり)(?:で|経|た[つっ]|待|歩|かか|し[かたて])|" +
    `で(?:着|行|終|済|発|到|戻|帰|つ[くいけ]|来|食べ|作)|[${NUMBER}]+秒)`,
);
/** もう十分待った: long enough. */
const WAITED = /^待(?:った|ちました)/;
/** But not behind 十分, which is enough: 十分休んだ and 十分早い. */
const TAKES_FEW_MINUTES =
  /^(?:早[くいめ]|進[んむみ]|過ぎ|すぎ|休[みむん]|歩[いくき]|走[っるり]|寝[るたて]|黙[っる]|話[しすせ]|考え|でき|で出来|の(?:遅れ|遅刻|猶予|休憩|休み|道|距離|間|散歩))/;
/** 二時五分 and 徒歩三分, but not 一時三分の一. */
const BEFORE_MINUTES = new RegExp(`[${NUMBER}]時$|(?:徒歩|たった|ほんの|ものの)$`);
/** 駅から歩いて五分だ, and not 歩いて十分だ, which is enough. */
const ON_THE_WAY = /(?:歩いて|車で|電車で|バスで|自転車で|走って)(?:約|ほんの|わずか|たった)?$/;
const NO_MINUTES = new RegExp(`^(?:の[${NUMBER}]|[${NUMBER}](?!秒)|[咲刈粥搗通]|と[${NUMBER}])`);

const A_MONTH = `[${NUMBER}]+月`;
/** 昭和三年一月, 来年の一月, 一月三日, 一月の初め and 一月、二月, but ひとつき in 一月ほど, 一月前 and 一月も二月も. */
const BEHIND_JANUARY = new RegExp(
  `^(?:末|号|[上中下]旬|の?[${NUMBER}]+日|[、・や]${A_MONTH}(?![もと、])|から${A_MONTH}|に(?:生|創|発[行売]|始|結婚)|` +
    "の(?:初|始め|半ば|終|末|寒|雪|[上中下]旬))",
);
const BEFORE_JANUARY = new RegExp(
  `[${NUMBER}元]年の?$|[今来去昨翌次本明]年の?$|${A_MONTH}(?:[、・やと]|から)$`,
);

/** 一月になると雪が降る, but 日本に来て一月になる. */
const JANUARY_COMES = /^に(?:な[るっ]|入[るっ])/;
const SINCE_THEN = /(?:て|から|もう|ほぼ|約|もう少しで)、?$/;

const BEFORE_ONE_OCLOCK = /(?:午前|午後|曜日?|[昼夜]の|深夜|今日|明日|もう)$/;
const AT_ONE_OCLOCK =
  /^(?:なる|なっ|始ま|終了|戻|着[いくき]|集合|出発|会[いうおっ]|待ち合|開[店始]|閉[店ま]|電話|[一-鿿ァ-ヶー]{2,5}で(?:会|待))/;

/** 一行おきに書く and 最後の一行, where いっこう is who travels together. */
const BEHIND_A_LINE = new RegExp(
  `^(?:目|おき|ごと|ずつ|[空あ]け|も(?:書|読|訳|な[いか])|で(?:書|済|終わ|表)|(?:だけ|ばかり)?(?:書[いくきけ]|読[んむみめ]|引用)|[、か]?[二三]行|に[${NUMBER}]+[字文])`,
);
const BEFORE_A_LINE = /(?:たった|文章の|[詩文]の|手紙の|[各毎])$/;
/** 最後の一行を読む, but 最後の一行がバスに乗る is who travels. */
const FIRST_OR_LAST = /最[初後]の$/;
const AS_A_LINE = /^(?:[をで、]|だけ|に(?:は|書|[込こ]))/;
/** 今月一日も休んでいない is not one day of the month. */
const ONE_DAY_LONG = /^(?:も|だけ|中|じゅう|ごと|おき|くらい|ぐらい|ほど)/;

/** What is a count wherever it stands: 二十年 is はたとせ and 百歳 ひゃくねん in verses only, and 四十日 a place. */
const ALWAYS_COUNTED: Record<string, string> = {
  二十年: "にじゅうねん",
  四十日: "よんじゅうにち",
  百歳: "ひゃくさい",
};
/** The 5th, 10th and so on, when everybody pays. */
const DAYS_OF_PAYMENT = /^[はのにで、](?:[^。]{0,8}(?:渋滞|混[んみむ雑]|支払))/;

function minutesInPlace(word: string, before: string, behind: string): string | null {
  const [, front, last] = /^([二三四五六七八九十]*)([一二三四五六七八九十])分$/.exec(word) ?? [];
  if (!last || (TENTH_OF.test(before) && ABOUT.test(behind))) return null;
  const isNone = TENTH_OF.test(before) || NO_MINUTES.test(behind);
  const isMinutes =
    BEHIND_MINUTES.test(behind) ||
    (/[五十]/.test(last) && /^(?:ほど|程)/.test(behind)) ||
    (/あと$/.test(before) && /^(?:で|だ|しか|の)/.test(behind) && !NO_MINUTES.test(behind)) ||
    (!isNone &&
      ((TAKES_MINUTES.test(behind) && !(word === "十分" && WAITED.test(behind))) ||
        (last !== "十" && TAKES_FEW_MINUTES.test(behind)) ||
        BEFORE_MINUTES.test(before) ||
        (last !== "十" && ON_THE_WAY.test(before))));
  // 四五分, four or five, is しごふん and 七八分 しちはっぷん, but 四十分 is よんじゅっぷん.
  const fourOrFive = last === "十" ? undefined : { 四: "し", 七: "しち" }[front];
  const inFront = fourOrFive ?? (front && kanjiNumeralReading(front));
  return isMinutes && inFront !== null
    ? `${inFront}${MINUTES_TO_TEN[ONE_TO_TEN.indexOf(last)]}`
    : null;
}

/** How a count in kanji that is a word as well is read here: 五分 in 五分間, and 一月 in 一月末. Else null. */
export function countInPlace(word: string, before: string, behind: string): string | null {
  switch (word) {
    case "一月":
      return BEHIND_JANUARY.test(behind) ||
        BEFORE_JANUARY.test(before) ||
        (JANUARY_COMES.test(behind) && !SINCE_THEN.test(before))
        ? "いちがつ"
        : null;
    case "一日":
      return /[一二三四五六七八九十]月$/.test(before) ||
        (/[今来先翌毎]月$/.test(before) && !ONE_DAY_LONG.test(behind))
        ? "ついたち"
        : null;
    case "三十日":
      return before.endsWith("大") ? null : "さんじゅうにち";
    case "五十日":
      return DAYS_OF_PAYMENT.test(behind) ? null : "ごじゅうにち";
    case "一時に":
      return BEFORE_ONE_OCLOCK.test(before) || AT_ONE_OCLOCK.test(behind) ? "いちじ" : null;
    case "一行":
      return BEHIND_A_LINE.test(behind) ||
        BEFORE_A_LINE.test(before) ||
        (FIRST_OR_LAST.test(before) && AS_A_LINE.test(behind))
        ? "いちぎょう"
        : null;
    case "一間":
      return /畳半?$/.test(before) ? "ひとま" : null;
  }
  return ALWAYS_COUNTED[word] ?? minutesInPlace(word, before, behind);
}

/** Whether the dictionary has the word, but not as the count that it is here: 二十年, 四十日, 百歳 and 一時|に. */
export const isListedOtherwise = (word: string, before: string, behind: string) =>
  /^(?:二十年|四十日|五十日|百歳|一時に)$/.test(word) &&
  countInPlace(word, before, behind) !== null;
