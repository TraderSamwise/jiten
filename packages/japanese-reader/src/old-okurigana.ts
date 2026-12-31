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

/**
 * The kana that a verb had behind its kanji before the reform. は, ひ and へ are more often a particle or
 * the start of the next word, so they count only behind a kanji that is seldom a noun by itself, and は only before the
 * rest of a verb: 言はない and 迎へる, but 損は|ない, 会|へ and 今|ひどい.
 */
const OLD_KANA = new RegExp(
  [
    `${kanjiExcept("")}[ふゐゑ]`,
    `${kanjiExcept("今初晩青赤白黒長細太短")}ひ`,
    `${kanjiExcept("会會歌問越事生")}へ`,
    "(?<=(?<!\\p{Script=Han})[^\\P{Script=Han}会會歌味問害損能意論舞唄恋荷敵番商喪息])は(?=[らりるれせずぬね]|しめ|っ[たて]|な[いかくけ])",
    // 思はう is 思おう. Only these, as お通は|うつつ and 武蔵は|うまい are more frequent than all others.
    "(?<=[思言云行買使貰食喰笑追])は(?=う)",
  ].join("|"),
  "gu",
);

export const isOlderForm = ({ reasons: [reason] }: { reasons: readonly string[] }) =>
  reason === OLD_SPELLING_REASON || reason === LITERARY_REASON;

/** 思い for 思ひ and 教える for 教へる, or null where a text has no old kana behind a kanji. */
export function inKanaOfToday(text: string): string | null {
  if (!/[はひふへゐゑ]/.test(text)) return null;
  const today = text.replace(OLD_KANA, (kana, at: number) =>
    kana === "は" && text[at + 1] === "う" ? "お" : TODAY[kana],
  );
  return today === text ? null : today;
}

/** What begins on は or ひ and goes on as another word: 川は|ずっと, 声は|りっぱ and お通|ひとり. */
const ANOTHER_WORD =
  /^(?:は(?:ずっ|せ[っいめ]|れ[いっん]|り[っんこゆ]|る[すい]|ぬ[るけれい]|ね[むこるてだっ]|ら[くん])|ひ(?:と[りつびまめ]|ど[いくか]|ら[きくめ]|き[つず]|さ|ざ(?!ら)|そ[かむめ]|[っゃゅょ]))/;
/** は and へ behind a noun are particles, 筋合は, 柳生へ and イスラム教へ, but for the へ of 法師答へて. */
const PARTICLE_BEHIND_NOUN = /^(?:は|へ(?![てるばずざ給]))/;
const ENDS_IN_NOUN = /[\p{Script=Han}ァ-ヺーA-Za-zＡ-Ｚａ-ｚ]$/u;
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
    if (!surface.endsWith("し")) return false;
    const isEndOfNoun = /^.し$/u.test(surface) && ENDS_IN_NOUN.test(before);
    return isEndOfNoun || GOES_ON_BEHIND_SHI.test(onPage.slice(surface.length));
  }
  const at = reason === OLD_SPELLING_REASON ? surface.search(OLD_KANA) : -1;
  if (at < 0) return false;
  const fromKana = onPage.slice(at);
  if (ANOTHER_WORD.test(fromKana)) return true;
  const isOneKanji = /^(?!給)\p{Script=Han}$/u.test(surface.slice(0, at));
  return isOneKanji && ENDS_IN_NOUN.test(before) && PARTICLE_BEHIND_NOUN.test(fromKana);
}
