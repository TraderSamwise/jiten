/**
 * Common words that are a noun and a verb in speech, 朝|食べた and 頭|痛い. They are named with the endings of their
 * verb, as a rule for every common word cuts 以来|ずっと and 反対|って too, see reader-lookup-decisions.md.
 */
import { wordInNewForms } from "@tradersamwise/jiten-reader-core";

const END = "(?:$|[^ぁ-ゖ])";
/**
 * What goes on behind a plain form, up to a word that is not kana: 痛い|の治った and 出た|よね。 but not 体重|いったん,
 * 外出|たのしかった and 夕食|うなぎ.
 */
const PLAIN =
  "(?:から|けど|けれ|ので|のに|ん(?:だ(?!り)|で|じゃ)|なら|って|だろ|でしょ|です|まで|より|ほど|[くぐ]らい|[こご]ろ|とき|ため|" +
  "つもり|よう(?!や)|そう(?!と|なっ)|らし|みたい|じゃ|わけ|ばかり|ばっか|っぽ(?!う)|っけ|っす|の[はを]|ほう(?!れ)|やつ|こと|もの|ひと|ところ|まま|たび(?!れ)|べき|" +
  `はず|だけ(?![まるばなれた])|か(?:も|な|しら)|(?:の|が|に|も|と|か(?!が)|なあ?|よ|ねえ?|わ(?![さー])|ぞ|ぜ|さ|し)*${END})`;
const PAST = `た(?!しか|のし)(?:ら(?!ん)|り(?!な|とも)|${PLAIN})`;
const WANT = `た(?:い${PLAIN}|く(?:な|て)|かった)`;
const POLITE = `ま(?:す${PLAIN}|し[たょ]|せん)`;
const NOT = `な(?:い(?:で|${PLAIN})|かっ|きゃ|く(?:て|な|ちゃ)|けれ)`;
/** 前|進もう？ but not 前進|もう無理. */
const LET_US = `う(?:$|[^ぁ-ゖ\\p{Script=Han}]|ぜ|か(?!なり)|と(?!お)|よ${END}|ね|って)`;
/** 書いちゃった and 洗っとく. */
const SHORT = "(?:ちゃ(?:う|っ[たて])|と(?:く|い[たて]))";
const BEHIND_STEM = `(?:な(?:さい|よ|$|[。！!])|${POLITE}|${WANT}|ながら|すぎ)`;
/**
 * What goes on with a て. In 先行って|いつ, 手洗って|大事 and 外食って|たまに it quotes the noun, so each of these is a
 * word to its end.
 */
const BEHIND_TTE = [
  `る${PLAIN}|れ(?:ば|る|た)|${PAST}|て|ろ(?:${END}|よ)|ま(?:す${PLAIN}|し[たょ]|せん)|な(?:い(?:で|${PLAIN})|かっ|きゃ|くて|くちゃ)|ん(?:の|だ|で|じゃ|[？?])|って(?:${END}|[ねよ])|け(?:${END}|よ)`,
  `い(?:る${PLAIN}|た${PLAIN}|て|な[いか]|く${PLAIN}|き(?:ます|まし|たい)|けば|こう|い(?:よ(?![ねな])|ですか|か(?:${END}|な)))`,
  `く(?:る${PLAIN}|れ|ださ)|き(?:た${PLAIN}|て|ま[すし])|こ(?:い|よ|な(?:い(?!だ)|かっ|きゃ))|来[たてま]|行[っこ]`,
  `から(?!だ|い|か|あげ|っぽ)|も(?:いい|よ[いか]|ら[うえっいわお]|だめ)|み(?:たら|た${PLAIN}|て|る${PLAIN}|よう)|しま[うっえい]`,
  `お(?:い[でてた](?!る)|く${PLAIN}|け[ばる])|あげ[るたてよ]|ほし[いか]|らっしゃ`,
].join("|");
const TTE =
  `っ(?:${PAST}|${SHORT}|て(?:${BEHIND_TTE}|$|[。！!…、\\n]|` +
  `[よね]+${END}|そう${END}|待[つてっちた]|[帰戻][っるりろ]|寝[るたてよ]|食べ|逃げ|渡[しすっるり]|出(?:か|発|る|た)|ご飯|うがい|準備))`;

/** A verb as 食べる and 出る behind its stem, but no させ: 外出|させる is the noun. */
const ichidan = (not = NOT) =>
  `(?:る${PLAIN}|${PAST}|${WANT}|${POLITE}|${not}|て(?!き[にぱなと]|の|こと|なん|いう|やつ|か(?!ら)|つづ|すう|んさい|[言奴])|よ${LET_US}|ず(?:に|${END})|れ(?:ば|る|${NOT}|た|て)|` +
  `られ|ろ(?:${END}|よ)|ちゃ(?:う|っ[たて])|ながら)`;

/** A verb as 書く and 洗う, by its five kana and what it has before た and て: かきくけこ and い. */
function godan([a, i, u, e, o]: string, past: string): string {
  return (
    `(?:${a}(?:${NOT}|ず(?:に|${END})|れ[たてるま]|せ[たてるま])|${i}${BEHIND_STEM}|${u}${PLAIN}|` +
    `${e}(?:${END}|よ|ば|る|${NOT}|た|て)|${o}${LET_US}|${past})`
  );
}
const IN_KU = godan("かきくけこ", `い(?:${PAST}|${SHORT}|て)`);
const IN_RU = godan("らりるれろ", TTE);
const IN_U = godan("わいうえお", TTE);
const IN_TSU = godan("たちつてと", TTE);
const IN_MU = godan("まみむめも", `ん(?:${PAST.replace("た", "だ")}|で)`);
const IN_BU = godan("ばびぶべぼ", `ん(?:${PAST.replace("た", "だ")}|で)`);
/** 行く is as 書く, but for 行った and 行って. */
const IKU = godan("かきくけこ", TTE);
const ADJECTIVE = `(?:い${PLAIN}|く(?:て|な[いかくっらりるれ]|${END})|かった|けれ|すぎ)`;

/** 食った is none of 朝食, but 食って quotes it mostly, 外食って|高い. */
const EAT = `(?:べ(?!つ[にのべ]|ん[とり])|わ${NOT}|う(?!に|な\\p{Script=Han})${PLAIN}|え(?:ば|る)|い(?:すぎ|${WANT})|お${LET_US}|っ(?:${PAST}|て(?!ほし|みた|い[くけい])(?:${BEHIND_TTE})))`;
const HURT = `(?:${ADJECTIVE}|そう(?:${END}|[だでなに])|え${END}|め${ichidan()}|む${PLAIN}|んで)`;
const WARM = `(?:か(?:い(?![？?に])${PLAIN}|く(?:て|な)|かった)|め${ichidan()}|ま${IN_RU})`;

const NOUN_AND_VERB: [nouns: string, endings: string][] = [
  ["[朝昼夕晩夜肉草外]食", EAT],
  ["[頭腹腰]痛", HURT],
  // 外出|ない and 外見|ない are the noun, 外|出なきゃ is none.
  ["外[出見]", ichidan("な(?:きゃ|くちゃ|いで|いと(?!き))")],
  ["私見", ichidan()],
  ["[外私]見", `(?:え${ichidan()}|せて|に(?:行|来|い[くっこき]|き[たて]))`],
  ["体重", `(?:${ADJECTIVE}|た(?:い${PLAIN}|く[てな]|かった))`],
  ["肉薄|首長", ADJECTIVE],
  ["体温", WARM],
  ["声明", `る${ADJECTIVE}`],
  ["私大", `(?:き${ADJECTIVE}|好き|嫌い|丈夫|変(?:$|[。、！!？?だなで]))`],
  // Behind って、 is mostly what is said of the noun. 手洗って、 is none, as that noun is written 手洗い.
  ["[先夜奥]行", `(?!って、)(?:${IKU}|われ[たてるま])`],
  // 雲 and いて座 stand in the sky.
  ["夜空", `(?!くも|いて座)${IN_KU}`],
  ["[本文図]書|歯磨|物置", IN_KU],
  [
    "手動",
    `(?:${IN_KU}|か(?:さ(?:${NOT}|れ|せ)|し(?:${PAST}|て|${BEHIND_STEM})|す${PLAIN}|せ(?:[ばるてた]|${NOT})|そ${LET_US}))`,
  ],
  ["頭上", `(?:が(?:${IN_RU}|んな[いかく])|げ${ichidan()})`],
  ["手足", `(?:り${ichidan()}|ら(?:${NOT}|ん${END}))`],
  ["手洗", IN_U],
  ["水洗", `(?!って、)${IN_U}`],
  ["中立", `(?!って[、よね])${IN_TSU}`],
  ["お?金持|[面子]持", `(?:${IN_TSU}|って(?:行[かきく]|来[なるい]))`],
  ["川下", `(?!って、)(?:${IN_RU}|りる${PLAIN})`],
  ["中入", `(?!って、)${IN_RU}`],
  ["[爪缶]切|魚釣", IN_RU],
  // 先進|みたい is the noun.
  ["[前先]進", `(?!みたい)${IN_MU}`],
  ["外遊", IN_BU],
  // 三年|生まれ.
  [".*年生", "まれ"],
  // 元|来た道, but 元来|たいへん and 元来|ただの石.
  ["元来", "た\\p{Script=Han}"],
];
const NOUNS = new RegExp(`^(?:${NOUN_AND_VERB.map(([nouns]) => nouns).join("|")})$`, "u");
const WITH_VERB = new RegExp(
  `^(?:${NOUN_AND_VERB.map(([nouns, endings]) => `(?:${nouns})\\n${endings}`).join("|")})`,
  "u",
);

/**
 * Whether `word` is there only by chance, as a verb begins with its last kanji and goes on in `behind`. 歯磨き is so
 * in 歯|磨きました, but not in 歯磨きする.
 */
export function isNounBeforeVerb(word: string, behind: string): boolean {
  const [, kanji, kana] = /^(.+?)([きいりび]?)$/u.exec(word) ?? [];
  if (!kanji) return false;
  const noun = wordInNewForms(kanji) ?? kanji;
  return NOUNS.test(noun) && WITH_VERB.test(`${noun}\n${kana}${behind}`);
}
