import { isListedOtherwise } from "./count-in-place";
import { cutsNumberedWord, endsInsideDivision, joinsSumAndSuru } from "./counts";
import { BEFORE_SEN } from "./negative-n";
import { goesPastNoun } from "./noun-before-particle";
import { isOfNumber, NUMERAL } from "./numerals";

const KANJI = "[\\u3005\\u4e00-\\u9fff\\u3400-\\u4dbf\\uf900-\\ufaff]";
/** A particle that stands after a noun as it is. Not な and さ, which make 静かな and 早さ. */
const PARTICLE = "[のがをにはへともやか]";
const BEHIND_KANJI = new RegExp(`${KANJI}$`, "u");
const WORD_AND_PARTICLE = new RegExp(`^(.*${KANJI})${PARTICLE}$`, "u");
const GOES_ON_AFTER_PARTICLE = new RegExp(`^(.*?${KANJI}${PARTICLE}).`, "u");

/**
 * One word in the dictionary, and several on a page: ほうが 邦画 is ほう and が, 本に ほんに "truly" is 本 and に. The
 * list is closed, each was counted, see reader-lookup-decisions.md.
 */
const SEVERAL_WORDS_IN_KANA = new Set(
  [
    "ここに そこに それを ほうが したもの さんと ものは かと うちに なのか ここの ところから とない もんない ないか てはい",
    "さんが そうで そうに のみで ぼくが かれの きょうは もとで するが そうは かどで なげに くがい",
    "はどう がどう そうと どうなん こうなん",
    // And ん for ない, それはいかん and そんなことはせんと.
    "はいかん はせん せんと",
    // 寝とったんか and 写真をとったんだ, and no 突端.
    "とったん",
    "のなか がよく かよく だか 本に 物の 木の下 まいるか",
  ].flatMap((words) => words.split(" ")),
);

export function isSeveralWordsInKana(text: string): boolean {
  return SEVERAL_WORDS_IN_KANA.has(text);
}

/** Whether `withoutWordAndParticle` may have something to take away from `text`. */
export function mayBeSeveralWords(text: string): boolean {
  return (
    isSeveralWordsSomewhere(text) || isSeveralWordsInKana(text) || wordsInFront(text).length > 0
  );
}

/** Whether ほう is all of its clause, and so the cry 「ほう、そうか」. Not ゆきの ほう が, nor the reading in 方（ほう）. */
export function isCry(word: string, before: string, after: string): boolean {
  if (word !== "ほう" || /(?:[\p{L}\p{N}][ \t\u00a0\u3000]*|[（(])$/u.test(before)) return false;
  return /^(?:[^\p{L}\p{N}\s]|[ \t\u00a0\u3000]*(?:[\r\n]|$))/u.test(after);
}

/** もの behind these gives a reason: 若いんだ, 仕事だ, 知らないんです and 酔っちゃう. But 読んだ and 泳いだ are of a verb. */
const GIVES_REASON =
  /(?:[るいたなうくぐすむぶつぬだ]んだ|[^んいツ]だ|です|ます|ません|(?:です|ま)した|(?:ちゃ|じゃ|ちま|じま)う|てない)$/;

/** Whether もの is the particle at the end of a clause, 若いんだもの。 and 困ったものね。, and not 物 as in 起こるもの。 */
export function isReasonMono(word: string, before: string, after: string): boolean {
  if (word !== "もの") return false;
  if (/^ね(?:\P{L}|$)/u.test(after)) return !/[のな]$/.test(before);
  return /^な?(?:\P{L}|$)/u.test(after) && GIVES_REASON.test(before);
}

export function isGreeting(word: string): boolean {
  return /^今[日晩]は$/.test(word);
}

/**
 * 何時から and 何時まで, mostly about the hour, なんじ, though the dictionary has いつ first. It is いつ in
 * 何時からともなく, 何時からか, 何時までも, 何時まで経っても and 何時まで待っても.
 */
const HOUR_AND_PARTICLE = /^何時(?:から|まで)(?!も|か(?!か)|とも|た[っつちて]|経|待って?も)/;

export function beginsWithHourAndParticle(text: string): boolean {
  return HOUR_AND_PARTICLE.test(text);
}

/** 夕食は何時ごろですか. But 何時頃からか, 何時頃の作品 and 何時頃建てられた are いつごろ. */
const ABOUT_WHAT_HOUR =
  /^何時(?:ごろ|頃)(?!からか|からとも|の(?:作|写真|もの|物|建|時代|話|こと|事|生|絵|本|曲|歌|映画|人|製|出来)|に?(?:建|造|作ら|生ま|書かれ|描かれ))/;
/** 何時か分かりますか, 何時かな and 何時か？, and not 何時か分かる日, 何時か忘れた夢 and 何時か知らないうちに, いつか. */
const WHAT_HOUR_IS_IT = new RegExp(
  "^何時か(?:お?(?:分か|わか|判|解)(?:りま(?!すよ|すとも)|りです|りにな|らな|らん|らへん|んな|る[？?])|ご存|知り(?:ま|た)|知って(?:い?る[？?]|い?ま)|" +
    "(?:教え|調べ|確認し)て(?:くだ|下さ|もらえ|いただ[けき]|頂[けき]|ほし|[。！!？?」]|$)|忘れ(?:た|ちゃった|ちゃいました|ました)(?:[。、！!？?」]|の|けど|から|が|$)|書いてあ|" +
    "(?:ね|なあ?|しら)(?:[ぁぇーえ。、！？!?」』]|$)|[？?])",
);
/** With 今 in front less is enough: 今、何時か。 and 今何時かを聞く, but 今は何時か会える. Right in front even 今何時かなって. */
const IS_ASKED = /^何時か(?:$|[。、」』]|を|が(?!来)|と(?:聞|訊|尋|き))/;
const NOW = /(?:^|[^ぁ-ん昨])(?:今|いま)(?:は|って)?、?$/;
const IS_ASKED_OF_NOW =
  /^何時か(?:な(?!い|く|っ(?!て[思言見聞]))|しら|も?(?:分か|わか|判|知)|気にな|確認|調べ|教えて(?![あや]))/;
const RIGHT_NOW = /(?:^|[^ぁ-ん昨])(?:今|いま)が?$/;

/** Whether `text` asks the hour with 何時 and some kana that the dictionary has as いつごろ and いつか. */
export function asksTheHour(text: string, before: string): boolean {
  if (!text.startsWith("何時")) return false;
  if (HOUR_AND_PARTICLE.test(text) || ABOUT_WHAT_HOUR.test(text)) return true;
  if (IS_ASKED_OF_NOW.test(text) && RIGHT_NOW.test(before)) return true;
  return WHAT_HOUR_IS_IT.test(text) || (IS_ASKED.test(text) && NOW.test(before));
}

/** また and a verb or noun that the dictionary also has as one word, mostly written 又 or 股. */
const MATA_AND_WORD = /^また(?:聞き|貸し|借り|上|木)/;
/** Before these また聞き is mostly the noun. Before all else it is また and 聞く, also 聞きだす in kana. */
const BEHIND_MATA_NOUN =
  /^(?:[をのはがで]|だ(?![さしすせそ])|す[るれ]|し|な[んの]|禁止|厳禁|[^\p{L}\p{N}、，]|$)/u;

/** The また聞き that `text` begins with, for `isSeveralWordsHere`. */
export function mataAndWord(text: string): string | null {
  return MATA_AND_WORD.exec(text)?.[0] ?? null;
}

/** Behind a space a straight quote or a dash opens something, 今日は "特別"な日だ. */
const ENDS_CLAUSE = /^(?:[”"…―—]|[ \t\u00a0\u3000]*(?:[。．！？!?」』）)】〕］》〉\r\n]|$))/;

const beginsWithAny = (words: string[]) => new RegExp(`^(?:${words.join("|")})`);

/** Verbs that take に, 全力でことに当たる and 新しいことに挑む. ことに当時は, ことに当たり前だ and ことにのぞましい are 殊に. */
const TAKES_NI = beginsWithAny([
  "当た(?!り[がはのを前年])|当[っる]|当り(?![がはのを前年])|あた(?:[るれろっ]|ら(?!し)|り(?!まえ|[がはのを]))",
  "臨[まみむめん]|のぞ(?:[むめん]|み(?!が)|ま(?![しれ]))|挑(?:[まみむめん]|戦(?![的者]))",
  "対[しすせ]|従[わいうえおっ]|際し|処[しす]|触れ(?!合)|ふれ[たてるま]|つけて",
  "取り?組(?!み方)|とりく[まみむめん]|取り?かか|とりかか|立ち?向か|たちむか|備え(?![がの])|そなえ(?!が)",
  "かか(?:[るっれろ]|わ|り(?!が)|ら[なず])|関わ(?!りが)|及[ばびぶべん]|およ[ばびぶべん]",
]);

/** The particles は and も, and not はじめて, はっきり, もう or もし. */
const HA_OR_MO = "は(?!じめ|っき|や[くい、]|た(?:と|し(?!か)))|も(?![うしちっとは])";
const GOES_ON_FROM_THERE = beginsWithAny([HA_OR_MO, "の"]);

/** What それ and に go on with at the start of a sentence too, それについて and それに気づく. それに昨夜は is "besides". */
const TAKES_SORE_NI = beginsWithAny([
  HA_OR_MO,
  "もとづ|すら(?!す)|さえ|つ(?:いて|け[てま]|れ|づ)|続い|次い|就い?て|よ(?:っ[てた]|[りる])|し[てたよ]|しま[しす]",
  "いたし|致し|対[しす]|たい[しす]|関[しす]|反し|加[えう]|比べ|くらべ|引き?[かく比]|ひき[かく]|気[づ付]|気が[つ付]",
  "違い|ちがい|相違|応じ|答え|従[いうっ]|乗っ|決め",
]);

/** One word where a clause begins, and elsewhere several: 行ったところ|が and 恋をする|と. */
const SEVERAL_INSIDE_CLAUSE = new Set(
  "ところが ところで すると それに そこで それで 所が 所で ということは".split(" "),
);
const ADVERBS_IN_NI = new Set(["ことに", "時に", "ときに", "時には", "ときには"]);
/** They are one word behind these too: 月夜はことに低い, 彼は時に笑う and 彼女時には怒る. */
const BEFORE_ADVERB = /(?:[はがにもでを僕俺私彼]|彼女|しかし|そして|また)$/;
/** 時には behind these too: だから時には and わらって時には, not 行く時には and いざって時には, and not 行かないってことに. */
const BEFORE_TOKI_NI_HA =
  /(?:から|けれ?ど|だって|ながら|[しるかな]く|(?<!(?:[いうただるざぞん]|[㐀-鿿][くぐすつぬぶむ])っ)て|[ただ]り)$/;

/** ５０人, 何十, ２億１６００万丁, 1.5Km, 何百万ドル, 三か月以上, 三時間半 and 幾つ, but not 何 alone, which is 何もの. */
const NUMBER_OR_COUNT = new RegExp(
  `(?:${NUMERAL.source}兆?|[何数數幾](?=.))` +
    "(?:[つッツ]|[ァ-ヺー％%Ａ-Ｚａ-ｚA-Za-z㌀-㏿]{0,8}(?:か?\\p{Script=Han}{1,3})?(?:以上|近く|余り|あまり|ほど)?)$",
  "u",
);
/** A noun or what stands before one, and not a particle: ３幕ものの劇, 百円ものを買う, ２年ものだ and 三人ものにした. */
const NOUN_BEHIND_MONO = new RegExp(
  "^(?:(?![言云][わいうえっ])[\\p{Script=Han}ァ-ヺＡ-Ｚａ-ｚA-Za-z0-9０-９「『《]|さかな|かわい|ねこ|にんげん|ながい|" +
    "(?![をがはのにでとだなかもやへよねさぞわんっらけ]|じゃ|まで|ばかり|しか|すら|ほど|[くぐ]らい|こそ|みたい|ゆえ|いう)[ぁ-ゖ])",
  "u",
);

/** Phrases that are several words by what stands around them: whether they are so between `before` and `after`. */
const SEVERAL_BY_CONTEXT: Readonly<Record<string, (before: string, after: string) => boolean>> = {
  // Only the cry 「何を！」 and 「何を、生意気な」 is one word.
  何を: (before, after) =>
    /\p{L}$/u.test(before) || !(ENDS_CLAUSE.test(after) || after.startsWith("、")),
  // どれでもいいから, and not とにかくいいから.
  いいから: (before) =>
    /[\p{L}\p{N}]$/u.test(before) && !/(?:とにかく|早く|まあ|さあ)$/.test(before),
  // これ、なんですか, and not そうなんです, おしゃれなんです and これなんです.
  なんです: (before, after) =>
    /(?:^|[^\p{L}]|[はが])$/u.test(before) || (/[こそあど]れ$/.test(before) && /^か/.test(after)),
  // 本の値段, and not 本の少し, "just a little".
  本の: (_, after) =>
    !/^(?:少|わず|僅|ちょ|気持|一|さ[さわ]|形|数|出来|冗談|挨拶|子供)/.test(after),
  // 早くせんか and しっかりせんぞ, and not 戦火 and 先祖.
  せんか: (before, after) => BEFORE_SEN.test(before) && !/^[のがはをに]/.test(after),
  せんぞ: (before, after) => BEFORE_SEN.test(before) && !/^[のがはをに]/.test(after),
  // ここに来ている, and not ここに来て急に, "lately".
  ここに来て: (_, after) => GOES_ON_AFTER_KITE.test(after),
  ここにきて: (_, after) => GOES_ON_AFTER_KITE.test(after),
  // 何と言いますか, and not 何と美しい, 何といい天気, 何と書類が and 何と申し込みが.
  何と: (_, after) =>
    /^(?!(?:言|い)っても|申し込)(?:[言云仰呼読申書](?=[ぁ-ゖ])|答(?!え[がはもの])|お(?:っしゃ|礼)|い(?:いま|いた[いく]|う|え|っ[たて]|わ)|する|し[たて])/.test(
      after,
    ),
  // お忙しいところを, 遠いところを and 寒いところをわざわざ are one.
  ところを: (before, after) =>
    !/(?:遠い|忙しい)$/.test(before) &&
    !/[おご御][^、。「」]{1,6}[いのな中]$/.test(before) &&
    !/^、?(?:わざわざ|お越|ありが|有り?難|す[みい]ま|済みま|申し訳|恐れ|失礼|ごめん|ご[足苦]労|お?待た)/.test(
      after,
    ),
  // 時間がないからだ and 母からだった, and not 弱いからだを and からだと心.
  からだ: (before, after) =>
    /[いただるうくぐすつぬぶむ々\p{Script=Han}ァ-ヶー]$/u.test(before) &&
    /^(?:[^\p{L}]|$|と(?:[^\p{L}]|$|[思言云考聞感信知分主説答いおか])|よ|ろう|そう|った|けど|し|ね|な[あぁ]?(?!\p{L}))/u.test(
      after,
    ),
  // その実験 and その実を食べる, and not その実、 and その実中身は.
  その実: (_, after) => /^[をがもにの験力際行態現例情用体物績在権施証]/.test(after),
  // ５０人もの乗客, and ２００本もの木, which is no 本物.
  もの: (before, after) => NUMBER_OR_COUNT.test(before) && NOUN_BEHIND_MONO.test(after),
  本もの: (before, after) => NUMBER_OR_COUNT.test(`${before}本`) && NOUN_BEHIND_MONO.test(after),
  // 二十年ものの梅酒 is 物 and の, but 二人ものの数分で is "a mere".
  ものの: (before, after) =>
    NUMBER_OR_COUNT.test(before) && !/^半/.test(after) && !isOfNumber(after[0] ?? ""),
  // お金をもっている and シャツについている, and not 書面をもって知らせる and それについて話す.
  をもって: (_, after) => GOES_ON_AS_VERB.test(after),
  について: (_, after) => GOES_ON_AS_VERB.test(after),
};
const GOES_ON_AFTER_KITE =
  /^(?:い(?:る|た|な[いか]|ま[すし])|から|も(?:[いらよ]|$)|く(?:れ|だ)|下さ|ほし|欲し)/;
/** ている, てくる and ていく, and not 言う, いただく, いくら, くれぐれも, 来年 and 行う. */
const GOES_ON_AS_VERB =
  /^(?:い(?:る|た(?!だ|ずら)|な[いか]|ま(?:す|せん|し[たて])|れ[ばる]|け|く(?![らつ]))|ゆ[くけき]|行[かきくけこ]|く(?:る(?!ま)|れ(?!ぐれ))|き(?:た(?!い)|て|ま[しす])|来[たてるれなまらよ])/;

export function isSeveralWordsSomewhere(word: string): boolean {
  return (
    SEVERAL_INSIDE_CLAUSE.has(word) ||
    ADVERBS_IN_NI.has(word) ||
    Object.hasOwn(SEVERAL_BY_CONTEXT, word)
  );
}

/** Nouns that are cut out of 田中さん|が|いる, 幸せそう and そう|は|しない where another letter than a particle stands in front. */
const CUT_BEHIND_LETTER = new Set(["いるか", "さんがい", "さんがく", "さんがつ", "せそう", "うは"]);
const BEHIND_LETTER = /(?![のはがをにもでとへや])\p{L}$/u;
/** パンやさん and おにさん end in a letter that is a particle too, so what goes on says it: いる and くる, and not 三階に. */
const SHOP_OR_NAME = /[やもとでに]$/;
const SAN_GOES_ON =
  /^(?:さんがい(?!(?:[のはがをにへともでだよね]|な[のら]|から|まで(?!も)|[^\p{L}]|$))|さんがく[るれ]|さんがつ(?:く(?!らい)|か[いうえっまれわ]|い[たて]|き[あそま]|た[えわ]|け(?!っ)|(?:ぶ|れ)(?!ん)|づ))/u;

/** A question word in the clause, 何人いるかを数える, and not いつか, 誰か and どうぶつ. */
const ASKS =
  /(?:(?:[何誰]|だれ|なに|どこ|いつ)(?!か)|どう(?!ぶつ)|どれ|どんな|いくつ|いくら|なぜ|どの[くぐ]らい)[^、。！？!?「\s]*$/;
const WITH_DOLPHIN = "と(?:いっしょ|一緒|泳|およ|あそ|遊)";
/** Behind a place: 海にいるかがいる and 水族館でいるかを見た. */
const DOLPHIN_BEHIND_PLACE = new RegExp(
  `^(?:が(?:い[るたてま]|泳|およ|[見み]え|はね|で)|を[見み]|の(?!よう|ごと|如)|に[あさ会]|${WITH_DOLPHIN})`,
);
const DOLPHIN = new RegExp(
  `^(?:[はをがにでだ]|の(?!よう|ごと|如)|も(?![し知わねよな]|[^\\p{L}]|$)|${WITH_DOLPHIN})`,
  "u",
);
const DOLPHIN_IN_FRONT =
  /^(?:[おやへ\p{Script=Han}]|さん|くん|ちゃん|たち|ショー|と(?![思聞言い])|[、・」]|$)/u;

/** Whether いるか is the dolphin, as in いるかの and 海にいるかがいる, and not いる and か: どこにいるかが, 知っているか and 人がいるから. */
function isDolphin(before: string, after: string): boolean {
  if (/[てが]$/.test(before) || (ASKS.test(before) && !/[のな]$/.test(before))) return false;
  if (before.endsWith("も")) return /^[がを]/.test(after);
  if (/[でに]$/.test(before)) return !/[んい]で$/.test(before) && DOLPHIN_BEHIND_PLACE.test(after);
  return DOLPHIN.test(after) || (!/\p{L}$/u.test(before) && DOLPHIN_IN_FRONT.test(after));
}

/** How long the words of いるか and いるから are, if they are いる and か or から: for the marks, that keep them in one piece first. */
export function lengthsOfIruKa(word: string, before: string, after: string): number[] | null {
  if (word === "いるから") return [2, 2];
  return word === "いるか" && !isDolphin(before, after) ? [2, 1] : null;
}

export function mayBeCutBehindLetter(word: string): boolean {
  return CUT_BEHIND_LETTER.has(word);
}

/** Whether a name that begins at `at` is cut out of それに or ことに, れにい out of それにいちいち. */
export function beginsInsideSoreNi(text: string, at: number): boolean {
  return ["それに", "ことに"].some((word) =>
    [1, 2].some((n) => text.startsWith(word, at - n) && at >= n),
  );
}

const SAY_NOT = /^(?:ない|なか(?:った|ろ)|なく(?!て?は)|ません|まい(?![ぁ-ん]))/;

/**
 * Whether `word` is several where it stands, and not the one it is listed as. 今日は is a greeting where it is all
 * of its clause, 「今日は。」. そこで and それに are mostly several behind a comma too, 家を建て、そこで暮らす, but not
 * in 安いし、それにおいしい. また聞き is one in また聞きの話 and not in また聞き返す.
 */
export function isSeveralWordsHere(word: string, before: string, after: string): boolean {
  if (isGreeting(word)) return !ENDS_CLAUSE.test(after);
  // The dictionary has なんじから, but no なんじまで.
  if (/^何時(?:まで|ごろ|頃|か|かしら)$/.test(word)) return asksTheHour(word + after, before);
  // 村上さん and 父上さん are none of 上さん "landlady", who is お上さん and 家の上さん.
  if (word === "上さん") return BEHIND_KANJI.test(before);
  if (word === "いるか") return !isDolphin(before, after);
  if (mayBeCutBehindLetter(word)) {
    // Only そう|は|しない. Else ふう|は|ない has はな 花, and ほう|は|すき はす 蓮.
    if (word === "うは" && !/^し(?:な[いかく]|ま)/.test(after)) return false;
    const isLetter = BEHIND_LETTER.test(before);
    // A letter in front is not enough for this one: ことしさんがつに is 三月.
    if (isLetter && word !== "さんがつ") return true;
    return (isLetter || SHOP_OR_NAME.test(before)) && SAN_GOES_ON.test(word + after);
  }
  // また上 and また木, 股上 and 股木, are written with 股.
  if (mataAndWord(word) === word) return /[上木]$/.test(word) || !BEHIND_MATA_NOUN.test(after);
  // そうなんだ, そうなんです and そうなんしょ, but そうなんした and そうなんを are 遭難.
  if (word === "そうなん") return !/^(?:し(?!ょ)|す[るれ]|さ[せれ]|を|事故)/.test(after);
  // 悪人とはいえない is と, は and a form of 言う, but とはいえなかなか and a sentence that begins with とはいえ are not.
  if (/^とは[い言]え$/.test(word))
    return /[\p{L}\p{N}」』）]$/u.test(before) && SAY_NOT.test(after);
  if (!isSeveralWordsSomewhere(word)) return false;
  const byContext = Object.hasOwn(SEVERAL_BY_CONTEXT, word) ? SEVERAL_BY_CONTEXT[word] : null;
  if (byContext) return byContext(before, after);
  if (word === "ことに" && TAKES_NI.test(after)) return true;
  if (/[\p{L}\p{N}]$/u.test(before)) {
    const isAdverb =
      BEFORE_ADVERB.test(before) || (word.endsWith("には") && BEFORE_TOKI_NI_HA.test(before));
    return !ADVERBS_IN_NI.has(word) || !isAdverb;
  }
  if (after.startsWith("、")) return false;
  if (word === "そこで") return /[、，]$/.test(before) || GOES_ON_FROM_THERE.test(after);
  return (
    word === "それに" &&
    ((/[、，]$/.test(before) && !/[いるただうくすつぬむぶぐ]し[、，]$/.test(before)) ||
      TAKES_SORE_NI.test(after))
  );
}

const PRONOUN_IN_KANA =
  /(?:[こそあど]れ|だれ|(?<![そど])ここ|[そど]こ|いつ|[こそあど]っち|みんな|なに|なん|あなた|あんた|おまえ|わたし|あたし|おれ|ぼく|きみ|かれ|(?<!あ)やつ|うち|たち)$/;

const NAI =
  "な(?:い(?!だ(?![ろっけ]))|か[っろれ]|[くけ]|さ[そげするいっ]|し(?:[にでのだ]|(?![ぁ-ん])))|ね[えぇー]";
const ARU = "ある(?!い[たてち]|き|こう|く(?!せ|ら))|あっ(?:[たて]|ちゃ)|あ[りれ]";
/** Forms of ない and ある, and not こないだ, こなして, なかよく and あるいた. */
const NAI_OR_ARU = `(?:${NAI}|${ARU}|[無有])`;
const STARTS_HERE = "^|[^\\p{L}\\p{N}ー]|[のはをもと]";
/**
 * The end of a text in front of こと where no verb or adjective ends: たこ in 明石のたことは, けいことは, かいことは. It
 * is した and 聞いた, 高い and 見たい else, and にた 似た, でた 出た and しがたい are no nouns either.
 */
const NOUN_IN_KO = new RegExp(
  `(?:[あえけせてめれ]い|(?:${STARTS_HERE}|が)(?:た|[かだま]い)|(?:${STARTS_HERE})たい)$`,
  "u",
);
const NOUN_AND_NAI = new RegExp(`^[たい](?:(?:こと|とこ)${NAI_OR_ARU}|こと[はもが])`);
const KOTO_AND_NAI = new RegExp(
  `^[ただてんいるうくぐすつぬぶむなの]こと(?:${NAI_OR_ARU}|[はもが])`,
);

/**
 * Whether a span ends or begins inside こと or とこ before ない or ある: たこ and とあります out of 聞いたことあります.
 * こと before は, も and が too: とは out of 言うことは.
 */
function cutsNounBeforeNai(text: string, start: number, end: number): boolean {
  if (start >= 2 && end - start > 1 && KOTO_AND_NAI.test(text.slice(start - 2))) return true;
  return [start, end].some(
    (at) =>
      at >= 2 && NOUN_AND_NAI.test(text.slice(at - 2)) && !NOUN_IN_KO.test(text.slice(0, at - 1)),
  );
}

/**
 * Whether a span from `start` to `end` runs into the って behind a pronoun: これって is no form of 凝る. Of all verbs
 * only 操る, あやつって, has a stem that ends in one.
 */
function reachesIntoQuotedPronoun(text: string, start: number, end: number): boolean {
  const quote = text.indexOf("って", start + 1);
  return quote >= 0 && quote < end && PRONOUN_IN_KANA.test(text.slice(0, quote));
}

/** だけど where it is one word for certain, and not だけ and どこ, どう or どきどき. */
const DAKEDO = /^(?:けれど|けど(?:さ|こ[れのこん]|\P{L}|$))/u;
/** What stands behind the ending of a verb or adjective, 来た|らしい and ない|けど. */
const RASHII_OR_KEDO =
  /(?<=[ただ])らし(?:[いくき]|か[っろ])|(?<=[いただるくぐすつぬぶむうん])(?:けれど|けど)/g;
/**
 * ったらしい is a word of its own in ながったらしい, 嫌味ったらしい and 自慢ったらしい, and not in だったらしい, しまったらしい and
 * 行ったらしい. Of kanji only those of frequent verbs count.
 */
const PAST_AND_RASHII =
  /(?:[ぁ-ゖ](?<!なが|いや|にく|み|きざ|みじめ|みれん|びんぼう?)|[行言思帰知持買会合待立経打勝取降乗走入使切作送迷撮習違残売払戻通失終貰歌笑洗酔吸誘戦追奪減困登握蹴写移直治渡回止泊])った$/;

/**
 * Whether a span begins or ends inside らしい or けど behind an ending, ら of 終わったらしい. One that holds all of
 * it stays, as あたらしい only looks so, but not the ったらしい of だったらしい.
 */
function cutsRashiiOrKedo(text: string, start: number, end: number): boolean {
  const from = Math.max(0, start - 3);
  for (const match of text.slice(from, end + 3).matchAll(RASHII_OR_KEDO)) {
    const at = from + match.index;
    const behind = at + match[0].length;
    const front = text.slice(0, at);
    if (/だけ$/.test(front + match[0][0]) && !DAKEDO.test(text.slice(at))) continue;
    if (start > at && start < behind) return true;
    if (start < at && end > at && (end < behind || PAST_AND_RASHII.test(front))) return true;
  }
  return false;
}

/**
 * What stands before いよう, 居よう, in 家にいような, このままいような and 仲良くいような. いよう is the end of an adjective in
 * さむいような, ながいような, おもいような, ふといような and 言いにくいような.
 */
const STANDS_BEFORE_IYOU =
  /(?:[にでのはっ]|(?<!な)が|(?<!お)も|(?<!ふ)と|(?<![にひ])く|まま|きり)$/;

/** An ending and よう that look like a noun: 内容, 多様, 供養, 徳用, 太陽, 無用, 水曜, 専用 and forms of 居る and 強いる. */
const ENDING_AND_YOU = /^(?:ない|た|く|とく|い|たい|む|う|しい|すい|せん)よう[ぁ-ゖ]*$/;

/**
 * Whether a span is an ending and the よう of ように, ような or ようだ, ないよう of 忘れないように, or begins or ends
 * inside よう, 月夜 つくよ of つくような.
 */
function cutsYou(text: string, start: number, end: number): boolean {
  const before = text.slice(0, start);
  if (/[いたるくぐすつぬぶむうん]よ$/.test(before)) return /^う[にだなで]/.test(text.slice(start));
  const span = text.slice(start, end);
  if (/^[ぁ-ゖ]+[いたるくぐすつぬぶむうん]よ$/.test(span) && /^う[にだなで]/.test(text.slice(end)))
    return true;
  if (!ENDING_AND_YOU.test(span) || !/よう[にだなで]/.test(text.slice(start, end + 1)))
    return false;
  // このないようで, まぶしいたいようだ and たいようだ begin a word there, and ないようだ does not.
  if (span.startsWith("ない")) return !/(?:[こそあど](?:の|んな)|おなじ|しい)$/.test(before);
  if (span.startsWith("い")) return /[ぁ-ゖ]$/.test(before) && !STANDS_BEFORE_IYOU.test(before);
  // うすいような and やすいような, but not らいしゅうすいようで, 水曜.
  if (span.startsWith("すい")) return /(?:や|(?<!ゅ)う)$/.test(before);
  if (span.startsWith("せん")) return before.endsWith("ま");
  return /\p{L}$/u.test(before) && !/(?:の|しい)$/.test(before);
}

/**
 * The second letter of どう, そう and こう before なる, でした, でしょう and だった: 唸る in ど|うなる and 腕 in ど|うでした. And
 * that of だめ, ため, ゆめ, まじめ and 働きづめ before だ and です, 目立つ in だ|めだった, but not in からだ|めだつ and ま|ためだった.
 */
const SECOND_LETTER = new RegExp(
  "(?:(?<=[どそこ])う(?:な[るっりられろ]|で[しい]|だ[っろ])|" +
    "(?<=[だゆじづ]|(?<!ま)た)め(?:だ(?![つちたて])|で(?!た)))",
  "y",
);

function beginsOnSecondLetter(text: string, start: number, end: number): boolean {
  SECOND_LETTER.lastIndex = start;
  return end - start > 1 && SECOND_LETTER.test(text);
}

/**
 * Everyday words that a phrase seems to end in: 何で in 何|ですか, にも in に|もっと, これはと in これは|とても, にしても in
 * に|して|もらう, ことので in ことの|できる, しかも in しか|もたない, まいとし in 泣くまい|とした and ではないか in ではない|かもしれない.
 */
const WORD_THAT_IS_CUT = new RegExp(
  "(?<=[にでをはがともへ])もっと|(?<=[でとに])もう(?=[一１少]|ひと|すこ|すぐ|い[いっ]|[0-9０-９]|だめ|\\p{Script=Han})|" +
    "(?<!ま|おかげ)で(?:す(?=[かがよけの]|って|ね(?![ちてるた])|[^\\p{L}]|$)|しょう(?!ゆ|が(?:な[いかく]|ね[えぇー]|[をや焼])|も[なね])|した(?=[かがねよ]|けど|[^\\p{L}]|$))|" +
    "(?<=[はもが])とても|(?<=[てで])もら[わいうえおっ]|(?<=[のがは])でき[るなたまれてず]|" +
    "(?<=しか)も(?:た[なず]|って[いな]|ら[わえっ])|(?<=(?:[ぁ-ゖ](?<![はがもにでのをとへや])|[見出来得寝居似])まい)とし(?:[たて]|ながら|まし)|(?<=ない)かも(?:しれ|知れ)|(?<=ちょっと)見[せたてるなれ]|" +
    // いとこ in あぶない|ところ, 金床 in 静かな|ところ and 丘 in の|おかげ.
    "(?<=と)ころ|(?<=お)かげ(?=[でだがをもとさなて]|[^\\p{L}]|$)|" +
    // 仮令 たとい in 会えた|という, 花 in は|なんですか, 倍 in 行けば|いい, 烏賊 in いい|から, 仲間 in 森のなか|まで
    // 申す in もう|すぐ
    // 猛虎 in もう|ここに and 鴨 in かもしれぬ.
    "(?<=(?<!とう|おと|あざ|(?<![うぎいくゅそ])ふ)と)いう|(?<!ん)なん(?=で[すし])|(?<=[えけげせてねべめれ]ば)いい|(?<=い)から(?![しっりるれろー])|(?<=のなか)まで|(?<=もう)(?:すぐ|ここ)|(?<=か)も(?:しれ|知れ)",
  "uy",
);
const LONGEST_CUT = 5;

/**
 * Where no word begins that goes on so far: 死に in 買い物を|しに行く, 思想 in 失敗|しそう, 出し in 留守|だし、 なんという in 何と|言いますか
 * and 似つく in シャツ|に|ついている. かに 蟹, かも 鴨 and からい 辛い in 迷っている|か|に and いる|から|いい.
 * だし is a stock in 和風だし、 and 白だし、.
 */
const NO_WORD_BEGINS = new RegExp(
  "(?<=[をも々\\p{Script=Han}ァ-ヶー])しに(?=[いきで]|く[るれ]|\\p{Script=Han})|" +
    "(?<=[をがもはにくり々\\p{Script=Han}ァ-ヶー])しそう|" +
    "(?<=[々\\p{Script=Han}ァ-ヶーん]|わけ|はず|もの|こと|よう|そう|みたい|[くぐ]らい|だけ|だめ|から|まで)(?<!和風|洋風|中華|顆粒|煮干し?|白|鶏|野菜|昆布|節|骨|ガラ)だし(?=[^\\p{L}]|$|なあ|ねえ|[なねさ][^\\p{L}])|" +
    "(?:何|なん)と(?=言(?:[いえわお]|っ(?!ても))|い(?:いま|いた[いく]|[えわお]|っ(?:た|て(?!も))))|" +
    "(?<=いる)か(?:に(?=[見みもよつ驚感])|え(?=[^\\p{L}]|$)|いない|も(?!し|知れ[なまず]|[めがを])|" +
    "ら(?:い(?=[いけくつまろ])|う(?=ま)|す(?=[ぐべっこ])|さ(?=[^\\p{L}]|$)|そ(?=[うれのこ])))|" +
    // 影 in おかげ, and 死ね in 仕事|だ|し|ね and 忙しい|し|ね, but not 早くしね.
    // のです in なん|ですか, 或る時 in 時間がある|とき 途に就く in あと|について and ジャケット|について,
    // 蓋し in だけ|だし, 懶惰 in くらい|だし, 過疎 in か|それ, 尊き in 出た|とき, 意図 in 泣くまい|とした, 辛さ in いい|から|さ,
    // 嘘 in もう|それで, 糞 in とにかく|それは and 手管 in 来て|ください.
    "(?<=[だわ])けだし|(?<=[くぐ])らいだ(?=し)|かそ(?=れ)|たとき|(?<=ま)いとし(?!い)|(?<=[いただる])からさ(?=[^\\p{L}]|$)|(?<=[ァ-ヺー])トに(?=つい)|(?<=も)のに(?=つい)|(?<=も)うそ(?=れ|の(?!よう)|んな)|(?<=[ぁ-ゖ])くそ(?=れ|んな)|てくだ(?=さ[いるっられりろ])|" +
    "(?<=(?:^|[^\\p{L}]|[はがも]|[こそあど]れ)な|も)んで(?=[すし])|(?<=が)あるとき(?=[にはもだの])|(?<=あ)とについ|(?<=お)かげ(?!ん)|(?<=[だいたるす])しね(?=[^\\p{L}]|$|[えぇー])|(?<=だ)しな(?=[あぁー])|" +
    `につい(?=た(?!め)|て${GOES_ON_AS_VERB.source.slice(1)})`,
  "uy",
);

function isNoWordHere(text: string, start: number, end: number): boolean {
  NO_WORD_BEGINS.lastIndex = start;
  const [words = ""] = NO_WORD_BEGINS.exec(text) ?? [];
  return words !== "" && end >= start + words.length;
}

/** Whether a span ends inside one of those words, and begins before it. The んでし of 好いんでしょう is のです. */
function endsInsideEverydayWord(text: string, start: number, end: number): boolean {
  if (text.startsWith("んでし", start)) return false;
  for (let at = Math.max(start + 1, end - LONGEST_CUT); at < end; at++) {
    WORD_THAT_IS_CUT.lastIndex = at;
    const [word = ""] = WORD_THAT_IS_CUT.exec(text) ?? [];
    if (at + word.length > end) return true;
  }
  return false;
}

/**
 * The last letters of a word that make another one with そう, どう or こう: 理想 out of なり|そう, 移動 out of いったい|どう. Where
 * a word of everyday kana begins so, the part names what stands before it: 高い|りそう, 早く|かこう and すごく|りこう stay. The
 * others ask for a letter that is no particle. They were counted, see reader-lookup-decisions.md.
 */
const LAST_LETTERS = [
  // 雨になり|そう, よくなり|そう, わかり|そう, おわり|そう, やっぱり|そう and いきなり|こう.
  "(?<=[にくうと]な|[かぱまやわ])りそ|(?<=いきな|つま|ぱ)り[どこ]|(?<=やは)り[そどこ]",
  // たしかに|そう, ために|そう, まさに|そう and ほんとに|そう.
  "(?<=[ぁ-ゖ])(?<![のはがをにでともへや]|い)に[そどこ]|(?<=ほんと)に[そどこ]",
  // きっと|そう, わざと|そう, すると|どう and ちょっと|こう, but not やめ|とこう.
  "(?<=[っざるう])と[そど]|(?<=[ょも]っ|わざ|ふ)とこ",
  // どうも|そう, それも|そう and 先生も|そう, where いもそう is イモい.
  "(?<=[ぁ-ゖ])(?<![のはがをにでともへや])も[そどこ]|いもそ",
  // みんな|そう, ふしぎ|そう, だいじ|そう, さえ|そう.
  "(?<=みん)なそ|(?<=ふし)ぎそ|(?<=だい)じそ|(?<=[さええね])えそ",
  // 根負けし|そう, しかし|どう, もし|こう.
  "(?<=[ぁ-ゖ])(?<![のはがをにでともへやおい])しそ|(?<=[かも])し[どこ]",
  // なんか|こう, なかなか|そう and なんか|どう, but not the question 来る|かどうか, nor 機械が|かどうする.
  "(?<=なん|かな|んだ|どう)か[そこ]|(?<=[ぁ-ゖ])(?<![のはがをにでもへや])かど(?!う(?:か|だか))",
  // しまい|そう, うまい|そう, いない|そう, しまった|そう.
  "(?<=[ぁ-ゖ])(?<![のはがをにでともへや])(?:まい|ない|まった)そ",
  // だから|そう, but not すごく|からそう, and いけ|そう, but not あかり|けそう.
  "(?<=[ぁ-ゖ])(?<![のはがをにでともへやく])からそ|(?<=[いかろつやさまだ])けそ",
  // いったい|どう, よさ|そう, 行っていた|そう, 行きたい|そうだ. Not 楽しい|たいそうだ, 体操.
  "(?<=いった)いど|(?<=よ)さそ|(?<=[てで])いたそ|(?<=[げりきしべめみけせれら]|だい)たいそ(?=う[だでな])",
  // でき|そう, 降ってき|そう, 書き|そう.
  "(?<=[でてつい々㐀-鿿])きそ",
  // のだ|そう, 金持ちだ|そうだ, but not ごみ|だそう and 本|だそうか.
  "(?<=の)だそ|(?<=[ぁ-ゖ々㐀-鿿])だそ(?=う[だでな])",
  // 合格し|そう and 矢張り|そう.
  "(?<=[々㐀-鿿])[しり]そ",
  // What a letter more would make of these: しま|いそう, し|かしこう, い|たそう, なか|なかそう.
  "(?<=[またな])いそ|(?<=し)かし[そどこ]|(?<=い)たそ|(?<=か)らそ|(?<=なか)なかそ",
];
const LAST_LETTERS_AND_SOU = new RegExp(`(?:${LAST_LETTERS.join("|")})う`, "y");
/** 移動 and する are cut as 移動 is. A longer noun is none of these, 赤い|じどうしゃ and 高い|たいそうふく. */
const SURU_OR_NOTHING = /^(?:$|し(?![ゃゅょ])|す[るれ]|さ[せれ])/;

/** Whether a span begins on such letters and reaches into the そう: からそ and からそう, but not the から before it. */
function beginsOnLastLetters(text: string, start: number, end: number): boolean {
  LAST_LETTERS_AND_SOU.lastIndex = start;
  const match = LAST_LETTERS_AND_SOU.exec(text);
  if (!match || end <= start + match[0].length - "そう".length) return false;
  return SURU_OR_NOTHING.test(text.slice(start + match[0].length, end));
}

/** Whether a span from `start` to `end` is cut out of several words of everyday speech, これって and 聞いたことない. */
export function runsAcrossWords(text: string, start: number, end: number): boolean {
  return (
    reachesIntoQuotedPronoun(text, start, end) ||
    cutsNounBeforeNai(text, start, end) ||
    cutsRashiiOrKedo(text, start, end) ||
    cutsYou(text, start, end) ||
    beginsOnSecondLetter(text, start, end) ||
    endsInsideEverydayWord(text, start, end) ||
    isNoWordHere(text, start, end) ||
    beginsOnLastLetters(text, start, end) ||
    cutsNebari(text, start, end) ||
    takesFromZaruWoEnai(text, start, end) ||
    endsInsideChan(text.slice(start, end), text.slice(end)) ||
    cutsNumberedWord(text.slice(start, end), text.slice(end)) ||
    isListedOtherwise(text.slice(start, end), text.slice(0, start), text.slice(end)) ||
    goesPastNoun(text.slice(start, end), text.slice(end), () => text.slice(0, start)) ||
    // 顔 in 何時か|お分かりですか, 川 in 何時か|わからへん.
    (text.slice(0, start).endsWith("何時") && /^か[おごわ]/.test(text.slice(start, end))) ||
    endsInsideDivision(text.slice(start, end), text.slice(end)) ||
    joinsSumAndSuru(text, start, end)
  );
}

/** Whether う食, tooth decay, is the end of a word and a form of 食べる or 食う: もう|食べた and そういう|食べ方. */
export function cutsFormOfEat(word: string, behind: string): boolean {
  return word === "う食" && /^(?:[べわいうえおっ]|ら(?!し))/.test(behind);
}

/** 答えちゃ in 答えちゃんと, 来ちゃ in 美来ちゃん and 辛いちゃ in 辛いちゃんぽん. */
export function endsInsideChan(span: string, behind: string): boolean {
  return span.length > 2 && span.endsWith("ちゃ") && behind.startsWith("ん");
}

/** 悪 before すぎる, and no verb as in 食べすぎる. */
export const BEFORE_TOO_MUCH = /^\p{Script=Han}+?(?:すぎ|過ぎ)/u;

/** 笑わざるを得ない is 笑わ and the phrase ざるを得ない. ざるを得ず is listed as none. */
export const BEFORE_ZARU_WO_ENAI = /^ざるを[得え](?!ず)/;
export function takesFromZaruWoEnai(text: string, start: number, end: number): boolean {
  return (
    end - start > 2 &&
    /(?<!^せ)ざる$/.test(text.slice(start, end)) &&
    /^を[得え](?!ず)/.test(text.slice(end))
  );
}

/** まねば of まねばかり and でねば of でねばる, which are no negative as in 行かねば. */
function cutsNebari(text: string, start: number, end: number): boolean {
  return (
    /ねば$/.test(text.slice(start, end)) &&
    /^(?:かり|[りるっ]|つ[くいき]|ねば)/.test(text.slice(end))
  );
}

const NOUN_IN_FRONT = new RegExp(
  `(?:[々㐀-鿿ァ-ヶーA-Za-zＡ-Ｚａ-ｚ0-9０-９]|${PRONOUN_IN_KANA.source.slice(0, -1)}|[彼女僕俺奴れ]ら|こと|もの|さん|ちゃん)$`,
);

/** Whether a particle can stand at `at`, right behind a noun: は in 彼女はいつも and それはいい. */
export function isParticleBehindNoun(text: string, at: number): boolean {
  return /[はがもにでとの]/.test(text[at] ?? "") && NOUN_IN_FRONT.test(text.slice(0, at));
}

/**
 * Words that end in kana, and what comes behind them is mostly a particle: はず|は, つもり|は, とき|は, そう|に. Behind each
 * of them taps were wrong in Tatoeba or the books, see reader-lookup-decisions.md; a noun with kanji, 香り, is asked of the
 * dictionary instead. Besides these the の of するのは, the く of うまくは, 二つ and へとへと. ふと|きがつく, ま|だけが,
 * ころ|ころと and いま|まにあう are none of them.
 */
const WORDS_BEFORE_PARTICLE =
  "はず|つもり|(?<=^|[^\\p{L}]|[うくぐすつぬぶむるいたなの]|(?<!へ)んだ|(?<![れらたが])いだ)とき|(?<!ろ)ところ|まま(?!にあ)|そう|(?<!ま)だけ|まで|より|から|など|きれい|いっぱい|どちら|ずぶぬれ|っぱなし";
const WORD_BEFORE_PARTICLE = new RegExp(
  `(?:(?<=[うくぐすつぬぶむるいただな])の|(?<=[ぁ-ゖ々㐀-鿿])く(?=[はも])|[一二三四五六七八九１-９]つ|` +
    `([ぁ-ゖ]{2})\\1|${WORDS_BEFORE_PARTICLE})(?=[はがもにでとの])`,
  "uy",
);
const LONGEST_BEFORE_PARTICLE = 4;

/** は and も stand behind other particles and the て of a verb too: では, とは, 行っては. */
const PARTICLE_BEFORE_HA = /[ぁ-ゑんゔ々㐀-鿿ァ-ヶーＡ-Ｚａ-ｚ０-９][でにとへて]$/;
/** 入る, which stands behind all of these but の as it is, 窓からはいる, 早くはいります and 奥にはいる. */
const HAIRU = /^はい(?:[るりっれろ]|ら(?!れな))/;

/**
 * Where the word of kana before a particle at `at` begins, とき in ときはいつも, or -1. Behind で and に that is `at`, as では
 * and でもありません are words that begin there; 富む in 二人と|も|いない is none.
 */
export function startOfKanaBeforeParticle(text: string, at: number): number {
  const front = text.slice(0, at);
  if (!front.endsWith("の") && HAIRU.test(text.slice(at))) return -1;
  for (let start = Math.max(0, at - LONGEST_BEFORE_PARTICLE); start < at; start++) {
    WORD_BEFORE_PARTICLE.lastIndex = start;
    if (WORD_BEFORE_PARTICLE.exec(text)?.[0].length === at - start) return start;
  }
  if (!/[はも]/.test(text[at] ?? "") || !PARTICLE_BEFORE_HA.test(front)) return -1;
  return /[でに]$/.test(front) ? at : at - 1;
}

const KANJI_AND_KANA = /[㐀-鿿][々㐀-鿿]*[ぁ-ゖ]{1,4}(?:[々㐀-鿿]+[ぁ-ゖ]{1,3})?$/;

/**
 * What may be a noun before the particle at `at`, for the dictionary to say: 待ち合わせ and 合わせ. 早く and 二つ are nouns
 * there too, but not in 早くはいります and 二つはいる.
 */
export function maybeNounsBeforeParticle(text: string, at: number): string[] {
  if (!/^[はがもにでとの][ぁ-ゖー]{2}/.test(text.slice(at))) return [];
  const word = KANJI_AND_KANA.exec(text.slice(0, at))?.[0] ?? "";
  if (/[くつ]$/.test(word) && HAIRU.test(text.slice(at))) return [];
  return [...word].flatMap((letter, from) => (/[㐀-鿿]/.test(letter) ? [word.slice(from)] : []));
}

function wordBeforeParticle(text: string): string | null {
  return WORD_AND_PARTICLE.exec(text)?.[1] ?? null;
}

/** What `withoutWordAndParticle` asks about for `text`: 彼 for 彼の, 彼の and 彼 for 彼の人. */
export function wordsInFront(text: string): string[] {
  const before = wordBeforeParticle(text);
  if (before !== null) return [before];
  const start = GOES_ON_AFTER_PARTICLE.exec(text)?.[1];
  return start ? [start, wordBeforeParticle(start)!] : [];
}

interface SpelledWord {
  common: boolean;
  kanji: readonly { text: string; common: boolean }[];
  kana: readonly { text: string }[];
}

const spelledCommonly = (entry: SpelledWord, spelling: string) =>
  entry.common && entry.kanji.some((kanji) => kanji.common && kanji.text === spelling);

/** What a page reads `word` as: every reading of its usual entries, and of the first it heads. */
function readingsOf(word: string, entries: readonly SpelledWord[]): string[] {
  const usual = entries.filter((entry) => spelledCommonly(entry, word));
  if (usual.length === 0) return [];
  // 何時 is only a rare spelling of いつ, but the first common entry that it heads.
  const first = entries.find((entry) => entry.common && entry.kanji[0]?.text === word);
  return (first ? [...usual, first] : usual).flatMap((entry) => entry.kana.map(({ text }) => text));
}

/**
 * The entries that `text` can be, without those that only look like a common word and a
 * particle. あの and かの are both spelled 彼の, but on a page that is 彼 and の.
 *
 * Nothing goes where this is the usual spelling of an entry, 実に. Otherwise an entry stays if
 * it is read as the two are, なんの for 何の, or as the word without the particle, 俄か.
 * Where nothing is left of 彼の, あの人 is no answer for 彼の人 either.
 */
export function withoutWordAndParticle<T extends SpelledWord>(
  text: string,
  entries: T[],
  entriesOf: (word: string) => readonly SpelledWord[],
): T[] {
  if (isSeveralWordsInKana(text)) return [];
  if (entries.length === 0 || entries.some((entry) => spelledCommonly(entry, text))) return entries;
  const before = wordBeforeParticle(text);
  if (before === null) return withoutLongerLookalikes(text, entries, entriesOf);

  const particle = text.slice(before.length);
  const readings = readingsOf(before, entriesOf(before));
  if (readings.length === 0) return entries;
  const fitting = new Set(readings.flatMap((reading) => [reading, reading + particle]));
  return entries.filter((entry) => entry.kana.some(({ text: reading }) => fitting.has(reading)));
}

/**
 * 彼の人 is listed under あの人, and 誰がし under 誰それ, だれそれ, which has no が in it: both go.
 * 彼の地 is listed under itself and stays, and so does 天の川, which is no reading of 天 and の.
 */
function withoutLongerLookalikes<T extends SpelledWord>(
  text: string,
  entries: T[],
  entriesOf: (word: string) => readonly SpelledWord[],
): T[] {
  const [start, before] = wordsInFront(text);
  if (!start) return entries;
  const refused = [...entriesOf(start)];
  if (refused.length === 0 || withoutWordAndParticle(start, refused, entriesOf).length > 0) {
    return entries;
  }
  const refusedReadings = refused.flatMap((entry) => entry.kana.map((kana) => kana.text));
  const readings = readingsOf(before, entriesOf(before));
  const particle = start.slice(before.length);
  return entries.filter((entry) => {
    const beginsWith = (reading: string) => entry.kana.some((k) => k.text.startsWith(reading));
    if (refusedReadings.some((reading) => entry.kanji[0]?.text.startsWith(reading))) return false;
    return !readings.some(beginsWith) || readings.some((reading) => beginsWith(reading + particle));
  });
}

/** What may be left of a span behind the word it cuts: は of たは in あなたは. た only as the front of たち. */
const LEFT_BEHIND_WORD = /^(?:[のがをにはへともやかでただばしなねよ]|から|まで)$/;
/** Alone in front of a span these are no front of a word: は in はこの, and た in 変ったこと. */
const NO_FRONT_OF_WORD = /^[のがをにはへともやかでたてきくん]$/;
/** Words that stand behind others as they are, though those have a form that takes their front: 前に and には. */
const STANDS_BEHIND_WORDS = /^(?:には|ないで|そうだ|ましょうか|よう.*|[こそあど]んな)$/;
/** のだ and かな behind a sentence: そう|なんだ, いい|んだ, ない|かな, どこ|かな, and not 盛ん|だ, 静か|な. */
const ENDS_SENTENCE = new RegExp(
  "なん[だで]$|[いたるうくぐすつぬぶむな]ん[だで]$|(?:ない|そう|です|ます|ません|ました|でした|でしょう|だろう|" +
    "いる|だれ|誰|ど(?:こ|れ|ちら|っち)|何処|いつ|なに|何|いく(?:つ|ら))か[なねい]$",
);

/** Whether `span` can be the end of a word and a particle, たは in あなたは, which only a tap on it can tell. */
export function mayCutWord(before: string, span: string): boolean {
  if (!/[\p{L}ー]$/u.test(before) || STANDS_BEHIND_WORDS.test(span)) return false;
  if (span.length <= 3 && ENDS_SENTENCE.test(before + span)) return false;
  return [1, 2].some((left) => span.length > left && LEFT_BEHIND_WORD.test(span.slice(-left)));
}

/** Words whose first letter a span may leave behind the word it cuts: から in しない|か|ら, cut by ないか. */
const BEGINS_WITH_WHAT_IS_LEFT = new RegExp(
  "^(?:から|かもしれない|かな[あぁ]|かな(?=と[思お]|っ)|か[なねもい](?![ぁ-ん])|かしら(?![なぬんべせ])|やら|など|なら|より|" +
    "なのに|なので(?![はすし])|だけど?|たち(?![ゃゅょ])|ない(?![いえきくつろ])|です(?![ぁ-ん])|です(?=[かがねよ])|" +
    "ところ(?!ぶ|が[るっり])|とき(?![どめおくづた]|い[たて]|か[れせ]|こえ|がつ))",
);
/** Where the letter left is no word, and what it begins is not in the dictionary: ように, でした, ですし. */
const NO_WORD_IS_LEFT = /^(?:よう|でし[たょ]|です(?!っき|[ぐごむわ])|た)/;

/**
 * The word behind `word`, は of あなた|は, if a span that begins at `cutAt` in it cuts it and leaves the particle
 * `left` behind it. The なう of 好きなうた and the なあ of 大切なあね are no words.
 */
export function wordBehindCutWord(
  word: string,
  cutAt: number,
  left: string,
  after: string,
): string | null {
  if (NO_FRONT_OF_WORD.test(word.slice(0, cutAt)) || /^な[うあおく]$/.test(word)) return null;
  if (!LEFT_BEHIND_WORD.test(left)) return null;
  const rest = left + after;
  return BEGINS_WITH_WHAT_IS_LEFT.exec(rest)?.[0] ?? (NO_WORD_IS_LEFT.test(rest) ? null : left);
}

/** Whether `span` begins with the た or て of a form, たこ in しまったこと. たって is a word there. */
export function beginsWithEnding(before: string, span: string): boolean {
  return before.endsWith("っ") && /^[たて]./u.test(span) && span !== "たって";
}

/**
 * What 今 is こん before, this term and this tournament, though the dictionary has no word of the two. Not where it
 * is now that they are on, 今会期中である and 今学期末だ. The list is closed, see reader-lookup-decisions.md.
 */
const THIS_PERIOD_OR_EVENT = new RegExp(
  "^(?:学期|学年|任期|四半期(?!決算)|中間期|[上下]期|(?:事業|会計)年度|大戦(?![略闘争])|大会(?![社議場])|会期|" +
    "定例会(?![議見])|(?:臨時|通常)国会)(?![中末](?:だ(?![けっ])|です|でしょ|であ[るり]|じゃ|な[のん]|ね|かな|らし|[。！？」』…]|$))",
);

/** How 今 is read where it is "this" and no word with what follows. The furigana and a tap ask it. */
export function readingOfThis(word: string, after: string): string | null {
  return word === "今" && THIS_PERIOD_OR_EVENT.test(after) ? "こん" : null;
}
