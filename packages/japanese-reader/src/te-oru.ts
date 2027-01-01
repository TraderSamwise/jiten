/** ～とる and ～どる for ～ている, as western Japan and old men say it: 知っとる, 死んどる, 分かっとらん. */
export const TE_ORU_REASON = "te-iru (とる)";

/** What follows と or ど. */
export const ORU_ENDINGS = [
  "る",
  "らん",
  "らんかった",
  "った",
  "ったら",
  "って",
  "ります",
  "りました",
  "りません",
  "れば",
  "りゃ",
  "ろう",
  "れ",
];

/**
 * 見とる, 考えとる and 育てとる, but not 年とる, 見て|とる or に|とって. In kana a short stem is mostly a noun or a pronoun,
 * これ|とって and つめ|とる, so those are a list. Not も|うけとる or ひとつ|だけとる either.
 */
export const ORU_STEM =
  /(?:\p{Script=Han}[ぁ-ん]*[えけげせぜねべめれいきぎじちにびみり]|[^\P{Script=Han}来見出寝着似煮得経居]て|[来見出寝着似煮得経居]|[ぁ-ん]{2}(?<![うだ](?=け))[えけげせぜねべめれ]|^(?:き|でき|おき|いき|おち|すて|あわて|たべ|みえ|かけ|つけ|ふれ|いれ|あけ|やめ|きめ|まけ|にげ|なげ|あげ|さげ|くれ))$/u;

/** 話しとる, 勉強しとる and さがしとる. The same in kana before し, as in ぼうし|とって and すこし|とって, and 少し|とって. */
export const ORU_STEM_BEFORE_SHI =
  /(?:\p{Script=Han}(?<!少)[ぁ-ん]*|[ァ-ヶー]|[ぁ-ん]{3}(?<![うも]と))$|^(?:|だ|さ|どう|なに|なん|よう|ばか|かく|まわ|ころ|なお|おこ|だま|さが|かえ|はな|うつ|なが|のこ|おと|ため|いか|あか|なく|はた|いた|わた|こわ|たお|すま)$/u;

interface Form {
  reasons: readonly string[];
  word?: string;
}

/** Entries that are spelled like a form: 看取る, 寝取る, "damp" 湿る, and 乗っ取る, which the lookup asks for in kana too. */
const SPELLED_LIKE_IT: Readonly<Record<string, string>> = {
  見: "見とる",
  寝: "寝とる",
  し: "しとる しとく",
  乗っ: "乗っとる のっとる",
  とし: "としとる としとった",
};
const AS_A_FORM = new RegExp(
  `^(${Object.keys(SPELLED_LIKE_IT).join("|")})と(?:${ORU_ENDINGS.join("|")})$`,
);

/** 従来|とった, 思い出|とって, 上着|とって and わたし|とった, but 日本来とる, 熱出とる, 服着とる and 本をわたしとる. */
const isEndOfNoun = (surface: string, before: string) =>
  (/^来と/.test(surface) && /(?:[従家将未元以古旧往由伝]|(?<!日)本|(?<!最)近)$/.test(before)) ||
  (/^出と/.test(surface) && /(?:[家外遠人]|思い|日の)$/.test(before)) ||
  (/^得と/.test(surface) && /[所納説取習]$/.test(before)) ||
  (/^着と/.test(surface) && /[上下水肌]$/.test(before)) ||
  (/^わたしと/.test(surface) && !before.endsWith("を"));

/** とって is 取って or the とっ of とっても, and って what somebody says: つめ|とって, 笑う|とっても, もっと|って言う. */
function isOtherTotte(surface: string, before: string, after: string): boolean {
  if (/^もっと/.test(surface)) return !before.endsWith("を");
  if (/^こんど/.test(surface)) return !/(?:紛れ|入り|飛び)$/.test(before);
  // Only 待っとっても, 死んどっても, 見とっても, 聞いとっても and 仕事をしとっても.
  if (after.startsWith("も"))
    return !/(?:[っん][とど]|\p{Script=Han}[いし]?と|[をに]しと)って$/u.test(before + surface);
  return /^[ぁ-ん]+(?<![っんいうし])とって$/.test(surface);
}

/** Whether `surface` is not this form where it stands, or not the entry that is spelled like it. */
export function isNoTeOruHere(
  { reasons, word = "" }: Form,
  surface: string,
  before: string,
  onPage: string,
): boolean {
  // 会社を乗っとる and 妻を寝とる, but バスに乗っとる and まだ寝とる.
  const isTaken = /^(?:乗っ|寝)と/.test(surface) && before.endsWith("を");
  if (reasons[0] !== TE_ORU_REASON) {
    const [, stem] = AS_A_FORM.exec(surface) ?? [];
    // 行こうと|しとる, but とても年とっとる and もう|としとった.
    const isAged = stem === "とし" && !/(?<!も)う$/.test(before);
    return !isTaken && !isAged && !!stem && SPELLED_LIKE_IT[stem].split(" ").includes(word);
  }
  // Only the verb is meant: して of 何をしとる is no 何をして, and ついて of ついとる no 就いて.
  if (isTaken || (reasons.length === 1 && /[てで]$/.test(word))) return true;
  const after = onPage.slice(surface.length);
  if (isEndOfNoun(surface, before)) return true;
  if (surface.endsWith("って") && isOtherTotte(surface, before, after)) return true;
  // 黙っとれ。 and 黙っとれよ, but not やっと|れんらく or やっと|とれる.
  return surface.endsWith("れ") && /^[ぁ-ん](?<![よやとけかがしの])/.test(after);
}
