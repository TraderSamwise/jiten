/** The reason of a form that is reached by the spelling of today, 思い for 思ひ. */
export const OLD_SPELLING_REASON = "old spelling";
/** The reason of a form with an ending of older prose, 近き and 燃ゆる. */
export const LITERARY_REASON = "literary";

const TODAY: Record<string, string> = {
  は: "わ",
  ひ: "い",
  ふ: "う",
  へ: "え",
  ゐ: "い",
  ゑ: "え",
};

/** A kanji but for some, and up to one kana of its word, 向か|ふ. */
const kanjiExcept = (some: string) => `(?<=[^\\P{Script=Han}${some}][かこそならわ]?)`;
const FIRST_KANJI = "(?<!\\p{Script=Han})[^\\P{Script=Han}";
/** Nouns by themselves, 損は|ない. */
const NOUNS_BEFORE_WA = "会會歌味害損能意論舞唄恋荷敵番商喪息";

/**
 * The kana that a verb had behind its kanji before the reform. は, ひ and へ are more often a particle or the
 * start of the next word, so what stands around them has to show the verb: 言はない and 迎へる, but 損は|ない, 会|へ
 * and 今|ひどい.
 */
const OLD_KANA = new RegExp(
  [
    `${kanjiExcept("")}[ふゐゑ]`,
    `${kanjiExcept("今初晩青赤白黒長細太短")}ひ`,
    // 迎へ alone is a verb, and 例へ, 代へ and 数へ only before the rest of one.
    "(?<=[迎考与與加伝傳備堪耐添従從控整携湛蓄貯仕抑支替換植衰萎絶聳震憂飢構抱捉捕唱答終教訴誂譬据怯鍛揃違讃称給])へ",
    `${kanjiExcept("会會歌問越超")}へ(?=[てたるばずぬなよろざ]|ま[しすせ]|られ|させ|つつ|そう)`,
    `(?<=${FIRST_KANJI}${NOUNS_BEFORE_WA}問])は(?=[らりるれせずぬね]|しめ|っ[たて])`,
    `(?<=${FIRST_KANJI}${NOUNS_BEFORE_WA}問戦通])は(?=な[いかくけ])`,
    // 狂はんとす and 再び問はん, but 二合|はん炊く and 支払|はんい.
    `(?<=${FIRST_KANJI}${NOUNS_BEFORE_WA}合])は(?=ん)`,
    // 思はう is 思おう. Only these, as お通は|うつつ and 武蔵は|うまい are more frequent than all others.
    "(?<=[思言云行買使貰食喰笑追])は(?=う)",
  ].join("|"),
  "gu",
);
const MAY_HAVE_OLD_KANA = /\p{Script=Han}[ぁ-ん]?[はひふへゐゑ]/u;

export const isOlderForm = ({ reasons: [reason] }: { reasons: readonly string[] }) =>
  reason === OLD_SPELLING_REASON || reason === LITERARY_REASON;

/** 思い for 思ひ and 教える for 教へる, or null where a text has no old kana behind a kanji. */
export function inKanaOfToday(text: string): string | null {
  if (!MAY_HAVE_OLD_KANA.test(text)) return null;
  const today = text.replace(OLD_KANA, (kana, at: number) =>
    kana === "は" && text[at + 1] === "う" ? "お" : TODAY[kana],
  );
  return today === text ? null : today;
}

/** What goes on as another word: 川は|ずっと, 祝|はんぶん, 声は|りっぱ, お通|ひとり and 敵|ふたつ. */
const ANOTHER_WORD = new RegExp(
  "^(?:" +
    [
      "は(?:ず[っれ]|せ[っいめ]|れ[いっ]|れん[らが]|り[っんこゆ]|る[すい]|ぬる|ぬい[ぐだ]|ぬけ[るたなてだ]|ぬれ[るたて]|ね[むこるてだっ]|ら[くん]|ん(?:[いぶぱべぺ]|ばい|にん|だん|たい|てい|こ(?![とそ])))",
      "ひ(?:と[りつびまめ]|ど[いくか]|ら[きくめ]|きず|さしぶ|さしく|さ[さび]|ざ(?!ら)|そ[かむ]|び[くいか]|る[むん]|[っゃゅょ])",
      "ふ(?:た[つり]|たた[びむ]|つう|え[るたてな]|る[えう]|か[くさふま]|り[むかがを]|[っゃゅょ])",
    ].join("|") +
    ")",
);
/**
 * は and へ behind a noun are particles, 筋合は, 柳生へ, イスラム教へ and 20代へ, but for a clear verb: 法師答へて and
 * 昨日言はれた, and not 逮捕へ|たどる or 試合は|ずるい.
 */
const PARTICLE_BEHIND_NOUN =
  /^(?:は(?!ん|れ[たるてばま]|せ[たるてま]|ず(?![っいるられぶぼしば])|ぬ)|へ(?![てるばずざ給]|た(?![どちくっまい])|ま[しすせ]|な[いかけ]))/;
const ENDS_IN_NOUN = /[\p{Script=Han}ァ-ヺーA-Za-zＡ-Ｚａ-ｚ0-9０-９〇]$/u;
/** 今|きめる, 赤|きつね, 大変|うるさい and 激|ゆるい. */
const WORD_BEHIND_KANJI =
  /^\p{Script=Han}(?:き(?:っと|め[るたてよま]|れい|ちん|つ[いくね]|[ゃゅょん]|のう|のこ|つね)|うる[さおわせ]|ゆる(?:[いゆ]|かっ))/u;
/** What goes on as another form or word, 新し|い, 楽し|み and 苦し|そう, but for 苦しからず. */
const GOES_ON_BEHIND_SHI = /^(?:[いくけさそみむめ]|か(?!ら[んずざぬめ]))/;

/**
 * Whether a form in old kana or with a literary ending is something else where it stands: 柳生|へ, 筋合は|ない, お通|ひとり,
 * 勉|強し and 新し|い. `onPage` is the text from `surface` on. 給 stands behind a verb: 見給へ.
 */
export function isNoOlderForm(
  { reasons: [reason] }: { reasons: readonly string[] },
  surface: string,
  before: string,
  onPage: string,
): boolean {
  if (reason === LITERARY_REASON) {
    if (WORD_BEHIND_KANJI.test(onPage)) return true;
    if (!surface.endsWith("し")) return false;
    const isEndOfNoun = /^.し$/u.test(surface) && ENDS_IN_NOUN.test(before);
    return isEndOfNoun || GOES_ON_BEHIND_SHI.test(onPage.slice(surface.length));
  }
  const at = reason === OLD_SPELLING_REASON ? surface.search(OLD_KANA) : -1;
  if (at < 0) return false;
  // んと欲す is a phrase of its own, as behind 知らん.
  if (surface.endsWith("ん") && onPage.startsWith("と欲", surface.length)) return true;
  const fromKana = onPage.slice(at);
  if (ANOTHER_WORD.test(fromKana)) return true;
  const isOneKanji = /^(?!給)\p{Script=Han}$/u.test(surface.slice(0, at));
  return isOneKanji && ENDS_IN_NOUN.test(before) && PARTICLE_BEHIND_NOUN.test(fromKana);
}
