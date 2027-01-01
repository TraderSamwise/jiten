/** ～とる and ～どる for ～ている, as western Japan and old men say it: 知っとる, 死んどる, 分かっとらん. */
export const TE_ORU_REASON = "te-iru (とる)";

/** 見とる, 考えとる, 育てとる and たべとる, but not 年とる, 見て|とる, に|とって or も|うけとる. */
export const ORU_STEM =
  /(?:\p{Script=Han}[ぁ-ん]*[えけげせぜねべめれいきぎじちにびみり]|[^\P{Script=Han}来見出寝着似煮得経居]て|[来見出寝着似煮得経居]|[ぁ-ん](?<!う(?=け))[えけげせぜねべめれ]|でき|おき|いき|おち|すて|あわて|^き)$/u;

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
const AS_A_FORM =
  /^(見|寝|し|乗っ|とし)と(?:る|らん|らんかった|った|ったら|って|ります|りました|りません|れば|りゃ|ろう|れ)$/;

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
    // 行こうと|しとる, but とても年とっとる.
    const isAged = stem === "とし" && !before.endsWith("う");
    return !isTaken && !isAged && !!stem && SPELLED_LIKE_IT[stem].split(" ").includes(word);
  }
  // Only the verb is meant: して of 何をしとる is no 何をして, and ついて of ついとる no 就いて.
  if (isTaken || (reasons.length === 1 && /[てで]$/.test(word))) return true;
  // 黙っとれ。 and 黙っとれよ, but not やっと|れんらく or やっと|とれる.
  return (
    surface.endsWith("れ") && /^[ぁ-ん](?<![よやとけかがしの])/.test(onPage.slice(surface.length))
  );
}
