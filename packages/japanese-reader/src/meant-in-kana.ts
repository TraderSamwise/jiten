/**
 * What everyday words in kana mostly mean where the dictionary says something else, or cannot tell. It marks 吐く and
 * 摂る as usually in kana and 着く and 取る not, so つく and とる were the rarer ones. The list is closed, each was
 * counted, see reader-lookup-decisions.md. What was first is second.
 */

interface Meaning<T> {
  meant: T;
  before?: RegExp;
  after?: RegExp;
}

const HAN_OR_KATAKANA = "[\\p{Script=Han}ァ-ヺー々]";
const LENGTH_OF_TIME = /(?:年|月|日|時間|分|週間?|何年も|しばらく|時)[がは]?$/;

/** By the dictionary form in kana, the first that fits: the headword of what is meant, "" for one without kanji. */
const WORDS: Readonly<Record<string, readonly Meaning<string>[]>> = {
  // 何て美しい and 彼は何て, but 泣くなんて.
  なんて: [{ meant: "何て", before: /(?:^|[は。！？「『（\s])$/ }, { meant: "" }],
  とる: [{ meant: "取る" }],
  // 内 in 彼らのうち and 寒いうち, 家 in 私のうち and うちの子は.
  うち: [{ meant: "内", before: /(?<!私|わたし|僕|ぼく|俺|おれ|自分|誰か)の$|[るたいぬくう]$/ }],
  いつか: [{ meant: "何時か", before: /(?:^|[^月])$/ }],
  つく: [
    { meant: "吐く", before: /(?:嘘|うそ|ウソ|息|いき|悪態)(?:[をはも]|ばかり)?$/ },
    { meant: "就く", before: /(?:席|地位|職|任務?|位|仕事|眠り|途)に$/ },
    { meant: "着く", before: /[にへ]$/ },
    { meant: "付く" },
  ],
  // Not 位におごる.
  おごる: [{ meant: "奢る", before: /(?:^|[^に])$/ }],
  がち: [{ meant: "勝ち" }],
  かむ: [{ meant: "噛む", before: /(?:^|(?<!鼻を|はなを).)$/s }],
  // Not 思いわずらう and 寝わずらう.
  わずらう: [{ meant: "患う", before: /(?:^|[^いきちにみり寝])$/ }],
  うたう: [{ meant: "歌う" }],
  おさえる: [{ meant: "押さえる" }],
  たつ: [{ meant: "経つ", before: LENGTH_OF_TIME }],
  ひく: [{ meant: "引く" }],
  // Not 皮をむく and すりむく.
  むく: [{ meant: "向く", before: /(?:^|(?<!皮を|かわを|すり|擦り).)$/s }],
  // 否 opens a sentence.
  いや: [{ meant: "嫌", before: /[はがも]$/ }],
  よき: [{ meant: "良き" }],
  かも: [{ meant: "" }],
};

/** By the form as it is written: the word that it is a form of, or itself where it is no form of 吸う or 出る. */
const FORMS: Readonly<Record<string, readonly Meaning<string>[]>> = {
  // して|くれ, and 暮れ in 年のくれ.
  くれ: [{ meant: "くれる", before: /[てでをもと]$/ }],
  // Not ありの巣.
  あり: [{ meant: "ある", after: /^(?![がをはのも]|たち)/ }],
  // 鳥がなく and なくな are 鳴く and 泣く, but 時間がなく、.
  なく: [
    {
      meant: "ない",
      before: new RegExp(`(?:[もくは]|${HAN_OR_KATAKANA})$`, "u"),
      after: /^(?!な)/,
    },
    { meant: "ない", after: /^、/ },
  ],
  おり: [{ meant: "おる", before: /[てでず]$/ }],
  // Not 山のいただき.
  いただき: [{ meant: "いただく", before: /(?:^|[^の])$/, after: /^(?![にへをの])/ }],
  しまい: [{ meant: "しまう", before: /[てで]$/ }],
  おけ: [{ meant: "おく", before: /[てで]$/ }],
  やり: [{ meant: "やる", before: /[をへてで]$/, after: /^(?![がをはのも])/ }],
  とり: [{ meant: "とる", before: /[をに]$/, after: /^(?![がをはのも])/ }],
  し: [{ meant: "する", before: new RegExp(`(?:[をに]|${HAN_OR_KATAKANA})$`, "u") }],
  なり: [{ meant: "なる", before: /[くにとう]$/ }],
  // Not 電話にでない.
  でない: [{ meant: "でない", before: /(?:^|[^がにをへ])$/ }],
  でなかった: [{ meant: "でない", before: /(?:^|[^がにをへ])$/ }],
  // Not たばこはすいません.
  すいません: [{ meant: "すいません", before: /(?:^|[^をは])$/ }],
  // Not 服をきています.
  きています: [{ meant: "くる", before: /(?:^|[^を])$/ }],
  きていない: [{ meant: "くる", before: /(?:^|[^を])$/ }],
};

function meaningHere(
  meanings: readonly Meaning<string>[] | undefined,
  before: string,
  after: string,
): string | null {
  const here = meanings?.find(
    (meaning) => (meaning.before?.test(before) ?? true) && (meaning.after?.test(after) ?? true),
  );
  return here?.meant ?? null;
}

const has = (table: object, key: string) => Object.prototype.hasOwnProperty.call(table, key);

/** `entries` of `word`, a dictionary form in kana, with the one first that is meant between `before` and `after`. */
export function meantFirst<T extends { kanji: readonly { text: string }[] }>(
  entries: readonly T[],
  word: string,
  before: string,
  after: string,
): T[] {
  const meant = has(WORDS, word) ? meaningHere(WORDS[word], before, after) : null;
  const first = meant !== null && entries.find(({ kanji }) => (kanji[0]?.text ?? "") === meant);
  return first ? [first, ...entries.filter((entry) => entry !== first)] : [...entries];
}

/** The word that `form` in kana is a form of between `before` and `after`, itself if it is none, or null if not listed. */
export function wordOfForm(form: string, before: string, after: string): string | null {
  return has(FORMS, form) ? meaningHere(FORMS[form], before, after) : null;
}
