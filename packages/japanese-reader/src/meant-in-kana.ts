/**
 * What everyday words in kana mostly mean where the dictionary says something else, or cannot tell. It marks 吐く and
 * 摂る as usually in kana and 着く and 取る not, so つく and とる were the rarer ones. The list is closed, each was
 * counted, see reader-lookup-decisions.md. What was first is second.
 */

interface Meaning {
  meant: string;
  before?: RegExp;
  after?: RegExp;
}

const HAN_OR_KATAKANA = "[\\p{Script=Han}ァ-ヺー々]";
const PERSON =
  "(?:私|わたし|あたし|僕|ぼく|俺|おれ|自分|誰か|さん|ちゃん|くん|君|彼|彼女|友達|友だち|ともだち|隣|となり|母|父|先生|あなた)";
const LENGTH_OF_TIME = new RegExp(
  "(?:[一二三四五六七八九十百千何数半０-９0-9](?:年|[かヶカケ]?月|日|時間|分|秒|週間?)間?|時間?|年月|月日|歳月|とき|しばらく)" +
    "(?:ほど|ばかり|以上)?[がはも]?$",
);
/** Not a pause, nor what makes it another thing: うそに気がつく. */
const NEAR = "(?:(?![にが])[^、。「」]){0,6}$";

/** By the dictionary form in kana, the first that fits: the headword of what is meant, "" for one without kanji. */
const WORDS: Readonly<Record<string, readonly Meaning[]>> = {
  // 何て美しい, 彼は何て and 英語で何て言う, but 泣くなんて.
  なんて: [
    { meant: "何て", before: /(?:^|[は。！？…「『（\s])$/ },
    { meant: "何て", before: /[でにを、]$/, after: /^(?:言|い[うっいわ]|読|呼|書)/ },
    { meant: "" },
  ],
  // "Must not", but 遺憾 in いかんながら and 如何 in 結果いかんで and 結果のいかんに.
  いかん: [
    {
      meant: "行かん",
      before:
        /(?:^|[^ぁ-ん\p{Script=Han}]|[はがてでとばも]|きゃ|ちゃ|じゃ|なら|納得|合点|わけに|うまく|上手く)$/u,
      after: /^(?!せん|とも|なが|なく|に|を|が(?!な))/,
    },
  ],
  とる: [
    { meant: "摂る", before: /(?:食|食事|栄養|水分|睡眠|ご飯|ごはん)[をはも]$/ },
    { meant: "取る" },
  ],
  // 内 in 彼らのうち and 寒いうち, 家 in 友達のうち, 早くうちに and うちの子は.
  うち: [
    {
      meant: "家",
      before: new RegExp(`${PERSON}の$`),
      after: /^(?!の|[一二三四五六七八九十何誰ど０-９])/,
    },
    { meant: "家", after: /^へ/ },
    {
      meant: "内",
      before: /の$|(?<!早く|はやく|もう|よく|近く|そう|どう|こう)(?<=[るたいぬくう])$/,
    },
  ],
  // Not 五徳, a trivet.
  ごとく: [{ meant: "如く" }],
  いつか: [{ meant: "何時か", before: /(?:^|[^月])$/ }],
  つく: [
    { meant: "吐く", before: new RegExp(`(?:嘘|噓|うそ|ウソ|息(?!子)|悪態)${NEAR}`) },
    { meant: "突く", before: /を$/ },
    { meant: "就く", before: /(?:席|地位|職|任務?|位|仕事|眠り|途|座|椅子)に$/ },
    { meant: "着く", before: /[にへ]$/ },
    {
      meant: "点く",
      before: /(?:電気|電[灯燈]|明かり|あかり|灯|火|ランプ|ライト|テレビ)[がはも]$/,
    },
    { meant: "付く" },
  ],
  // Not 位におごる and おごることなく.
  おごる: [{ meant: "奢る", before: /(?:^|[^に])$/, after: /^(?!こと|者)/ }],
  がち: [{ meant: "勝ち" }],
  かむ: [{ meant: "擤む", before: new RegExp(`(?:鼻|はな)${NEAR}`) }, { meant: "噛む" }],
  // 煩う in 思いわずらう and 心をわずらう.
  わずらう: [
    { meant: "患う", before: /(?:^|[^いきちにみり寝])(?<!心を|末を)$/ },
    { meant: "煩う" },
  ],
  // Not 天才とうたわれる.
  うたう: [{ meant: "歌う", before: /(?:^|[^と])$/ }],
  たつ: [{ meant: "経つ", before: LENGTH_OF_TIME }],
  ひく: [
    {
      meant: "弾く",
      before: /(?:ピアノ|ギター|[バヴ]ァ?イオリン|チェロ|オルガン|ハープ|琴|三味線?|曲)を$/,
    },
    { meant: "轢く", before: new RegExp(`(?:車|トラック|バス|バイク)[がにはも]${NEAR}`) },
    { meant: "引く" },
  ],
  // 剥く with an object that is no direction: りんごをむく, but 下をむく.
  むく: [
    {
      meant: "向く",
      before:
        /(?:下|上|横|前|後ろ?|右|左|外|内|顔|方|ほう|北|南|東|西|うしろ|した|うえ|よこ|まえ|っち|っぽ|向う|向こう|むこう)を$/,
    },
    { meant: "剥く", before: /を$/ },
    { meant: "向く" },
  ],
  // 否 opens a sentence, also in それはいや、違う.
  いや: [
    { meant: "嫌", before: /[はがも]$/, after: /^(?!、)/ },
    { meant: "嫌", after: /^な(?![んに])/ },
  ],
  よき: [{ meant: "良き" }],
  // Not かもの親子.
  かも: [{ meant: "", after: /^(?![がをの])/ }],
};

/** By the form as it is written: the word that it is a form of, or itself where it is no form of 吸う or 出る. */
const FORMS: Readonly<Record<string, readonly Meaning[]>> = {
  // して|くれ, and 暮れ in 年のくれ.
  くれ: [{ meant: "くれる", before: /[てでをと]$/ }],
  // Not ありの巣.
  あり: [{ meant: "ある", after: /^(?![がをはのもにと]|たち)/ }],
  // 鳥がなく and なくのは are 鳴く and 泣く, but 時間がなく、.
  なく: [
    {
      meant: "ない",
      before: new RegExp(`(?:[もくは]|${HAN_OR_KATAKANA})$`, "u"),
      after: /^(?![なのもこと声])/,
    },
    { meant: "ない", after: /^、/ },
  ],
  おり: [{ meant: "おる", before: /[てでず]$/ }],
  // Not 白いいただきに.
  いただき: [{ meant: "いただく", before: /(?:^|[^の])$/, after: /^(?![にへをのが])/ }],
  しまい: [{ meant: "しまう", before: /[てで]$/ }],
  おけ: [{ meant: "おく", before: /[てで]$/ }],
  やり: [{ meant: "やる", before: /[をへてで]$/, after: /^(?![がをはのも])/ }],
  とり: [{ meant: "とる", before: /[をに]$/, after: /^(?![がをはのも])/ }],
  // 準備し, but not 山高し.
  し: [{ meant: "する", before: new RegExp(`(?:[をに]|${HAN_OR_KATAKANA}{2})$`, "u") }],
  // Not 聞くなり, as soon as.
  なり: [
    {
      meant: "なる",
      before: /(?:[にと]|(?<![聞着行書置開泣続動働付引向吐解説抱描歩巻除届叩])く)$/,
    },
  ],
  // Not 電話にでない and 誰もでない.
  でない: [{ meant: "でない", before: /(?:^|[^がにをへもはら])$/ }],
  でなかった: [{ meant: "でない", before: /(?:^|[^がにをへもはら])$/ }],
  // Not たばこはすいません.
  すいません: [{ meant: "すいません", before: /(?:^|[^をはも])$/ }],
  // Not 服をきています.
  きています: [{ meant: "くる", before: /(?:^|[^を])$/ }],
  きていない: [{ meant: "くる", before: /(?:^|[^を])$/ }],
};

function meaningHere(meanings: readonly Meaning[], before: string, after: string): string | null {
  // A book for children has a space between two words.
  const front = before.replace(/[ \t\u00a0\u3000]+$/, "");
  const here = meanings.find(
    (meaning) => (meaning.before?.test(front) ?? true) && (meaning.after?.test(after) ?? true),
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
