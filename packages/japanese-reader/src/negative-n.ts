/** The reason of 知らん for 知らない. Older prose has the same form for a will, 和議を結ばん, and speech for ～る, 忘れんな. */
export const NEGATIVE_N_REASON = "negative (ん)";

/** 知らん and 気に入らん. In kana the ending is that of たくさん, いちばん and くらん. */
export const N_STEM = /\p{Script=Han}[ぁ-ん]*$/u;
/** 許さん and 逃がさん, but no 嫁さん or 言い|な|さん. */
export const N_STEM_BEFORE_SA =
  /(?:\p{Script=Han}(?!(?:[ぁ-ん]*[いきしちにみりぎびえけせてねめれ])?な$)[ぁ-ん]+|[許殺話渡出貸返帰申放離逃消残壊倒戻示押刺脱試隠])$/u;
/** 見えん and 出ん, but not 強いん|です, 変わって|ん, 寝て|ん or 店|ん. */
export const N_STEM_OF_ICHIDAN =
  /(?:\p{Script=Han}[ぁ-ん]*[えけげせぜねべめれきぎしじちにびみり]|[^\P{Script=Han}来見寝出得着似居煮経]て|\p{Script=Han}で|[用報率]い|[見寝出得着似])$/u;

/** The verbs that speech has in kana so, where the letters around them say that it is one of them. */
const IN_KANA = /^(?:せ|でき|くれ|いら|やら|しら|おら|かまわ|もらわ)ん(?:かった)?$/;
/** 何もせん and 勉強せん, but not 十せん, このせん or そして|せんがん. */
export const BEFORE_SEN =
  /(?:^|(?:早|はや)く|[^ぁ-んァ-ヶー々一二三四五六七八九十百千万何数0-9０-９]|[はがもをに]|(?:しっか|はっき|うっか|すっき)り|(?:きちん|ちゃん|さっさ)と)$/;
/** 誰もおらん, but not な|おらん or と|おらん. */
const BEFORE_IN_KANA: Readonly<Record<string, RegExp>> = {
  せ: BEFORE_SEN,
  くれ: /[てで]$/,
  おら: /(?:^|[^ぁ-んー々]|[はがもにてで])$/,
  // Nothing else has these letters, もうできん.
  でき: /$/,
  かまわ: /$/,
};
const BEFORE_OTHERS = /(?:^|[^ぁ-んー々]|[はがもをにのでとてなよね])$/;
const BEHIND_SEN =
  /^(?:$|[^ぁ-んァ-ヶー一-龥]|で(?!ん)|の(?!う)|と(?!う)|から|けど|けん|が(?!ん)|か(?!い)|ぞ|よ(?!う)|な(?!か)|わ(?!り)|し(?![ゃゅょん])|ばかり|ほうが|方が|も?ん|こと|奴|やつ|だろ|じゃろ|やろ)/;
const BEHIND_OTHERS = new RegExp(
  `${BEHIND_SEN.source.replace("と(?!う)", "と(?![うこ])")}|^(?:のう|よう|じゃ|だ[よけな]|や[んでな]|わい|さかい|ねえ)`,
);

/**
 * Whether what looks like a verb with ん is something else where it stands: 手を|つかん|だ, 佐渡|さん, 寝んね, 暴れん坊,
 * 押入れ|ん|中, お|いらん and か|くれん|ぼ. `onPage` is the text from `surface` on.
 */
export function isNoNegativeInN(surface: string, before: string, onPage: string): boolean {
  const after = onPage.slice(surface.length);
  if (IN_KANA.test(surface)) {
    const [stem] = surface.split("ん");
    const isBehind = (BEFORE_IN_KANA[stem] ?? BEFORE_OTHERS).test(before);
    return !isBehind || !(stem === "せ" ? BEHIND_SEN : BEHIND_OTHERS).test(after);
  }
  if (/^[だで]/.test(after) && /[をに][^をに]+ん$/.test(surface)) return true;
  if (/^[話渡出消戻示]さん/u.test(surface) && /[\p{Script=Han}ァ-ヺー]$/u.test(before)) return true;
  // 心|配せん, but 絶対|許せん, and 負けん気.
  if (/^[^\P{Script=Han}許]せん/u.test(surface) && /\p{Script=Han}$/u.test(before)) return true;
  if (/^(?:負け|聞か|利か)ん$/.test(surface) && after.startsWith("気")) return true;
  // 知らんふり, 比べ|物にならん, and んと欲する, ほっする, which is a phrase of its own.
  if (surface === "知らん" && /^(?:[ふぷ]り|顔|かお)/.test(after)) return true;
  if (surface.startsWith("物に") && before.endsWith("べ")) return true;
  if (after.startsWith("と欲")) return true;
  // A can, and a child's word for sleep.
  if (surface === "空かん" || (surface === "寝ん" && after.startsWith("ね"))) return true;
  return /[えけげせぜねべめれきぎしじちにびみりてで寝]ん$/.test(surface) && /^[坊ぼ中]/.test(after);
}
