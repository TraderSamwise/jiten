/** The reason of 知らん for 知らない. Older prose has the same form for a will, 和議を結ばん, and speech for ～る, 忘れんな. */
export const NEGATIVE_N_REASON = "negative (ん)";

/** 知らん and 気に入らん. In kana the ending is that of たくさん, いちばん and くらん. */
export const N_STEM = /\p{Script=Han}[ぁ-ん]*$/u;
/** 許さん and 逃がさん, but no 嫁さん or 言い|な|さん. */
export const N_STEM_BEFORE_SA =
  /(?:\p{Script=Han}(?![ぁ-ん]*[いきしちにみりぎびえけせてねめれ]な$)[ぁ-ん]+|[許殺話渡出貸返放離逃消残壊倒戻示押刺脱試隠])$/u;
/** 見えん and 出ん, but not 強いん|です, 変わって|ん or 店|ん. */
export const N_STEM_OF_ICHIDAN =
  /(?:\p{Script=Han}[ぁ-ん]*(?:[えけげせぜねべめれきぎしじちにびみり]|(?<![っいん])[てで])|[用報率]い|[見寝出得着似])$/u;

/** The verbs that speech has in kana so, where the letters around them say that it is one of them. */
const IN_KANA = /^(?:せ|でき|くれ|いら|やら|しら|おら|かまわ|もらわ)ん(?:かった)?$/;
const BEFORE_IN_KANA =
  /(?:^|[^ぁ-んー々]|[はがもをにのでとてなよね]|(?:しっか|はっき|うっか|すっき|きちん?)[りと])$/;
const BEHIND_IN_KANA =
  /^(?:$|[^ぁ-んァ-ヶー一-龥]|で(?!ん)|の(?!う)|と(?!う)|から|けど|が|か(?!い)|ぞ|よ(?!う)|な(?!か)|わ(?!り)|し(?![ゃゅょん])|ばかり|ほうが|方が|も?ん|こと|奴|やつ)/;

/**
 * Whether what looks like a verb with ん is something else where it stands: 手を|つかん|だ, 佐渡|さん, 寝んね, 暴れん坊,
 * 押入れ|ん|中, お|いらん and か|くれん|ぼ. `onPage` is the text from `surface` on.
 */
export function isNoNegativeInN(surface: string, before: string, onPage: string): boolean {
  const after = onPage.slice(surface.length);
  if (IN_KANA.test(surface)) {
    if (surface.startsWith("くれ") && !/[てで]$/.test(before)) return true;
    // できん and かまわん are nothing else, もうできん.
    const isClear = /^(?:でき|かまわ)/.test(surface) || BEFORE_IN_KANA.test(before);
    return !isClear || !BEHIND_IN_KANA.test(after);
  }
  if (/^[だで]/.test(after) && /[をに][^をに]+ん$/.test(surface)) return true;
  if (/^.さん/u.test(surface) && /[\p{Script=Han}ァ-ヺー]$/u.test(before)) return true;
  if (surface === "寝ん" && after.startsWith("ね")) return true;
  return /[えけげせぜねべめれきぎしじちにびみりてで寝]ん$/.test(surface) && /^[坊ぼ中]/.test(after);
}
