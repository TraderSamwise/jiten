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
  "つもり|よう(?!や)|そう(?!と|なっ)|らし|みたい|じゃ|わけ|ばかり|ばっか|っぽ|っけ|っす|こと|もの|ひと|ところ|まま|たび|べき|" +
  `はず|だけ(?![まるばなれた])|か(?:も|な|しら)|(?:の|が|に|も|と|か(?!が)|なあ?|よ|ね|わ(?![さー])|ぞ|ぜ|さ|し)*${END})`;
const PAST = `た(?:ら(?!ん)|り(?!な|とも)|${PLAIN})`;
const WANT = `た(?:い${PLAIN}|く(?:な|て)|かった)`;
const POLITE = `ま(?:す${PLAIN}|し[たょ]|せん)`;
const NOT = `な(?:い(?:で|${PLAIN})|かっ|きゃ|くて|くちゃ|けれ)`;
/** 前|進もう？ but not 前進|もう無理. */
const LET_US = `う(?:$|[^ぁ-ゖ\\p{Script=Han}]|[かぜ]|と(?!お)|よ${END}|ね|って)`;
/** 書いちゃった and 洗っとく. */
const SHORT = "(?:ちゃ(?:う|っ[たて])|と(?:く|い[たて]))";
const BEHIND_STEM = `(?:なさい|${POLITE}|${WANT}|ながら|すぎ)`;
/** A て that quotes the word before it is no form: 先行って|いつ, 手洗って|大事 and 外食って|高い. */
const TTE_AND_MORE =
  "(?:る|た(?![くぶ]|の[しみ]|い[へせ])|て|ろ|ま[すし]|な(?:い|かっ|きゃ|くて|くな)|から|も(?![うっのしん])|み[たてるよ]|しま|くだ|くれ|くる|" +
  "き[たてま]|こ(?:い|よ|な)|ん(?:の|だ|で|じゃ|[？?])|あげ|やる|やっ|い(?:い(?:よ(?!ね)|です|か)|る|た(?!だ)|て|っ[たて]|き|く(?![つら])|け|こ|な)|お(?:い(?!し)|く|け)|ほし|来|行)";
const TTE = `っ(?:${PAST}|${SHORT}|て(?:${TTE_AND_MORE}|$|[。、！!…\\n]|[よね]+${END}|そう${END}|待|帰|戻|寝|食べ|逃|渡|出(?:か|発|る|た)))`;

/** A verb as 食べる and 出る behind its stem, but no させ: 外出|させる is the noun. */
const ichidan = (not = NOT) =>
  `(?:る${PLAIN}|${PAST}|${WANT}|${POLITE}|${not}|て(?!き[にぱな]|の|こと|なん|いう|やつ|[言奴])|よ${LET_US}|ず(?:に|${END})|れ(?:ば|る|${NOT}|た|て)|` +
  `られ|ろ(?:${END}|よ)|ちゃ(?:う|っ[たて])|ながら|に(?:行|来|い[くっこき]))`;

/** A verb as 書く and 洗う, by its five kana and what it has before た and て: かきくけこ and い. */
function godan([a, i, u, e, o]: string, past: string): string {
  return (
    `(?:${a}(?:${NOT}|ず(?:に|${END})|ん${END}|れ[たてるま]|せ[たてるま])|${i}${BEHIND_STEM}|${u}${PLAIN}|` +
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
const EAT = `(?:べ(?!つ[にのべ])|わ${NOT}|う${PLAIN}|え(?:ば|る)|い(?:すぎ|${WANT})|お${LET_US}|っ(?:${PAST}|て${TTE_AND_MORE}))`;
const HURT = `(?:${ADJECTIVE}|そう(?:${END}|[だでなに])|え${END}|め${ichidan()}|む${PLAIN}|んで)`;
const WARM = `(?:か(?:い(?![？?に])${PLAIN}|く(?:て|な)|かった)|め${ichidan()}|ま${IN_RU})`;

const NOUN_AND_VERB: [nouns: string, endings: string][] = [
  ["[朝昼夕晩夜肉草外]食", EAT],
  ["[頭腹腰]痛", HURT],
  // 外出|ない and 外見|ない are the noun, 外|出なきゃ is none.
  ["外[出見]", ichidan("な(?:きゃ|くちゃ|いで)")],
  ["私見", ichidan()],
  ["[外私]見", `(?:え${ichidan()}|せて)`],
  ["体重|肉薄|首長", ADJECTIVE],
  ["体温", WARM],
  ["声明", `る${ADJECTIVE}`],
  ["私大", `(?:き${ADJECTIVE}|好き|嫌い|丈夫|変)`],
  ["[先夜奥]行", `(?:${IKU}|われ[たてるま])`],
  ["夜空|[本文図]書|歯磨|物置|値引", IN_KU],
  [
    "手動",
    `(?:${IN_KU}|か(?:さ(?:${NOT}|れ|せ)|し(?:${PAST}|て|${BEHIND_STEM})|す${PLAIN}|せ(?:[ばるてた]|${NOT})|そ${LET_US}))`,
  ],
  ["頭上", `(?:が(?:${IN_RU}|んな[いかく])|げ${ichidan()})`],
  ["手足", `(?:り${ichidan()}|ら(?:${NOT}|ん${END}))`],
  ["[水手]洗", IN_U],
  // 中立って、 and 中立ってね name the noun.
  ["中立", `(?!って[、よね])${IN_TSU}`],
  ["お?金持|[面子]持", IN_TSU],
  ["川下|[爪缶]切|魚釣|中入", IN_RU],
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
