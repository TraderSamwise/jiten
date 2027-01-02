import { toHiragana } from "wanakana";
import { N_STEM, N_STEM_BEFORE_SA, N_STEM_OF_ICHIDAN, NEGATIVE_N_REASON } from "./negative-n";
import {
  ORU_ENDINGS,
  ORU_STEM,
  ORU_STEM_BEFORE_I,
  ORU_STEM_BEFORE_SHI,
  TE_ORU_REASON,
} from "./te-oru";
import { inKanaOfToday, LITERARY_REASON, OLD_SPELLING_REASON } from "./old-okurigana";

// ─── POS type bitmasks ───
// These constrain which deinflection rules can apply to which word types
const V1 = 1; // ichidan verb
const V5 = 2; // godan verb
const ADJ = 4; // i-adjective
const SURU = 8; // suru verb
const KURU = 16; // kuru verb
const IKU = 32; // iku verb (special te-form)
// A conjugated ～たい that cannot be a past tense: 尋ねたくて is, but the たく of
// 尋ねたくらい is 尋ねた + くらい, so the bare adverbial does not carry this bit.
const TAI = 64;

/**
 * Undoing ～ておく is a guess about a contraction, so the lookup lets a reading
 * that needs no guess win first: かいときました is 書いとく, an entry of its own,
 * and must not be answered with 買い手.
 */
export const TE_OKU_REASON = "te-oku (casual)";
/**
 * Stripping する leaves the noun the word was built from, and the reader marks
 * a bookmark on just that noun: 勧誘される is highlighted on 勧誘.
 */
export const SURU_NOUN_REASON = "suru-verb noun";
/** Same rule for ～ちゃう / ～じゃう, the contraction of ～てしまう / ～でしまう. */
export const TE_SHIMAU_REASON = "te-shimau (casual)";
/** Undoing any of these is a guess; a reading that needs no guess wins first. */
export const CONTRACTION_REASONS: ReadonlySet<string> = new Set([
  TE_OKU_REASON,
  TE_SHIMAU_REASON,
  TE_ORU_REASON,
]);
const ANY = 0xff;
/**
 * Everything but a godan verb. The masu-stem rules type their output V5, so a
 * contraction rule carrying this cannot latch onto one: without it 云っちゃい
 * became 云っちゃう and then 言う, swallowing the いけない of 云っちゃいけない,
 * which is ～てはいけない and a different contraction entirely.
 */
const NOT_MASU_STEM = ANY & ~V5;

/**
 * A bit only the untouched surface carries. Every rule types its output as a
 * real verb class, so a rule asking for RAW fires on the text as written and
 * never on another rule's output. Contractions need that: どほっとかれる went
 * passive → どほっとく → te-oku → どほって → どほう, the crossbow 弩砲, out of a
 * span starting inside よっぽど.
 */
const RAW = 0x80;
/**
 * `ANY` as a rule's OUTPUT. `ANY` includes `RAW`, so a rule that emits it
 * hands the next rule a surface that was never written — which is how
 * よぎなくさせる reached 余儀る through the suru-noun rule.
 */
const ANY_OUTPUT = ANY & ~RAW;

/** What くださる, なさる, いらっしゃる, おっしゃる and ござる keep before い. */
const V5ARU_STEM = /[ゃさざ仰座]$/u;
/** Ichidan 降りる, 下りる, 足りる and 借りる share a stem with a godan verb, so 降りたく + せに is theirs. */
const GODAN_RI_STEM = /(?![降下足借])[\u3005\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff]$/u;
/**
 * みたい after kana is the "like" of 子どもみたい, bar the し of 楽しみたい; after 生
 * it is 学生みたい. Neither is 揉む or 生む.
 */
const MITAI_STEM = /(?!生)[し\u3005\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff]$/u;
/** 友達と + いたい and これくらい + たくさん, not 問う and 食らう. */
const ITAI_STEM = /^(?![かま]$)(?!.*(?:[はとに]|[くぐ]ら)$)/u;
/** A particle or adverb in front of する: 何か + したい, だから + したくない. */
const NOT_A_STEM = "[がもはかだり]|から|だけ|かり|[はなき]り|[あつ]まり|[もそこ]う";
const SURU_STEM = new RegExp(`^(?!(?:${NOT_A_STEM})$)`, "u");
/** The same before ～ません and ～ます, with 人は + いません and どう + いたします. */
const POLITE_STEM = new RegExp(`^(?!(?:${NOT_A_STEM})し$|[はかと]い$|.*[ぁ-ん]いたし$)`, "u");
/** 尽きたい is 尽きる; the furigana would take 尽く, the adverb ことごとく. */
const KITAI_STEM = /[^尽]$/u;
/** The same before ～なきゃ, with 彼で + なきゃ. */
const NAKYA_STEM = new RegExp(`^(?!(?:${NOT_A_STEM})し$|で$)`, "u");

/** An ichidan stem ends in an え/い-row kana, or any kanji. */
const V1_STEM =
  /[えけげせぜてでねへべぺめれいきぎしじちぢにひびぴみり\u3005\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff]$/u;

/** The same before ～ねば, where せ behind these is of せねば: そうせねば is no 添う, nor きれいにせねば 似せる. */
const NEBA_STEM = new RegExp(`^(?!せ$|.*[うにとをがはも]せ$).*${V1_STEM.source}`, "u");

/** The same before れる for られる. In kana only やめれる and its like: あきれる is not 飽きる. */
const RA_LESS_STEM = new RegExp(
  `^(?=.*[\\u4e00-\\u9fff\\u3400-\\u4dbf\\uf900-\\ufaff]|.+[えけげせぜてでねへべぺめれ]$).*${V1_STEM.source}`,
  "u",
);

// Passive, causative, and potential forms are themselves ichidan verbs.
// When they conjugate (past, negative, etc.), the V1 deinflection strips
// the conjugation and outputs V1. The next step must still recognize the
// passive/causative/potential ending, so these rules accept V1 as well.
const V5_OR_V1 = V5 | V1;
const V5_OR_IKU = V5 | IKU;
const SURU_OR_V1 = SURU | V1;
const KURU_OR_V1 = KURU | V1;

/** 近き and 美しき, and neither 好き, 難き かたき nor 小き|ざみ. */
const LITERARY_KI_STEM = /(?:[^\P{Script=Han}好難小]|\p{Script=Han}し)$/u;
/** 高し, and not 円|しか, 熱した, 若し もし, or 良し, which is an entry. */
const LITERARY_SHI_STEM = /[近遠高低長短多深浅強弱早遅広狭暗寒古軽濃薄堅易]$/u;
/** 美し and 難し, and not 愛し of 愛す, 正し of 正す, 激し of 激す or 清々した. */
const LITERARY_SHII_STEM = /[^\P{Script=Han}々愛約労覚熱正著均委激]$/u;
/**
 * 狭 and 柔らか before すぎる, and neither 難し nor a word in kana: いすぎる is not いい. The rest are words of their own with
 * a rare adjective beside them, 面倒い めんどい and 夏い, or are mostly of another, 難い にくい.
 */
const TOO_STEM =
  /\p{Script=Han}[ぁ-ん]*$(?<![し来難円夏晩闇雑謎美全今小旧初懐紅朱緋丹]|(?<!可)愛|高価|面倒|微妙|容易|上手|執拗|執念|意味深|初心|蒼白|敏捷|間近|身近|気軽|身軽|意地悪|非道|刹那)/u;
/** Before すぎる, where 食べすぎる, 寝すぎる and 出すぎる are entries. Not 得すぎる, which is とく. */
const VERB_OF_ONE_KANJI = /^[見着似煮居来]$/;
const KANJI_STEM = /[^\P{Script=Han}超]$/u;
/** 燃ゆる is 燃える, and 報ゆる 報いる. */
const YURU_OF_ERU_STEM = /[^\P{Script=Han}超報老悔]$/u;
const YURU_OF_IRU_STEM = /[報老悔]$/;

const VERBS_WITH_N_IN_KANA: readonly (readonly [stem: string, verb: string, type: number])[] = [
  ["せ", "する", SURU],
  ["でき", "できる", V1],
  ["くれ", "くれる", V1],
  ["いら", "いる", V5],
  ["やら", "やる", V5],
  ["しら", "しる", V5],
  ["おら", "おる", V5],
  ["かまわ", "かまう", V5],
  ["もらわ", "もらう", V5],
];

interface DeinflectRule {
  from: string;
  to: string;
  typeIn: number;
  typeOut: number;
  reason: string;
  /** Minimum stem length left after stripping `from`. Guards 1-char inputs. */
  minStem?: number;
  /**
   * Undoing this rule is a guess about what the page meant, so a reading that
   * needs no guess wins first: 弛まぬ and でなく are entries, and answering
   * them with 緩む and 出る is reaching past a word the dictionary has.
   */
  guess?: boolean;
  /**
   * What has to be in front of the ending. Only an え/い-row kana or a kanji can
   * end an ichidan stem, so without it お小遣い**が**なくて deinflects to がる and
   * answers a particle with a verb.
   */
  stem?: RegExp;
}

/** What stands before ～ず, and the verb it is of. */
const NEGATIVES: [stem: string, to: string, verb: number][] = [
  ["", "る", V1],
  ["わ", "う", V5],
  ["か", "く", V5],
  ["が", "ぐ", V5],
  ["さ", "す", V5],
  ["た", "つ", V5],
  ["な", "ぬ", V5],
  ["ば", "ぶ", V5],
  ["ま", "む", V5],
  ["ら", "る", V5],
  ["せ", "する", SURU],
  ["こ", "くる", KURU],
  ["来", "来る", KURU],
];

/** What is left of て and で in ～ちゃう, and the te-form it comes from. The one that only ichidan verbs have goes last. */
const TE_BEFORE_SHIMAU: [contracted: string, te: string, typeOut: number][] = [
  ["っちゃ", "って", V5_OR_IKU],
  ["いちゃ", "いて", V5],
  ["いじゃ", "いで", V5],
  ["しちゃ", "して", V5],
  ["んじゃ", "んで", V5],
  ["ちゃ", "て", KURU_OR_V1],
];
const contractedTe = (endings: string[], spelled: (contracted: string) => string, typeIn: number) =>
  endings.flatMap((ending) =>
    TE_BEFORE_SHIMAU.map(
      ([contracted, to, typeOut]): DeinflectRule => ({
        from: spelled(contracted) + ending,
        to,
        typeIn: typeOut & V1 ? RAW : typeIn,
        typeOut,
        reason: TE_SHIMAU_REASON,
        minStem: typeOut & V1 ? 1 : undefined,
      }),
    ),
  );
const CONTRACTED_TE: DeinflectRule[] = [
  ...contractedTe(["う", "った", "って", "え", "えば", "えよ", "おう"], (te) => te, RAW),
  // The なさい rules type their output V5, which NOT_MASU_STEM refuses.
  ...contractedTe(["いなさい"], (te) => te, NOT_MASU_STEM),
  ...contractedTe(["う", "った", "って", "え", "おう"], (te) => te.replace("ゃ", "ま"), RAW),
  // 言っちゃいけない and 来ちゃだめ, and neither 光ちゃん nor the kana めっちゃ.
  ...contractedTe([""], (te) => te, RAW).map((rule) => ({
    ...rule,
    stem:
      rule.typeOut & V1
        ? /(?:[^\P{Script=Han}来][ぁ-ん]{1,2}|[来見出寝着似煮得経居]|^き)$/u
        : /\p{Script=Han}[ぁ-ん]{0,2}$/u,
  })),
];

/** What is left of て and で in ～とる, the verbs that have it, and what may stand before it. */
const TE_BEFORE_ORU: [contracted: string, te: string, typeOut: number, stem?: RegExp][] = [
  // Not そっと|ろうか, に|なっとる, が|なっとる, も|やっとる or メモ|とっとる.
  ["っと", "って", V5_OR_IKU, /^(?!(?:[そほずきじ]|[にが]な|もや|[もモ]と)$)/],
  // 書いとる and 用いとる, but not 言わ|ないと|って or いい|とって.
  ["いと", "いて", V5 | V1, ORU_STEM_BEFORE_I],
  ["いど", "いで", V5, /\p{Script=Han}$/u],
  ["しと", "して", V5 | SURU, ORU_STEM_BEFORE_SHI],
  ["んど", "んで", V5],
  // 思うとる and いうとる, which has its う in this speech.
  ["うと", "う", V5, /(?:\p{Script=Han}|^い|[はがをとにて]い)$/u],
  ["と", "て", KURU_OR_V1, ORU_STEM],
];
const CONTRACTED_TE_ORU: DeinflectRule[] = ORU_ENDINGS.flatMap((ending) =>
  TE_BEFORE_ORU.map(([contracted, to, typeOut, stem]) => ({
    from: contracted + ending,
    to,
    typeIn: RAW,
    typeOut,
    reason: TE_ORU_REASON,
    stem,
  })),
);

// ─── Deinflection rules ───
// Modeled on rikaikun/10ten-ja-reader/yomichan deinflect.dat
const RULES: DeinflectRule[] = [
  // ── Ichidan (る-verbs) ──
  { from: "て", to: "る", typeIn: V1, typeOut: V1, reason: "te-form" },
  { from: "た", to: "る", typeIn: V1, typeOut: V1, reason: "past" },
  { from: "ない", to: "る", typeIn: V1, typeOut: V1, reason: "negative" },
  { from: "なかった", to: "る", typeIn: V1, typeOut: V1, reason: "negative past" },
  { from: "なければ", to: "る", typeIn: V1, typeOut: V1, reason: "negative conditional" },
  { from: "ます", to: "る", typeIn: V1, typeOut: V1, reason: "polite" },
  { from: "ました", to: "る", typeIn: V1, typeOut: V1, reason: "past polite" },
  { from: "ません", to: "る", typeIn: V1, typeOut: V1, reason: "negative polite" },
  { from: "ませんでした", to: "る", typeIn: V1, typeOut: V1, reason: "negative past polite" },
  { from: "られる", to: "る", typeIn: V1, typeOut: V1, reason: "passive/potential" },
  { from: "させる", to: "る", typeIn: V1, typeOut: V1, reason: "causative" },
  { from: "させられる", to: "る", typeIn: V1, typeOut: V1, reason: "causative passive" },
  { from: "ろ", to: "る", typeIn: V1, typeOut: V1, reason: "imperative" },
  { from: "よう", to: "る", typeIn: V1, typeOut: V1, reason: "volitional" },
  { from: "れば", to: "る", typeIn: V1, typeOut: V1, reason: "conditional" },
  { from: "たら", to: "る", typeIn: V1, typeOut: V1, reason: "conditional" },
  { from: "たり", to: "る", typeIn: V1, typeOut: V1, reason: "tari" },
  { from: "ている", to: "る", typeIn: V1, typeOut: V1, reason: "te-iru" },
  { from: "てる", to: "る", typeIn: V1, typeOut: V1, reason: "te-iru (casual)" },

  // ── Godan (う-verbs): う-column ──
  { from: "った", to: "う", typeIn: V5, typeOut: V5, reason: "past" },
  { from: "って", to: "う", typeIn: V5, typeOut: V5, reason: "te-form" },
  { from: "わない", to: "う", typeIn: V5, typeOut: V5, reason: "negative" },
  { from: "わなかった", to: "う", typeIn: V5, typeOut: V5, reason: "negative past" },
  { from: "わなければ", to: "う", typeIn: V5, typeOut: V5, reason: "negative conditional" },
  { from: "います", to: "う", typeIn: V5, typeOut: V5, reason: "polite" },
  { from: "いました", to: "う", typeIn: V5, typeOut: V5, reason: "past polite" },
  { from: "いません", to: "う", typeIn: V5, typeOut: V5, reason: "negative polite" },
  { from: "える", to: "う", typeIn: V5_OR_V1, typeOut: V5, reason: "potential" },
  { from: "われる", to: "う", typeIn: V5_OR_V1, typeOut: V5, reason: "passive" },
  { from: "わせる", to: "う", typeIn: V5_OR_V1, typeOut: V5, reason: "causative" },
  { from: "え", to: "う", typeIn: V5, typeOut: V5, reason: "imperative" },
  { from: "おう", to: "う", typeIn: V5, typeOut: V5, reason: "volitional" },
  { from: "えば", to: "う", typeIn: V5, typeOut: V5, reason: "conditional" },
  { from: "ったら", to: "う", typeIn: V5, typeOut: V5, reason: "conditional" },
  { from: "ったり", to: "う", typeIn: V5, typeOut: V5, reason: "tari" },

  // く-column
  { from: "いた", to: "く", typeIn: V5, typeOut: V5, reason: "past" },
  { from: "いて", to: "く", typeIn: V5, typeOut: V5, reason: "te-form" },
  { from: "かない", to: "く", typeIn: V5, typeOut: V5, reason: "negative" },
  { from: "かなかった", to: "く", typeIn: V5, typeOut: V5, reason: "negative past" },
  { from: "かなければ", to: "く", typeIn: V5, typeOut: V5, reason: "negative conditional" },
  { from: "きます", to: "く", typeIn: V5, typeOut: V5, reason: "polite" },
  { from: "きました", to: "く", typeIn: V5, typeOut: V5, reason: "past polite" },
  { from: "きません", to: "く", typeIn: V5, typeOut: V5, reason: "negative polite" },
  { from: "ける", to: "く", typeIn: V5_OR_V1, typeOut: V5, reason: "potential" },
  { from: "かれる", to: "く", typeIn: V5_OR_V1, typeOut: V5, reason: "passive" },
  { from: "かせる", to: "く", typeIn: V5_OR_V1, typeOut: V5, reason: "causative" },
  { from: "け", to: "く", typeIn: V5, typeOut: V5, reason: "imperative" },
  { from: "こう", to: "く", typeIn: V5, typeOut: V5, reason: "volitional" },
  { from: "けば", to: "く", typeIn: V5, typeOut: V5, reason: "conditional" },
  { from: "いたら", to: "く", typeIn: V5, typeOut: V5, reason: "conditional" },
  { from: "いたり", to: "く", typeIn: V5, typeOut: V5, reason: "tari" },

  // ぐ-column
  { from: "いだ", to: "ぐ", typeIn: V5, typeOut: V5, reason: "past" },
  { from: "いで", to: "ぐ", typeIn: V5, typeOut: V5, reason: "te-form" },
  { from: "がない", to: "ぐ", typeIn: V5, typeOut: V5, reason: "negative" },
  { from: "がなかった", to: "ぐ", typeIn: V5, typeOut: V5, reason: "negative past" },
  { from: "がなければ", to: "ぐ", typeIn: V5, typeOut: V5, reason: "negative conditional" },
  { from: "ぎます", to: "ぐ", typeIn: V5, typeOut: V5, reason: "polite" },
  { from: "ぎました", to: "ぐ", typeIn: V5, typeOut: V5, reason: "past polite" },
  { from: "ぎません", to: "ぐ", typeIn: V5, typeOut: V5, reason: "negative polite" },
  { from: "げる", to: "ぐ", typeIn: V5_OR_V1, typeOut: V5, reason: "potential" },
  { from: "がれる", to: "ぐ", typeIn: V5_OR_V1, typeOut: V5, reason: "passive" },
  { from: "がせる", to: "ぐ", typeIn: V5_OR_V1, typeOut: V5, reason: "causative" },
  { from: "げ", to: "ぐ", typeIn: V5, typeOut: V5, reason: "imperative" },
  { from: "ごう", to: "ぐ", typeIn: V5, typeOut: V5, reason: "volitional" },
  { from: "げば", to: "ぐ", typeIn: V5, typeOut: V5, reason: "conditional" },
  { from: "いだら", to: "ぐ", typeIn: V5, typeOut: V5, reason: "conditional" },
  { from: "いだり", to: "ぐ", typeIn: V5, typeOut: V5, reason: "tari" },

  // す-column
  { from: "した", to: "す", typeIn: V5, typeOut: V5, reason: "past" },
  { from: "して", to: "す", typeIn: V5, typeOut: V5, reason: "te-form" },
  { from: "さない", to: "す", typeIn: V5, typeOut: V5, reason: "negative" },
  { from: "さなかった", to: "す", typeIn: V5, typeOut: V5, reason: "negative past" },
  { from: "さなければ", to: "す", typeIn: V5, typeOut: V5, reason: "negative conditional" },
  { from: "します", to: "す", typeIn: V5, typeOut: V5, reason: "polite" },
  { from: "しました", to: "す", typeIn: V5, typeOut: V5, reason: "past polite" },
  { from: "しません", to: "す", typeIn: V5, typeOut: V5, reason: "negative polite" },
  { from: "せる", to: "す", typeIn: V5_OR_V1, typeOut: V5, reason: "potential" },
  { from: "される", to: "す", typeIn: V5_OR_V1, typeOut: V5, reason: "passive" },
  { from: "され", to: "す", typeIn: V5_OR_V1, typeOut: V5, reason: "passive stem" },
  { from: "させる", to: "す", typeIn: V5_OR_V1, typeOut: V5, reason: "causative" },
  { from: "せ", to: "す", typeIn: V5, typeOut: V5, reason: "imperative" },
  { from: "そう", to: "す", typeIn: V5, typeOut: V5, reason: "volitional" },
  { from: "せば", to: "す", typeIn: V5, typeOut: V5, reason: "conditional" },
  { from: "したら", to: "す", typeIn: V5, typeOut: V5, reason: "conditional" },
  { from: "したり", to: "す", typeIn: V5, typeOut: V5, reason: "tari" },

  // つ-column
  { from: "った", to: "つ", typeIn: V5, typeOut: V5, reason: "past" },
  { from: "って", to: "つ", typeIn: V5, typeOut: V5, reason: "te-form" },
  { from: "たない", to: "つ", typeIn: V5, typeOut: V5, reason: "negative" },
  { from: "たなかった", to: "つ", typeIn: V5, typeOut: V5, reason: "negative past" },
  { from: "たなければ", to: "つ", typeIn: V5, typeOut: V5, reason: "negative conditional" },
  { from: "ちます", to: "つ", typeIn: V5, typeOut: V5, reason: "polite" },
  { from: "ちました", to: "つ", typeIn: V5, typeOut: V5, reason: "past polite" },
  { from: "ちません", to: "つ", typeIn: V5, typeOut: V5, reason: "negative polite" },
  { from: "てる", to: "つ", typeIn: V5_OR_V1, typeOut: V5, reason: "potential" },
  { from: "たれる", to: "つ", typeIn: V5_OR_V1, typeOut: V5, reason: "passive" },
  { from: "たせる", to: "つ", typeIn: V5_OR_V1, typeOut: V5, reason: "causative" },
  { from: "て", to: "つ", typeIn: V5, typeOut: V5, reason: "imperative" },
  { from: "とう", to: "つ", typeIn: V5, typeOut: V5, reason: "volitional" },
  { from: "てば", to: "つ", typeIn: V5, typeOut: V5, reason: "conditional" },
  { from: "ったら", to: "つ", typeIn: V5, typeOut: V5, reason: "conditional" },
  { from: "ったり", to: "つ", typeIn: V5, typeOut: V5, reason: "tari" },

  // ぬ-column
  { from: "んだ", to: "ぬ", typeIn: V5, typeOut: V5, reason: "past" },
  { from: "んで", to: "ぬ", typeIn: V5, typeOut: V5, reason: "te-form" },
  { from: "なない", to: "ぬ", typeIn: V5, typeOut: V5, reason: "negative" },
  { from: "ななかった", to: "ぬ", typeIn: V5, typeOut: V5, reason: "negative past" },
  { from: "ななければ", to: "ぬ", typeIn: V5, typeOut: V5, reason: "negative conditional" },
  { from: "にます", to: "ぬ", typeIn: V5, typeOut: V5, reason: "polite" },
  { from: "にました", to: "ぬ", typeIn: V5, typeOut: V5, reason: "past polite" },
  { from: "にません", to: "ぬ", typeIn: V5, typeOut: V5, reason: "negative polite" },
  { from: "ねる", to: "ぬ", typeIn: V5_OR_V1, typeOut: V5, reason: "potential" },
  { from: "なれる", to: "ぬ", typeIn: V5_OR_V1, typeOut: V5, reason: "passive" },
  { from: "なせる", to: "ぬ", typeIn: V5_OR_V1, typeOut: V5, reason: "causative" },
  { from: "ね", to: "ぬ", typeIn: V5, typeOut: V5, reason: "imperative" },
  { from: "のう", to: "ぬ", typeIn: V5, typeOut: V5, reason: "volitional" },
  { from: "ねば", to: "ぬ", typeIn: V5, typeOut: V5, reason: "conditional" },
  { from: "んだら", to: "ぬ", typeIn: V5, typeOut: V5, reason: "conditional" },
  { from: "んだり", to: "ぬ", typeIn: V5, typeOut: V5, reason: "tari" },

  // ぶ-column
  { from: "んだ", to: "ぶ", typeIn: V5, typeOut: V5, reason: "past" },
  { from: "んで", to: "ぶ", typeIn: V5, typeOut: V5, reason: "te-form" },
  { from: "ばない", to: "ぶ", typeIn: V5, typeOut: V5, reason: "negative" },
  { from: "ばなかった", to: "ぶ", typeIn: V5, typeOut: V5, reason: "negative past" },
  { from: "ばなければ", to: "ぶ", typeIn: V5, typeOut: V5, reason: "negative conditional" },
  { from: "びます", to: "ぶ", typeIn: V5, typeOut: V5, reason: "polite" },
  { from: "びました", to: "ぶ", typeIn: V5, typeOut: V5, reason: "past polite" },
  { from: "びません", to: "ぶ", typeIn: V5, typeOut: V5, reason: "negative polite" },
  { from: "べる", to: "ぶ", typeIn: V5_OR_V1, typeOut: V5, reason: "potential" },
  { from: "ばれる", to: "ぶ", typeIn: V5_OR_V1, typeOut: V5, reason: "passive" },
  { from: "ばせる", to: "ぶ", typeIn: V5_OR_V1, typeOut: V5, reason: "causative" },
  { from: "べ", to: "ぶ", typeIn: V5, typeOut: V5, reason: "imperative" },
  { from: "ぼう", to: "ぶ", typeIn: V5, typeOut: V5, reason: "volitional" },
  { from: "べば", to: "ぶ", typeIn: V5, typeOut: V5, reason: "conditional" },
  { from: "んだら", to: "ぶ", typeIn: V5, typeOut: V5, reason: "conditional" },
  { from: "んだり", to: "ぶ", typeIn: V5, typeOut: V5, reason: "tari" },

  // む-column
  { from: "んだ", to: "む", typeIn: V5, typeOut: V5, reason: "past" },
  { from: "んで", to: "む", typeIn: V5, typeOut: V5, reason: "te-form" },
  { from: "まない", to: "む", typeIn: V5, typeOut: V5, reason: "negative" },
  { from: "まなかった", to: "む", typeIn: V5, typeOut: V5, reason: "negative past" },
  { from: "まなければ", to: "む", typeIn: V5, typeOut: V5, reason: "negative conditional" },
  { from: "みます", to: "む", typeIn: V5, typeOut: V5, reason: "polite" },
  { from: "みました", to: "む", typeIn: V5, typeOut: V5, reason: "past polite" },
  { from: "みません", to: "む", typeIn: V5, typeOut: V5, reason: "negative polite" },
  { from: "める", to: "む", typeIn: V5_OR_V1, typeOut: V5, reason: "potential" },
  { from: "まれる", to: "む", typeIn: V5_OR_V1, typeOut: V5, reason: "passive" },
  { from: "ませる", to: "む", typeIn: V5_OR_V1, typeOut: V5, reason: "causative" },
  { from: "め", to: "む", typeIn: V5, typeOut: V5, reason: "imperative" },
  { from: "もう", to: "む", typeIn: V5, typeOut: V5, reason: "volitional" },
  { from: "めば", to: "む", typeIn: V5, typeOut: V5, reason: "conditional" },
  { from: "んだら", to: "む", typeIn: V5, typeOut: V5, reason: "conditional" },
  { from: "んだり", to: "む", typeIn: V5, typeOut: V5, reason: "tari" },

  // る-column (godan る-verbs, not ichidan)
  { from: "った", to: "る", typeIn: V5, typeOut: V5, reason: "past" },
  { from: "って", to: "る", typeIn: V5, typeOut: V5, reason: "te-form" },
  { from: "らない", to: "る", typeIn: V5, typeOut: V5, reason: "negative" },
  { from: "らなかった", to: "る", typeIn: V5, typeOut: V5, reason: "negative past" },
  { from: "らなければ", to: "る", typeIn: V5, typeOut: V5, reason: "negative conditional" },
  { from: "ります", to: "る", typeIn: V5, typeOut: V5, reason: "polite" },
  { from: "りました", to: "る", typeIn: V5, typeOut: V5, reason: "past polite" },
  { from: "りません", to: "る", typeIn: V5, typeOut: V5, reason: "negative polite" },
  { from: "れる", to: "る", typeIn: V5_OR_V1, typeOut: V5, reason: "potential" },
  // 食べれる without the ら. A guess, as 呆れる, 寝れる and 引き入れる are words of their own.
  {
    from: "れる",
    to: "る",
    typeIn: V1,
    typeOut: V1,
    reason: "potential",
    stem: RA_LESS_STEM,
    guess: true,
  },
  { from: "られる", to: "る", typeIn: V5_OR_V1, typeOut: V5, reason: "passive" },
  { from: "らせる", to: "る", typeIn: V5_OR_V1, typeOut: V5, reason: "causative" },
  { from: "れ", to: "る", typeIn: V5, typeOut: V5, reason: "imperative" },
  { from: "ろう", to: "る", typeIn: V5, typeOut: V5, reason: "volitional" },
  { from: "れば", to: "る", typeIn: V5, typeOut: V5, reason: "conditional" },
  { from: "ったら", to: "る", typeIn: V5, typeOut: V5, reason: "conditional" },
  { from: "ったり", to: "る", typeIn: V5, typeOut: V5, reason: "tari" },

  // ── 行く special (いった/いって instead of いいた/いいて) ──
  { from: "った", to: "く", typeIn: IKU, typeOut: IKU, reason: "past" },
  { from: "って", to: "く", typeIn: IKU, typeOut: IKU, reason: "te-form" },
  { from: "ったら", to: "く", typeIn: IKU, typeOut: IKU, reason: "conditional" },
  { from: "ったり", to: "く", typeIn: IKU, typeOut: IKU, reason: "tari" },

  // ── する (suru) irregular ──
  { from: "した", to: "する", typeIn: SURU, typeOut: SURU, reason: "past" },
  { from: "して", to: "する", typeIn: SURU, typeOut: SURU, reason: "te-form" },
  { from: "しない", to: "する", typeIn: SURU, typeOut: SURU, reason: "negative" },
  { from: "しなかった", to: "する", typeIn: SURU, typeOut: SURU, reason: "negative past" },
  { from: "しなければ", to: "する", typeIn: SURU, typeOut: SURU, reason: "negative conditional" },
  { from: "します", to: "する", typeIn: SURU, typeOut: SURU, reason: "polite" },
  { from: "しました", to: "する", typeIn: SURU, typeOut: SURU, reason: "past polite" },
  { from: "しません", to: "する", typeIn: SURU, typeOut: SURU, reason: "negative polite" },
  { from: "できる", to: "する", typeIn: SURU_OR_V1, typeOut: SURU, reason: "potential" },
  { from: "せられる", to: "する", typeIn: SURU_OR_V1, typeOut: SURU, reason: "passive" },
  { from: "される", to: "する", typeIn: SURU_OR_V1, typeOut: SURU, reason: "passive" },
  { from: "され", to: "する", typeIn: SURU_OR_V1, typeOut: SURU, reason: "passive stem" },
  { from: "させる", to: "する", typeIn: SURU_OR_V1, typeOut: SURU, reason: "causative" },
  { from: "しろ", to: "する", typeIn: SURU, typeOut: SURU, reason: "imperative" },
  { from: "せよ", to: "する", typeIn: SURU, typeOut: SURU, reason: "imperative" },
  { from: "しよう", to: "する", typeIn: SURU, typeOut: SURU, reason: "volitional" },
  { from: "すれば", to: "する", typeIn: SURU, typeOut: SURU, reason: "conditional" },
  { from: "したら", to: "する", typeIn: SURU, typeOut: SURU, reason: "conditional" },
  { from: "したり", to: "する", typeIn: SURU, typeOut: SURU, reason: "tari" },
  { from: "している", to: "する", typeIn: SURU, typeOut: SURU, reason: "te-iru" },
  { from: "してる", to: "する", typeIn: SURU, typeOut: SURU, reason: "te-iru (casual)" },
  { from: "する", to: "", typeIn: SURU, typeOut: ANY_OUTPUT, reason: SURU_NOUN_REASON },

  // ── 来る (kuru) irregular ──
  { from: "きた", to: "くる", typeIn: KURU, typeOut: KURU, reason: "past" },
  { from: "きて", to: "くる", typeIn: KURU, typeOut: KURU, reason: "te-form" },
  { from: "こない", to: "くる", typeIn: KURU, typeOut: KURU, reason: "negative" },
  { from: "こなかった", to: "くる", typeIn: KURU, typeOut: KURU, reason: "negative past" },
  { from: "こなければ", to: "くる", typeIn: KURU, typeOut: KURU, reason: "negative conditional" },
  { from: "きます", to: "くる", typeIn: KURU, typeOut: KURU, reason: "polite" },
  { from: "きました", to: "くる", typeIn: KURU, typeOut: KURU, reason: "past polite" },
  { from: "きません", to: "くる", typeIn: KURU, typeOut: KURU, reason: "negative polite" },
  { from: "こられる", to: "くる", typeIn: KURU_OR_V1, typeOut: KURU, reason: "potential" },
  { from: "こられる", to: "くる", typeIn: KURU_OR_V1, typeOut: KURU, reason: "passive" },
  { from: "こさせる", to: "くる", typeIn: KURU_OR_V1, typeOut: KURU, reason: "causative" },
  { from: "こい", to: "くる", typeIn: KURU, typeOut: KURU, reason: "imperative" },
  { from: "こよう", to: "くる", typeIn: KURU, typeOut: KURU, reason: "volitional" },
  { from: "くれば", to: "くる", typeIn: KURU, typeOut: KURU, reason: "conditional" },
  { from: "きたら", to: "くる", typeIn: KURU, typeOut: KURU, reason: "conditional" },
  { from: "きたり", to: "くる", typeIn: KURU, typeOut: KURU, reason: "tari" },
  { from: "きている", to: "くる", typeIn: KURU, typeOut: KURU, reason: "te-iru" },
  { from: "きてる", to: "くる", typeIn: KURU, typeOut: KURU, reason: "te-iru (casual)" },

  // ── 来る kanji forms ──
  { from: "来た", to: "来る", typeIn: KURU, typeOut: KURU, reason: "past" },
  { from: "来て", to: "来る", typeIn: KURU, typeOut: KURU, reason: "te-form" },
  { from: "来ない", to: "来る", typeIn: KURU, typeOut: KURU, reason: "negative" },
  { from: "来なければ", to: "来る", typeIn: KURU, typeOut: KURU, reason: "negative conditional" },
  { from: "来ます", to: "来る", typeIn: KURU, typeOut: KURU, reason: "polite" },
  { from: "来ました", to: "来る", typeIn: KURU, typeOut: KURU, reason: "past polite" },
  { from: "来ません", to: "来る", typeIn: KURU, typeOut: KURU, reason: "negative polite" },
  // The kanji block mirrors the kana one above. These were missing, and an
  // ichidan or godan rule reached 来る from them instead — harmless while
  // nothing compared the rule's class against the entry's, and a lost
  // highlight the moment something did, because 来る is vk. Each one only
  // adds its class to a candidate the other rules already produced, so taps
  // are unchanged.
  //
  // 来い is deliberately absent. It is its own entry (2742070, "come!"), and
  // a rule for it does not add a reading — it replaces the exact one. With
  // the rule, tapping 来い answered 来る and dropped 来い entirely.
  { from: "来なかった", to: "来る", typeIn: KURU, typeOut: KURU, reason: "negative past" },
  { from: "来られる", to: "来る", typeIn: KURU_OR_V1, typeOut: KURU, reason: "potential" },
  { from: "来られる", to: "来る", typeIn: KURU_OR_V1, typeOut: KURU, reason: "passive" },
  { from: "来させる", to: "来る", typeIn: KURU_OR_V1, typeOut: KURU, reason: "causative" },
  { from: "来よう", to: "来る", typeIn: KURU, typeOut: KURU, reason: "volitional" },
  { from: "来れば", to: "来る", typeIn: KURU, typeOut: KURU, reason: "conditional" },
  { from: "来たら", to: "来る", typeIn: KURU, typeOut: KURU, reason: "conditional" },
  { from: "来たり", to: "来る", typeIn: KURU, typeOut: KURU, reason: "tari" },
  { from: "来ている", to: "来る", typeIn: KURU, typeOut: KURU, reason: "te-iru" },
  { from: "来てる", to: "来る", typeIn: KURU, typeOut: KURU, reason: "te-iru (casual)" },
  // Forms that only these verbs have here. 来そう was the volitional of 来す, きたそう, and 来ん
  // the lone kanji らい, where 行くまい at least begins with 行く. 出来そう is 出来る, an ichidan
  // verb that ends in 来る as well.
  { from: "きそう", to: "くる", typeIn: KURU, typeOut: KURU, reason: "appearance" },
  { from: "来そう", to: "来る", typeIn: KURU, typeOut: KURU_OR_V1, reason: "appearance" },
  { from: "きまして", to: "くる", typeIn: RAW, typeOut: KURU, reason: "polite", guess: true },
  { from: "来まして", to: "来る", typeIn: RAW, typeOut: KURU_OR_V1, reason: "polite", guess: true },
  { from: "こまい", to: "くる", typeIn: RAW, typeOut: KURU, reason: "negative", guess: true },
  { from: "来まい", to: "来る", typeIn: RAW, typeOut: KURU_OR_V1, reason: "negative", guess: true },
  {
    from: "こねば",
    to: "くる",
    typeIn: RAW,
    typeOut: KURU,
    reason: "negative conditional",
    guess: true,
  },
  {
    from: "来ねば",
    to: "来る",
    typeIn: RAW,
    typeOut: KURU_OR_V1,
    reason: "negative conditional",
    guess: true,
  },
  // Not こん for くる: it is 今, and the front of こんな in 前もってこんな.
  { from: "来ん", to: "来る", typeIn: RAW, typeOut: KURU_OR_V1, reason: "negative", guess: true },
  {
    from: "来んかった",
    to: "来る",
    typeIn: RAW,
    typeOut: KURU_OR_V1,
    reason: "negative past",
    guess: true,
  },

  // ── ～たい conjugated ──
  // Above the adjective rules, which reach the same ～たい: the first rule to
  // reach a word owns its type, and only these mark it TAI.
  { from: "たくない", to: "たい", typeIn: ADJ, typeOut: ADJ | TAI, reason: "negative" },
  { from: "たくなかった", to: "たい", typeIn: ADJ, typeOut: ADJ | TAI, reason: "negative past" },
  { from: "たくもない", to: "たい", typeIn: ADJ, typeOut: ADJ | TAI, reason: "negative" },
  { from: "たかった", to: "たい", typeIn: ADJ, typeOut: ADJ | TAI, reason: "past" },
  { from: "たくて", to: "たい", typeIn: ADJ, typeOut: ADJ | TAI, reason: "te-form" },
  { from: "たければ", to: "たい", typeIn: ADJ, typeOut: ADJ | TAI, reason: "conditional" },

  // ── i-adjective ──
  { from: "くない", to: "い", typeIn: ADJ, typeOut: ADJ, reason: "negative" },
  { from: "くもない", to: "い", typeIn: ADJ, typeOut: ADJ, reason: "negative" },
  { from: "くなかった", to: "い", typeIn: ADJ, typeOut: ADJ, reason: "negative past" },
  { from: "くもなかった", to: "い", typeIn: ADJ, typeOut: ADJ, reason: "negative past" },
  { from: "かった", to: "い", typeIn: ADJ, typeOut: ADJ, reason: "past" },
  { from: "くて", to: "い", typeIn: ADJ, typeOut: ADJ, reason: "te-form" },
  { from: "く", to: "い", typeIn: ADJ, typeOut: ADJ, reason: "adverbial" },
  { from: "ければ", to: "い", typeIn: ADJ, typeOut: ADJ, reason: "conditional" },
  // 難しけりゃ, and not 行けりゃ and 怠けりゃ, which are verbs.
  { from: "しけりゃ", to: "しい", typeIn: RAW, typeOut: ADJ, reason: "conditional" },
  // 難しめ, "on the difficult side". 高め and 長め are listed, and 卑しめ and 辱しめ are verbs.
  {
    from: "しめ",
    to: "しい",
    typeIn: RAW,
    typeOut: ADJ,
    reason: "tendency",
    stem: /[難厳新優激易]$/,
  },
  { from: "かろう", to: "い", typeIn: ADJ, typeOut: ADJ, reason: "volitional" },
  { from: "さ", to: "い", typeIn: ADJ, typeOut: ADJ, reason: "nominalization" },
  // 恥ずかしそう "looks embarrassed". Shares its ending with the godan
  // volitional 話そう below; both rules are tried and the dictionary decides.
  { from: "そう", to: "い", typeIn: ADJ, typeOut: ADJ, reason: "appearance" },
  // 狭すぎる as 高すぎる, which is an entry. 難し in 難しすぎる is found by itself.
  {
    from: "すぎる",
    to: "い",
    typeIn: V1,
    typeOut: ADJ,
    reason: "excess",
    stem: TOO_STEM,
    guess: true,
  },
  {
    from: "過ぎる",
    to: "い",
    typeIn: V1,
    typeOut: ADJ,
    reason: "excess",
    stem: TOO_STEM,
    guess: true,
  },
  {
    from: "すぎ",
    to: "い",
    typeIn: RAW,
    typeOut: ADJ,
    reason: "excess",
    stem: TOO_STEM,
    guess: true,
  },
  {
    from: "過ぎ",
    to: "い",
    typeIn: RAW,
    typeOut: ADJ,
    reason: "excess",
    stem: TOO_STEM,
    guess: true,
  },
  // 見すぎた was 見す めす and ぎた, and 来すぎた 来す きたす.
  ...["すぎる", "過ぎる", "すぎ", "過ぎ"].map(
    (too): DeinflectRule => ({
      from: too,
      to: "る",
      typeIn: too.endsWith("る") ? V1 : RAW,
      typeOut: KURU_OR_V1,
      reason: "excess",
      stem: VERB_OF_ONE_KANJI,
      guess: true,
    }),
  ),
  // ── Literary endings: 近き星, 望み高し, 美し過ぎる, 燃ゆる, 与うる, 流るる ──
  {
    from: "き",
    to: "い",
    typeIn: RAW,
    typeOut: ADJ,
    reason: LITERARY_REASON,
    stem: LITERARY_KI_STEM,
  },
  {
    from: "し",
    to: "い",
    typeIn: RAW,
    typeOut: ADJ,
    reason: LITERARY_REASON,
    stem: LITERARY_SHI_STEM,
  },
  {
    from: "し",
    to: "しい",
    typeIn: RAW,
    typeOut: ADJ,
    reason: LITERARY_REASON,
    stem: LITERARY_SHII_STEM,
  },
  {
    from: "ゆる",
    to: "える",
    typeIn: RAW,
    typeOut: V1,
    reason: LITERARY_REASON,
    stem: YURU_OF_ERU_STEM,
  },
  {
    from: "ゆる",
    to: "いる",
    typeIn: RAW,
    typeOut: V1,
    reason: LITERARY_REASON,
    stem: YURU_OF_IRU_STEM,
  },
  { from: "うる", to: "える", typeIn: RAW, typeOut: V1, reason: LITERARY_REASON, stem: KANJI_STEM },
  { from: "るる", to: "れる", typeIn: RAW, typeOut: V1, reason: LITERARY_REASON, stem: KANJI_STEM },
  // ── Negative ～ず / ～ずに (written negative, the ～ない of literary prose) ──
  { from: "ずに", to: "ず", typeIn: ANY, typeOut: ANY_OUTPUT, reason: "without doing" },
  ...NEGATIVES.map(
    ([stem, to, verb]): DeinflectRule => ({
      from: `${stem}ず`,
      to,
      typeIn: verb,
      typeOut: verb,
      reason: "negative",
      minStem: stem ? undefined : 1,
    }),
  ),
  // The same before a noun and を得ない: 言わざる. As written only, 混ざる and いざる are verbs.
  ...NEGATIVES.map(
    ([stem, to, verb]): DeinflectRule => ({
      from: `${stem}ざる`,
      to,
      typeIn: RAW,
      typeOut: verb,
      reason: "negative",
      minStem: stem ? undefined : 1,
      // 少なからざる and べからざる are of no か.
      stem: stem === "ら" ? /(?<!^か|[なしべ]か)$/ : stem ? undefined : V1_STEM,
      guess: true,
    }),
  ),

  // ── Negative ～ぬ: the ～ない of literary prose, and ～なく / ～なくて ──
  // Every rule here fires on the surface as written. ～ぬ is also a verb ending
  // — the te-form rule んで→ぬ makes たくさんで a ぬ-verb — so without RAW a
  // second pass strips the ending it just produced and 託す answers たくさんで.
  { from: "わぬ", to: "う", typeIn: RAW, typeOut: V5, reason: "negative", minStem: 1, guess: true },
  { from: "かぬ", to: "く", typeIn: RAW, typeOut: V5, reason: "negative", minStem: 1, guess: true },
  { from: "がぬ", to: "ぐ", typeIn: RAW, typeOut: V5, reason: "negative", minStem: 1, guess: true },
  { from: "さぬ", to: "す", typeIn: RAW, typeOut: V5, reason: "negative", minStem: 1, guess: true },
  { from: "たぬ", to: "つ", typeIn: RAW, typeOut: V5, reason: "negative", minStem: 1, guess: true },
  { from: "なぬ", to: "ぬ", typeIn: RAW, typeOut: V5, reason: "negative", minStem: 1, guess: true },
  { from: "ばぬ", to: "ぶ", typeIn: RAW, typeOut: V5, reason: "negative", minStem: 1, guess: true },
  { from: "まぬ", to: "む", typeIn: RAW, typeOut: V5, reason: "negative", minStem: 1, guess: true },
  { from: "らぬ", to: "る", typeIn: RAW, typeOut: V5, reason: "negative", minStem: 1, guess: true },
  {
    from: "ぬ",
    to: "る",
    typeIn: RAW,
    typeOut: V1,
    reason: "negative",
    minStem: 1,
    stem: V1_STEM,
    guess: true,
  },
  { from: "せぬ", to: "する", typeIn: RAW, typeOut: SURU, reason: "negative", guess: true },
  { from: "こぬ", to: "くる", typeIn: RAW, typeOut: KURU, reason: "negative", guess: true },
  { from: "来ぬ", to: "来る", typeIn: RAW, typeOut: KURU, reason: "negative", guess: true },

  // ── ～ん, the ～ない of speech: 知らん, 見えん, 行かんかった ──
  ...["ん", "んかった"].flatMap((ending) => [
    ...["わう", "かく", "がぐ", "さす", "たつ", "なぬ", "ばぶ", "まむ", "らる"].map(
      ([from, to]) => ({
        from: from + ending,
        to,
        typeIn: RAW,
        typeOut: V5,
        reason: NEGATIVE_N_REASON,
        stem: from === "さ" ? N_STEM_BEFORE_SA : N_STEM,
        guess: true,
      }),
    ),
    {
      from: ending,
      to: "る",
      typeIn: RAW,
      typeOut: V1,
      reason: NEGATIVE_N_REASON,
      stem: N_STEM_OF_ICHIDAN,
      guess: true,
    },
    // In kana only these, and not everywhere, see `isNoNegativeInN`.
    ...VERBS_WITH_N_IN_KANA.map(([stem, to, typeOut]) => ({
      from: stem + ending,
      to,
      typeIn: RAW,
      typeOut,
      reason: NEGATIVE_N_REASON,
      stem: /^$/,
    })),
  ]),

  // ── ～ねば, the ～なければ of the same prose: 行かねばならない ──
  {
    from: "わねば",
    to: "う",
    typeIn: RAW,
    typeOut: V5,
    reason: "negative conditional",
    minStem: 1,
    guess: true,
  },
  {
    from: "かねば",
    to: "く",
    typeIn: RAW,
    typeOut: V5,
    reason: "negative conditional",
    minStem: 1,
    guess: true,
  },
  {
    from: "がねば",
    to: "ぐ",
    typeIn: RAW,
    typeOut: V5,
    reason: "negative conditional",
    minStem: 1,
    guess: true,
  },
  {
    from: "さねば",
    to: "す",
    typeIn: RAW,
    typeOut: V5,
    reason: "negative conditional",
    minStem: 1,
    guess: true,
  },
  {
    from: "たねば",
    to: "つ",
    typeIn: RAW,
    typeOut: V5,
    reason: "negative conditional",
    minStem: 1,
    guess: true,
  },
  {
    from: "なねば",
    to: "ぬ",
    typeIn: RAW,
    typeOut: V5,
    reason: "negative conditional",
    minStem: 1,
    guess: true,
  },
  {
    from: "ばねば",
    to: "ぶ",
    typeIn: RAW,
    typeOut: V5,
    reason: "negative conditional",
    minStem: 1,
    guess: true,
  },
  {
    from: "まねば",
    to: "む",
    typeIn: RAW,
    typeOut: V5,
    reason: "negative conditional",
    minStem: 1,
    guess: true,
  },
  {
    from: "らねば",
    to: "る",
    typeIn: RAW,
    typeOut: V5,
    reason: "negative conditional",
    minStem: 1,
    guess: true,
  },
  {
    from: "ねば",
    to: "る",
    typeIn: RAW,
    typeOut: V1,
    reason: "negative conditional",
    minStem: 1,
    stem: NEBA_STEM,
    guess: true,
  },
  {
    from: "せねば",
    to: "する",
    typeIn: RAW,
    typeOut: SURU,
    reason: "negative conditional",
    stem: /^(?!.*(?:[そこど]う|も|いに|さきに)$)/,
    guess: true,
  },

  // ～なく is the negative's adverbial, the half of 誘わなくなった that is the
  // verb. The ADJ rule く→い already reaches 誘わない and stops: nothing is
  // spelled that way, and its output is typed ADJ so no verb rule follows it.
  {
    from: "わなく",
    to: "う",
    typeIn: RAW,
    typeOut: V5,
    reason: "negative",
    minStem: 1,
    guess: true,
  },
  {
    from: "かなく",
    to: "く",
    typeIn: RAW,
    typeOut: V5,
    reason: "negative",
    minStem: 1,
    guess: true,
  },
  {
    from: "がなく",
    to: "ぐ",
    typeIn: RAW,
    typeOut: V5,
    reason: "negative",
    minStem: 1,
    guess: true,
  },
  {
    from: "さなく",
    to: "す",
    typeIn: RAW,
    typeOut: V5,
    reason: "negative",
    minStem: 1,
    guess: true,
  },
  {
    from: "たなく",
    to: "つ",
    typeIn: RAW,
    typeOut: V5,
    reason: "negative",
    minStem: 1,
    guess: true,
  },
  {
    from: "ななく",
    to: "ぬ",
    typeIn: RAW,
    typeOut: V5,
    reason: "negative",
    minStem: 1,
    guess: true,
  },
  {
    from: "ばなく",
    to: "ぶ",
    typeIn: RAW,
    typeOut: V5,
    reason: "negative",
    minStem: 1,
    guess: true,
  },
  {
    from: "まなく",
    to: "む",
    typeIn: RAW,
    typeOut: V5,
    reason: "negative",
    minStem: 1,
    guess: true,
  },
  {
    from: "らなく",
    to: "る",
    typeIn: RAW,
    typeOut: V5,
    reason: "negative",
    minStem: 1,
    guess: true,
  },
  {
    from: "なく",
    to: "る",
    typeIn: RAW,
    typeOut: V1,
    reason: "negative",
    minStem: 1,
    stem: V1_STEM,
    guess: true,
  },
  { from: "しなく", to: "する", typeIn: RAW, typeOut: SURU, reason: "negative", guess: true },
  { from: "こなく", to: "くる", typeIn: RAW, typeOut: KURU, reason: "negative", guess: true },
  { from: "来なく", to: "来る", typeIn: RAW, typeOut: KURU, reason: "negative", guess: true },

  {
    from: "わなくて",
    to: "う",
    typeIn: RAW,
    typeOut: V5,
    reason: "negative te-form",
    minStem: 1,
    guess: true,
  },
  {
    from: "かなくて",
    to: "く",
    typeIn: RAW,
    typeOut: V5,
    reason: "negative te-form",
    minStem: 1,
    guess: true,
  },
  {
    from: "がなくて",
    to: "ぐ",
    typeIn: RAW,
    typeOut: V5,
    reason: "negative te-form",
    minStem: 1,
    guess: true,
  },
  {
    from: "さなくて",
    to: "す",
    typeIn: RAW,
    typeOut: V5,
    reason: "negative te-form",
    minStem: 1,
    guess: true,
  },
  {
    from: "たなくて",
    to: "つ",
    typeIn: RAW,
    typeOut: V5,
    reason: "negative te-form",
    minStem: 1,
    guess: true,
  },
  {
    from: "ななくて",
    to: "ぬ",
    typeIn: RAW,
    typeOut: V5,
    reason: "negative te-form",
    minStem: 1,
    guess: true,
  },
  {
    from: "ばなくて",
    to: "ぶ",
    typeIn: RAW,
    typeOut: V5,
    reason: "negative te-form",
    minStem: 1,
    guess: true,
  },
  {
    from: "まなくて",
    to: "む",
    typeIn: RAW,
    typeOut: V5,
    reason: "negative te-form",
    minStem: 1,
    guess: true,
  },
  {
    from: "らなくて",
    to: "る",
    typeIn: RAW,
    typeOut: V5,
    reason: "negative te-form",
    minStem: 1,
    guess: true,
  },
  {
    from: "なくて",
    to: "る",
    typeIn: RAW,
    typeOut: V1,
    reason: "negative te-form",
    minStem: 1,
    stem: V1_STEM,
    guess: true,
  },
  {
    from: "しなくて",
    to: "する",
    typeIn: RAW,
    typeOut: SURU,
    reason: "negative te-form",
    guess: true,
  },
  {
    from: "こなくて",
    to: "くる",
    typeIn: RAW,
    typeOut: KURU,
    reason: "negative te-form",
    guess: true,
  },
  {
    from: "来なくて",
    to: "来る",
    typeIn: RAW,
    typeOut: KURU,
    reason: "negative te-form",
    guess: true,
  },

  // ── Generic te-iru forms (works across verb types after te-form resolution) ──
  { from: "ている", to: "て", typeIn: ANY, typeOut: ANY_OUTPUT, reason: "te-iru" },
  { from: "てる", to: "て", typeIn: ANY, typeOut: ANY_OUTPUT, reason: "te-iru (casual)" },
  { from: "でいる", to: "で", typeIn: ANY, typeOut: ANY_OUTPUT, reason: "te-iru" },
  { from: "でる", to: "で", typeIn: ANY, typeOut: ANY_OUTPUT, reason: "te-iru (casual)" },

  // ── Endings that sit on an already inflected form, whatever the verb class ──
  // ～ませんでした may land on an expression, 済みません, so it alone emits ANY; no
  // RAW rule ends in ん. する is a guess so をしませんでした stops short of を.
  {
    from: "しませんでした",
    to: "する",
    typeIn: RAW,
    typeOut: SURU,
    reason: "negative past polite",
    guess: true,
    stem: SURU_STEM,
  },
  {
    from: "ませんでした",
    to: "ません",
    typeIn: RAW,
    typeOut: ANY,
    reason: "past",
    stem: POLITE_STEM,
  },
  // Ahead of ～ます, whose ichidan rule would read kana いきましょう as 生きる.
  {
    from: "きましょう",
    to: "く",
    typeIn: RAW,
    typeOut: V5,
    reason: "polite volitional",
    minStem: 1,
    guess: true,
  },
  {
    from: "ましょう",
    to: "ます",
    typeIn: RAW,
    typeOut: ANY_OUTPUT,
    reason: "volitional",
    guess: true,
    stem: POLITE_STEM,
  },
  {
    from: "かったら",
    to: "かった",
    typeIn: RAW,
    typeOut: ANY_OUTPUT,
    reason: "conditional",
    guess: true,
  },
  { from: "かったり", to: "かった", typeIn: RAW, typeOut: ANY_OUTPUT, reason: "tari", guess: true },
  {
    from: "なきゃ",
    to: "なければ",
    typeIn: RAW,
    typeOut: ANY_OUTPUT,
    reason: "contraction",
    guess: true,
    stem: NAKYA_STEM,
  },

  // ── くださる, なさる, いらっしゃる, おっしゃる, ござる: い before ～ます, not り ──
  { from: "います", to: "る", typeIn: V5, typeOut: V5, reason: "polite", stem: V5ARU_STEM },
  {
    from: "いました",
    to: "る",
    typeIn: V5,
    typeOut: V5,
    reason: "past polite",
    stem: V5ARU_STEM,
  },
  {
    from: "いません",
    to: "る",
    typeIn: V5,
    typeOut: V5,
    reason: "negative polite",
    stem: V5ARU_STEM,
  },

  // ── ～なさい: the polite imperative, built on the masu-stem ──
  // Spelled out per row rather than stripping なさい and leaving the stem to the
  // masu-stem rules, so it cannot fire on a bare なさい or on a な that is the
  // negative imperative.
  { from: "いなさい", to: "う", typeIn: ANY, typeOut: V5, reason: "polite imperative" },
  { from: "きなさい", to: "く", typeIn: ANY, typeOut: V5, reason: "polite imperative" },
  { from: "ぎなさい", to: "ぐ", typeIn: ANY, typeOut: V5, reason: "polite imperative" },
  { from: "しなさい", to: "す", typeIn: ANY, typeOut: V5, reason: "polite imperative" },
  { from: "ちなさい", to: "つ", typeIn: ANY, typeOut: V5, reason: "polite imperative" },
  { from: "になさい", to: "ぬ", typeIn: ANY, typeOut: V5, reason: "polite imperative" },
  { from: "びなさい", to: "ぶ", typeIn: ANY, typeOut: V5, reason: "polite imperative" },
  { from: "みなさい", to: "む", typeIn: ANY, typeOut: V5, reason: "polite imperative" },
  { from: "りなさい", to: "る", typeIn: ANY, typeOut: V5, reason: "polite imperative" },
  { from: "なさい", to: "る", typeIn: V1, typeOut: V1, reason: "polite imperative", minStem: 1 },
  { from: "しなさい", to: "する", typeIn: SURU, typeOut: SURU, reason: "polite imperative" },
  { from: "きなさい", to: "くる", typeIn: KURU, typeOut: KURU, reason: "polite imperative" },
  { from: "来なさい", to: "来る", typeIn: KURU, typeOut: KURU, reason: "polite imperative" },

  // ── ～とく / ～どく: the spoken contraction of ～ておく ──
  // Rewritten to the te-form so the rules above finish the job: 置いとく → 置いて
  // → 置く. The te-stem kana is part of the pattern rather than left to minStem,
  // because a bare ～とく also matches the output of the masu-stem rules and turns
  // のとき into 乗る and 行くとき into 行い.
  { from: "いとく", to: "いて", typeIn: RAW, typeOut: V5, reason: TE_OKU_REASON },
  { from: "っとく", to: "って", typeIn: RAW, typeOut: V5_OR_IKU, reason: TE_OKU_REASON },
  { from: "んどく", to: "んで", typeIn: RAW, typeOut: V5, reason: TE_OKU_REASON },
  // An ichidan te-form is just the stem plus て, so ～とく sits straight on the
  // stem: 見とく, 食べとく. `typeIn: RAW` keeps it off the masu-stem rules'
  // output — that path is how のとき reached 乗る — `typeOut: V1` types what it
  // produces so only the ichidan chain continues from it, and `minStem` stops
  // it stripping ～とく off nothing.
  { from: "とく", to: "て", typeIn: RAW, typeOut: V1, reason: TE_OKU_REASON, minStem: 1 },

  // ～とく's own inflections, spelled out because the chain that used to reach
  // them is closed: 置いといた, 置いといて, 置いとけ, 置いとこう.
  { from: "いといた", to: "いて", typeIn: RAW, typeOut: V5, reason: TE_OKU_REASON },
  { from: "いといて", to: "いて", typeIn: RAW, typeOut: V5, reason: TE_OKU_REASON },
  { from: "いとけ", to: "いて", typeIn: RAW, typeOut: V5, reason: TE_OKU_REASON },
  { from: "いとこう", to: "いて", typeIn: RAW, typeOut: V5, reason: TE_OKU_REASON },
  { from: "いといたら", to: "いて", typeIn: RAW, typeOut: V5, reason: TE_OKU_REASON },
  { from: "いときます", to: "いて", typeIn: RAW, typeOut: V5, reason: TE_OKU_REASON },
  { from: "っといた", to: "って", typeIn: RAW, typeOut: V5_OR_IKU, reason: TE_OKU_REASON },
  { from: "っといて", to: "って", typeIn: RAW, typeOut: V5_OR_IKU, reason: TE_OKU_REASON },
  { from: "っとけ", to: "って", typeIn: RAW, typeOut: V5_OR_IKU, reason: TE_OKU_REASON },
  { from: "っとこう", to: "って", typeIn: RAW, typeOut: V5_OR_IKU, reason: TE_OKU_REASON },
  { from: "っといたら", to: "って", typeIn: RAW, typeOut: V5_OR_IKU, reason: TE_OKU_REASON },
  { from: "っときます", to: "って", typeIn: RAW, typeOut: V5_OR_IKU, reason: TE_OKU_REASON },
  { from: "んどいた", to: "んで", typeIn: RAW, typeOut: V5, reason: TE_OKU_REASON },
  { from: "んどいて", to: "んで", typeIn: RAW, typeOut: V5, reason: TE_OKU_REASON },
  { from: "んどけ", to: "んで", typeIn: RAW, typeOut: V5, reason: TE_OKU_REASON },
  { from: "んどこう", to: "んで", typeIn: RAW, typeOut: V5, reason: TE_OKU_REASON },
  { from: "んどいたら", to: "んで", typeIn: RAW, typeOut: V5, reason: TE_OKU_REASON },
  { from: "んどきます", to: "んで", typeIn: RAW, typeOut: V5, reason: TE_OKU_REASON },

  // The bare ichidan imperative, AFTER the godan ones above: the first rule to
  // reach a word owns its type, so placed before them this would type 置いとけ
  // as ichidan and 置いて would never finish the journey to 置く. Without it
  // やめとけ is no word at all, and a page that says it is read as やめ + とけ —
  // two real tokens, so a bookmarked 解ける lights up on the second half.
  { from: "とけ", to: "て", typeIn: RAW, typeOut: V1, reason: TE_OKU_REASON, minStem: 1 },

  // ── ～ちゃう, ～ちまう and ～ちゃ: the spoken contractions of ～てしまう and ～ては ──
  // Spelled out, as reaching 行っちゃった through the past rule would let a masu-stem through too, and ～ちゃい is
  // 云っちゃいけない.
  ...CONTRACTED_TE,

  // ── ～とる and ～どる for ～ている ──
  ...CONTRACTED_TE_ORU,

  // ── たい (want to) ──
  // Its own endings are undone first and arrive typed ADJ. A row takes only TAI
  // where a bare たく is usually something else: 尋ねた + くらい, より + たくさん.
  // Ties go to the first row: 降りたい is 降りる, not 降る, but kana いきたい is 行く.
  {
    from: "きたい",
    to: "く",
    typeIn: ADJ,
    typeOut: V5,
    reason: "tai (want)",
    minStem: 1,
    stem: KITAI_STEM,
  },
  { from: "たい", to: "る", typeIn: TAI, typeOut: V1, reason: "tai (want)" },
  // One step rather than two, which is what lets 見たくない close its own い to a tap.
  { from: "たくない", to: "る", typeIn: V1, typeOut: V1, reason: "tai negative" },
  { from: "たかった", to: "る", typeIn: V1, typeOut: V1, reason: "tai past" },
  {
    from: "いたい",
    to: "う",
    typeIn: ADJ,
    typeOut: V5,
    reason: "tai (want)",
    minStem: 1,
    stem: ITAI_STEM,
  },
  { from: "ぎたい", to: "ぐ", typeIn: ADJ, typeOut: V5, reason: "tai (want)", minStem: 1 },
  {
    from: "したい",
    to: "す",
    typeIn: TAI,
    typeOut: V5,
    reason: "tai (want)",
    minStem: 1,
    stem: SURU_STEM,
    guess: true,
  },
  {
    from: "したい",
    to: "する",
    typeIn: TAI,
    typeOut: SURU,
    reason: "tai (want)",
    stem: SURU_STEM,
    guess: true,
  },
  { from: "ちたい", to: "つ", typeIn: ADJ, typeOut: V5, reason: "tai (want)", minStem: 1 },
  { from: "にたい", to: "ぬ", typeIn: ADJ, typeOut: V5, reason: "tai (want)", minStem: 1 },
  { from: "びたい", to: "ぶ", typeIn: ADJ, typeOut: V5, reason: "tai (want)", minStem: 1 },
  {
    from: "みたい",
    to: "む",
    typeIn: ADJ,
    typeOut: V5,
    reason: "tai (want)",
    minStem: 1,
    stem: MITAI_STEM,
  },
  { from: "りたい", to: "る", typeIn: TAI, typeOut: V5, reason: "tai (want)", minStem: 1 },
  {
    from: "りたい",
    to: "る",
    typeIn: ADJ,
    typeOut: V5,
    reason: "tai (want)",
    minStem: 1,
    stem: GODAN_RI_STEM,
  },
  { from: "きたい", to: "くる", typeIn: TAI, typeOut: KURU, reason: "tai (want)" },
  { from: "来たい", to: "来る", typeIn: TAI, typeOut: KURU, reason: "tai (want)" },

  // ── Short causative passive: 歌わされる, "made to sing" ──
  // A guess, so a ～す verb of its own wins: 知らされる is 知らす, 遣わされる 遣わす.
  {
    from: "わされる",
    to: "う",
    typeIn: V5_OR_V1,
    typeOut: V5,
    reason: "causative passive",
    minStem: 1,
    guess: true,
  },
  {
    from: "かされる",
    to: "く",
    typeIn: V5_OR_V1,
    typeOut: V5,
    reason: "causative passive",
    minStem: 1,
    guess: true,
  },
  {
    from: "がされる",
    to: "ぐ",
    typeIn: V5_OR_V1,
    typeOut: V5,
    reason: "causative passive",
    minStem: 1,
    guess: true,
  },
  {
    from: "たされる",
    to: "つ",
    typeIn: V5_OR_V1,
    typeOut: V5,
    reason: "causative passive",
    minStem: 1,
    guess: true,
  },
  {
    from: "なされる",
    to: "ぬ",
    typeIn: V5_OR_V1,
    typeOut: V5,
    reason: "causative passive",
    minStem: 1,
    guess: true,
  },
  {
    from: "ばされる",
    to: "ぶ",
    typeIn: V5_OR_V1,
    typeOut: V5,
    reason: "causative passive",
    minStem: 1,
    guess: true,
  },
  {
    from: "まされる",
    to: "む",
    typeIn: V5_OR_V1,
    typeOut: V5,
    reason: "causative passive",
    minStem: 1,
    guess: true,
  },
  {
    from: "らされる",
    to: "る",
    typeIn: V5_OR_V1,
    typeOut: V5,
    reason: "causative passive",
    minStem: 1,
    guess: true,
  },

  // ── ながら (while) ──
  // A guess, because いながら, さりながら and はばかりながら are entries of their own.
  {
    from: "きながら",
    to: "く",
    typeIn: RAW,
    typeOut: V5,
    reason: "while",
    minStem: 1,
    guess: true,
  },
  {
    from: "ながら",
    to: "る",
    typeIn: RAW,
    typeOut: V1,
    reason: "while",
    minStem: 1,
    stem: V1_STEM,
    guess: true,
  },
  {
    from: "いながら",
    to: "う",
    typeIn: RAW,
    typeOut: V5,
    reason: "while",
    minStem: 1,
    guess: true,
  },
  {
    from: "ぎながら",
    to: "ぐ",
    typeIn: RAW,
    typeOut: V5,
    reason: "while",
    minStem: 1,
    guess: true,
  },
  {
    from: "しながら",
    to: "す",
    typeIn: RAW,
    typeOut: V5,
    reason: "while",
    minStem: 1,
    guess: true,
  },
  {
    from: "ちながら",
    to: "つ",
    typeIn: RAW,
    typeOut: V5,
    reason: "while",
    minStem: 1,
    guess: true,
  },
  {
    from: "にながら",
    to: "ぬ",
    typeIn: RAW,
    typeOut: V5,
    reason: "while",
    minStem: 1,
    guess: true,
  },
  {
    from: "びながら",
    to: "ぶ",
    typeIn: RAW,
    typeOut: V5,
    reason: "while",
    minStem: 1,
    guess: true,
  },
  {
    from: "みながら",
    to: "む",
    typeIn: RAW,
    typeOut: V5,
    reason: "while",
    minStem: 1,
    guess: true,
  },
  {
    from: "りながら",
    to: "る",
    typeIn: RAW,
    typeOut: V5,
    reason: "while",
    minStem: 1,
    guess: true,
  },
  {
    from: "しながら",
    to: "する",
    typeIn: RAW,
    typeOut: SURU,
    reason: "while",
    guess: true,
    stem: SURU_STEM,
  },
  { from: "きながら", to: "くる", typeIn: RAW, typeOut: KURU, reason: "while", guess: true },
  { from: "来ながら", to: "来る", typeIn: RAW, typeOut: KURU, reason: "while", guess: true },

  // ── Godan masu-stem as standalone (noun form) ──
  { from: "い", to: "う", typeIn: V5, typeOut: V5, reason: "masu-stem" },
  { from: "き", to: "く", typeIn: V5, typeOut: V5, reason: "masu-stem" },
  { from: "ぎ", to: "ぐ", typeIn: V5, typeOut: V5, reason: "masu-stem" },
  { from: "し", to: "す", typeIn: V5, typeOut: V5, reason: "masu-stem" },
  { from: "ち", to: "つ", typeIn: V5, typeOut: V5, reason: "masu-stem" },
  { from: "に", to: "ぬ", typeIn: V5, typeOut: V5, reason: "masu-stem" },
  { from: "び", to: "ぶ", typeIn: V5, typeOut: V5, reason: "masu-stem" },
  { from: "み", to: "む", typeIn: V5, typeOut: V5, reason: "masu-stem" },
  { from: "り", to: "る", typeIn: V5, typeOut: V5, reason: "masu-stem" },

  // ── Ichidan masu-stem / 連用形 as a standalone form ──
  // The godan half of this is above (き→く, り→る…); the ichidan half was
  // missing, so 見上げ、/ くたびれ、— a 連用形 used to join clauses, everywhere in
  // prose — resolved to nothing and the tap fell back to a fragment (上げ).
  // Only え/い-row endings can be an ichidan stem, and minStem keeps a bare
  // one-kana word from inventing a verb.
  { from: "え", to: "える", typeIn: V1, typeOut: V1, reason: "masu-stem", minStem: 1 },
  { from: "け", to: "ける", typeIn: V1, typeOut: V1, reason: "masu-stem", minStem: 1 },
  { from: "げ", to: "げる", typeIn: V1, typeOut: V1, reason: "masu-stem", minStem: 1 },
  { from: "せ", to: "せる", typeIn: V1, typeOut: V1, reason: "masu-stem", minStem: 1 },
  { from: "ぜ", to: "ぜる", typeIn: V1, typeOut: V1, reason: "masu-stem", minStem: 1 },
  { from: "て", to: "てる", typeIn: V1, typeOut: V1, reason: "masu-stem", minStem: 1 },
  { from: "で", to: "でる", typeIn: V1, typeOut: V1, reason: "masu-stem", minStem: 1 },
  { from: "ね", to: "ねる", typeIn: V1, typeOut: V1, reason: "masu-stem", minStem: 1 },
  { from: "へ", to: "へる", typeIn: V1, typeOut: V1, reason: "masu-stem", minStem: 1 },
  { from: "べ", to: "べる", typeIn: V1, typeOut: V1, reason: "masu-stem", minStem: 1 },
  { from: "ぺ", to: "ぺる", typeIn: V1, typeOut: V1, reason: "masu-stem", minStem: 1 },
  { from: "め", to: "める", typeIn: V1, typeOut: V1, reason: "masu-stem", minStem: 1 },
  { from: "れ", to: "れる", typeIn: V1, typeOut: V1, reason: "masu-stem", minStem: 1 },
  { from: "い", to: "いる", typeIn: V1, typeOut: V1, reason: "masu-stem", minStem: 1 },
  { from: "き", to: "きる", typeIn: V1, typeOut: V1, reason: "masu-stem", minStem: 1 },
  { from: "ぎ", to: "ぎる", typeIn: V1, typeOut: V1, reason: "masu-stem", minStem: 1 },
  { from: "し", to: "しる", typeIn: V1, typeOut: V1, reason: "masu-stem", minStem: 1 },
  { from: "じ", to: "じる", typeIn: V1, typeOut: V1, reason: "masu-stem", minStem: 1 },
  { from: "ち", to: "ちる", typeIn: V1, typeOut: V1, reason: "masu-stem", minStem: 1 },
  { from: "ぢ", to: "ぢる", typeIn: V1, typeOut: V1, reason: "masu-stem", minStem: 1 },
  { from: "に", to: "にる", typeIn: V1, typeOut: V1, reason: "masu-stem", minStem: 1 },
  { from: "ひ", to: "ひる", typeIn: V1, typeOut: V1, reason: "masu-stem", minStem: 1 },
  { from: "び", to: "びる", typeIn: V1, typeOut: V1, reason: "masu-stem", minStem: 1 },
  { from: "ぴ", to: "ぴる", typeIn: V1, typeOut: V1, reason: "masu-stem", minStem: 1 },
  { from: "み", to: "みる", typeIn: V1, typeOut: V1, reason: "masu-stem", minStem: 1 },
  { from: "り", to: "りる", typeIn: V1, typeOut: V1, reason: "masu-stem", minStem: 1 },
];

// ─── Deinflection algorithm ───

/** In the order of the table, which decides what a form is found as first. */
const RULES_BY_LAST_LETTER = new Map<string, DeinflectRule[]>();
for (const rule of RULES) {
  const last = rule.from.slice(-1);
  const rules = RULES_BY_LAST_LETTER.get(last);
  if (rules) rules.push(rule);
  else RULES_BY_LAST_LETTER.set(last, [rule]);
}

/**
 * The mask an unconstrained candidate carries: the surface as written, and the
 * handful of rules whose output is not a word class at all.
 *
 * Three rules emit it — stripping する off a suru-verb noun, ずに, and ている —
 * so a constrained chain that ends at one of those is unconstrained from here
 * on. Their outputs end in て, で or ず and are not headwords, so nothing is
 * let through that a dictionary lookup would find anyway. ～ませんでした emits it
 * too, for the opposite reason: 済みません is a headword and no word class.
 */
export const ANY_TYPE_MASK = ANY;

/**
 * Which deinflection rules a dictionary entry's part of speech can accept.
 *
 * `DeinflectCandidate.typeMask` says what the word the rules landed on must
 * be; this says what it actually is. Comparing them is how a highlighter
 * refuses the masu-stem of a noun.
 *
 * Classical classes (`v2*`, `v4*`, `vn`, `vr`) and `vz` map to nothing on
 * purpose: no rule in the table produces one of those forms, so admitting
 * them could only let a wrong path through. They are still reachable as the
 * surface as written, which carries `ANY_TYPE_MASK`.
 */
export function posTagsToTypeMask(tags: Iterable<string>): number {
  let mask = 0;
  let expression = false;
  let classed = false;
  for (const tag of tags) {
    // Transitivity is not a word class, and `exp` is the absence of one.
    if (tag !== "exp" && tag !== "vt" && tag !== "vi") classed = true;
    if (tag.startsWith("v5")) {
      // v5r-i (ある), v5aru (下さる), v5u-s, v5n and the rest all conjugate by
      // the godan rules, so the prefix is the test, not a list of spellings.
      mask |= V5;
      if (tag === "v5k-s") mask |= IKU;
    } else if (tag === "v1" || tag === "v1-s") mask |= V1;
    else if (tag === "adj-i" || tag === "adj-ix" || tag === "aux-adj") mask |= ADJ;
    else if (tag === "vs" || tag === "vs-i" || tag === "vs-s") mask |= SURU;
    // A vs-c entry without v5s is still reached by the す-column godan rules.
    else if (tag === "vs-c") mask |= SURU | V5;
    else if (tag === "vk") mask |= KURU;
    else if (tag === "exp") expression = true;
  }
  // An expression with no word class of its own still inflects on its tail —
  // かも知れない takes a past, and JMdict does not say which class that tail
  // belongs to, so the honest answer is not to constrain it. It has to be the
  // ONLY thing recorded, though: 棒 is `n,exp`, and reading that as "no class
  // recorded" let the noun 棒 take a te-form.
  if (mask === 0 && expression && !classed) return ANY_TYPE_MASK;
  return mask;
}

export interface DeinflectCandidate {
  word: string;
  /** What the next rule may accept as input. */
  typeMask: number;
  /**
   * What a dictionary entry for `word` may be for some path here to be real.
   *
   * Not the same question as `typeMask`. Several rules can reach one word
   * from one surface — 来て undoes to 来る as an ichidan te-form and as the
   * kuru te-form, 叱られる as an ichidan passive and as the godan passive —
   * and the word is a legitimate reading under any of them. So this is the
   * union over every rule that got here, while `typeMask` stays the first
   * one, which is what governs chaining.
   */
  entryMask: number;
  reasons: string[];
  /** Some rule on the way here was a guess — see `DeinflectRule.guess`. */
  guessed: boolean;
}

/**
 * 思ふ is 思う, with every rule for its forms. 迎へ is 迎える alone, or 使へ in 使へ行く would be 使え, and 酔ひて
 * is 酔う, which has no such form today.
 */
function inOldKana(word: string, today: string | null): DeinflectCandidate[] {
  if (!today) return [];
  const spelled = { typeMask: ANY, entryMask: ANY, reasons: [OLD_SPELLING_REASON], guessed: false };
  const only = (verb: string, entryMask: number, reason: string) => ({
    ...spelled,
    word: verb,
    typeMask: 0,
    entryMask,
    reasons: [OLD_SPELLING_REASON, reason],
  });
  if (word.endsWith("へ") && !word.endsWith("給へ")) return [only(`${today}る`, V1, "masu-stem")];
  const literal = { ...spelled, word: today };
  return word.endsWith("ひて")
    ? [literal, only(`${today.slice(0, -2)}う`, V5, "te-form")]
    : [literal];
}

export function deinflect(word: string): DeinflectCandidate[] {
  const first: DeinflectCandidate = {
    word,
    typeMask: ANY,
    entryMask: ANY,
    reasons: [],
    guessed: false,
  };
  const results: DeinflectCandidate[] = [first];
  const seen = new Map<string, DeinflectCandidate>([[word, first]]);
  const today = inKanaOfToday(word);
  for (const form of inOldKana(word, today)) {
    seen.set(form.word, form);
    results.push(form);
  }

  for (let i = 0; i < results.length; i++) {
    const current = results[i];
    for (const rule of RULES_BY_LAST_LETTER.get(current.word.slice(-1)) ?? []) {
      if (!current.word.endsWith(rule.from)) continue;
      const stemLen = current.word.length - rule.from.length;
      if (stemLen + rule.to.length <= 0) continue;
      if (rule.minStem != null && stemLen < rule.minStem) continue;
      if (rule.stem && !rule.stem.test(current.word.slice(0, stemLen))) continue;
      if (!(current.typeMask & rule.typeIn)) continue;
      // 厭ひて is of 厭う and not of 厭く: no verb in く had this ひ.
      if (current.word === today && rule.from.startsWith("い") && rule.to === "く") continue;
      const last = current.reasons.at(-1);
      // A bare れ is mostly of another word, 獲れ of 獲る とる and よけれ of よい. This gives up 食べれそう.
      if (rule.stem === RA_LESS_STEM && last === "masu-stem") continue;

      const base = current.word.slice(0, stemLen) + rule.to;
      // 歩けれる is said for 歩ける, but 開けれる is 開ける rather than a second potential of 開く.
      const isSecondPotential = rule.reason === "potential" && last === "potential";
      const guessed = current.guessed || !!rule.guess || isSecondPotential;
      // 食べる of 食べれる is a guess, though the rule for 切れる comes to 食べる too, as a godan verb.
      const sure = seen.get(base);
      const isOtherClass = guessed && sure && !sure.guessed && !(sure.entryMask & rule.typeOut);
      const key = isOtherClass ? `${base}?` : base;
      const already = seen.get(key);
      if (already) {
        // A second rule reaching the same word is a second reading of the
        // same characters, not a duplicate: 来て is the ichidan te-form rule
        // and the kuru te-form rule, and 来る is kuru. Keeping only the first
        // rule's class would refuse the entry that is actually there.
        already.entryMask |= rule.typeOut;
        // Reaching the same word without a guess means it was never one.
        if (!guessed) already.guessed = false;
        continue;
      }
      const candidate: DeinflectCandidate = {
        word: base,
        typeMask: rule.typeOut,
        entryMask: rule.typeOut,
        reasons: [...current.reasons, rule.reason],
        guessed,
      };
      seen.set(key, candidate);
      results.push(candidate);
    }
  }
  return results;
}

/**
 * How 来 is read before `ending`: き in 来た, こ in 来ない, く in 来れば. Its kana spelling is
 * in the rules as well, so the reading is the one that 来る can have been inflected from:
 * きた, never こた. Null for an ending that the rules do not know.
 */
export function readingOfKuru(ending: string): "き" | "こ" | "く" | null {
  const isKuru = (kana: string) =>
    deinflect(kana).some((from) => from.word === "くる" && (from.entryMask & KURU) !== 0);
  // きちゃった is undone to きて, and stops there: the rule takes no 来る.
  const uncontracted = (kana: string) =>
    deinflect(kana)
      .filter((from) => from.word.endsWith("て") && CONTRACTION_REASONS.has(from.reasons[0]))
      .map((from) => from.word);
  // The forms that the rules have in kanji only. In kana きすぎ is mostly of 効きすぎ and 働きすぎ.
  if (/^ん(?:かった)?$/.test(ending)) return "こ";
  if (/^(?:すぎ|過ぎ)/.test(ending)) return "き";
  // 来れない is 来られない without its ら, but 来れば is whole.
  for (const spelled of ending.startsWith("れ") ? [ending, `ら${ending}`] : [ending]) {
    for (const reading of ["き", "こ", "く"] as const) {
      const kana = reading + spelled;
      if (isKuru(kana) || uncontracted(kana).some(isKuru)) return reading;
    }
  }
  // 来られん and 来させん: the rule for ～ん asks for a kanji, and this is kana.
  const inRu = ending.replace(/ん(?:かった)?$/, "る");
  return inRu === ending ? null : readingOfKuru(inRu);
}

// ─── Substring generation (pure) ───

/**
 * Generates substrings to try for dictionary lookup, from longest to shortest.
 * Given text extracted from a tap position, we try progressively shorter
 * prefixes (up to maxLen chars) to find the longest matching word.
 */
const MAX_KANA_SPELLINGS = 8;
/**
 * Below this a rewritten span is not a phrase, just a short kana string that
 * collides with something: 気が becomes きが, the common word 飢餓; 中から
 * becomes ちゅうから, 中辛; が死ん becomes がしん.
 */
const MIN_KANA_SPELLING_LENGTH = 4;

function isSpellingKanji(ch: string): boolean {
  const code = ch.codePointAt(0) ?? 0;
  return (code >= 0x4e00 && code <= 0x9fff) || (code >= 0x3400 && code <= 0x4dbf);
}

/**
 * The same text with its single kanji rewritten as that kanji's reading.
 *
 * A book may spell one word of a set phrase in kana — 気を持たせる written
 * 気をもたせる — which matches neither the entry's kanji form nor its kana form
 * きをもたせる. Rewriting the one kanji that is left bridges the two.
 *
 * Only ever one kanji, because a span with two is not the case this is for and
 * the combinations multiply; and only spans long enough to be a phrase, because
 * rewriting 気が gives きが, which is the common word 飢餓.
 *
 * `readings` come from KANJIDIC, where a dot separates the kanji's own reading
 * from the okurigana that follows it and a leading hyphen marks a suffix
 * reading: 持 is "も.つ", of which only も belongs to the kanji.
 */
export function kanaSpellings(
  text: string,
  readings: readonly string[],
): { literal: string; spellings: string[] } {
  const none = { literal: "", spellings: [] as string[] };
  const chars = [...text];
  if (chars.length < MIN_KANA_SPELLING_LENGTH) return none;

  let kanjiAt = -1;
  for (let i = 0; i < chars.length; i++) {
    if (!isSpellingKanji(chars[i])) continue;
    if (kanjiAt !== -1) return none;
    kanjiAt = i;
  }
  if (kanjiAt === -1) return none;

  const spellings: string[] = [];
  const seen = new Set<string>([text]);
  for (const reading of readings) {
    // "-も.ち" is a suffix reading of 持 whose okurigana is ち; "あい-" is a
    // prefix reading. Only the part between the markers is the kanji's own.
    const bare = toHiragana(reading.replace(/^-|-$/g, "").split(".")[0]).trim();
    if (!bare) continue;
    const spelled = [...chars.slice(0, kanjiAt), bare, ...chars.slice(kanjiAt + 1)].join("");
    if (seen.has(spelled)) continue;
    seen.add(spelled);
    spellings.push(spelled);
    if (spellings.length >= MAX_KANA_SPELLINGS) break;
  }
  return { literal: chars[kanjiAt], spellings };
}

/**
 * Particles a set phrase swaps without becoming a different phrase. が, は and
 * も trade places as subject, topic and emphasis; に and へ both mark a goal;
 * and が becomes の on the subject of a relative clause, which is why the entry
 * 目の玉が飛び出る appears in a book as 目の玉の飛び出る.
 *
 * The map runs text -> dictionary, so the の entry is the text's spelling and
 * が the entry's. を, で, と and から are absent because swapping those changes
 * the case rather than the register.
 */
const PARTICLE_ALTERNATIVES: Record<string, string> = {
  の: "が",
  が: "はも",
  は: "がも",
  も: "がは",
  に: "へ",
  へ: "に",
};

/** Below this a swap invents a word rather than recovering one — see below. */
const MIN_PARTICLE_VARIANT_LENGTH = 4;

/**
 * The text with one particle replaced by an equivalent, one variant per swap.
 *
 * Only one particle moves at a time: a phrase needing two simultaneous
 * substitutions is not one worth guessing at, and the combinations multiply
 * against a walk that already tries ~120 substrings per tap.
 *
 * Short spans are refused outright. のか swapped is がか, the common noun 画家;
 * はい is がい, which is 害, 街 and 外. Over the corpus, swapping without a
 * length floor put 1161 spans on a real entry, 240 of them common.
 */
export function particleVariants(text: string): string[] {
  const chars = [...text];
  if (chars.length < MIN_PARTICLE_VARIANT_LENGTH) return [];
  // A phrase worth recovering is anchored by a kanji. Without this the walk
  // guesses at every run of kana it passes — 200 extra dictionary reads per
  // tap, none of them cacheable — and mis-cuts spans out of ordinary grammar,
  // reading でもないから as でもないか.
  if (!chars.some(isSpellingKanji)) return [];

  const out: string[] = [];
  const seen = new Set<string>([text]);
  // From 1: a particle in first position governs the phrase before this span,
  // not this one. Swapping it read 宿屋へ連れて来た, "brought me to the inn",
  // as につれて, "as it progressed".
  for (let i = 1; i < chars.length; i++) {
    const alternatives = PARTICLE_ALTERNATIVES[chars[i]];
    if (!alternatives) continue;
    for (const alternative of alternatives) {
      const swapped = [...chars];
      swapped[i] = alternative;
      const variant = swapped.join("");
      if (seen.has(variant)) continue;
      seen.add(variant);
      out.push(variant);
    }
  }
  return out;
}

export function generateSubstrings(text: string, maxLen: number = 15): string[] {
  const len = Math.min(text.length, maxLen);
  const result: string[] = [];
  for (let i = len; i >= 1; i--) {
    result.push(text.slice(0, i));
  }
  return result;
}

// ─── Lookup candidate generation (pure) ───

export interface LookupCandidate {
  /** The original substring from the text */
  matchedText: string;
  /** The deinflected dictionary-form word to search */
  searchWord: string;
  /** Chain of deinflection reasons (empty if unchanged) */
  reasons: string[];
}

/**
 * For a given text (from tap position forward), generates all candidate
 * words to look up in the dictionary. Tries progressively shorter substrings,
 * each deinflected into all possible base forms.
 *
 * This is a pure function — the actual dictionary lookup is separate.
 */
export function generateLookupCandidates(text: string, maxLen: number = 15): LookupCandidate[] {
  const substrings = generateSubstrings(text, maxLen);
  const candidates: LookupCandidate[] = [];
  const seen = new Set<string>();

  for (const substr of substrings) {
    const deinflected = deinflect(substr);
    for (const candidate of deinflected) {
      const key = `${substr}:${candidate.word}`;
      if (seen.has(key)) continue;
      seen.add(key);
      candidates.push({
        matchedText: substr,
        searchWord: candidate.word,
        reasons: candidate.reasons,
      });
    }
  }

  return candidates;
}
