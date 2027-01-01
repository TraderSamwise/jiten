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
  /(?:\p{Script=Han}[ぁ-ん]*[えけげせぜねべめれいきぎじちにびみり]|[^\P{Script=Han}来見出寝着似煮得経居]て|[来見出寝着似煮得経居]|[ぁ-ん]{2}(?<![うだ](?=け))[えけげせぜねべめれ](?<!はたけ|すずめ|あさせ|かわせ|はかせ|あわせ|がらせ|あわれ|しいれ|[じち]まえ)|^(?:き|でき|おき|いき|おち|すて|あわて|たべ|みえ|かけ|つけ|ふれ|いれ|あけ|やめ|きめ|まけ|にげ|なげ|あげ|さげ|くれ))$/u;

/** 話しとる, 勉強しとる and さがしとる. The same in kana before し, as in ぼうし|とって and すこし|とって, and 少し|とって. */
export const ORU_STEM_BEFORE_SHI =
  /(?:\p{Script=Han}(?<!少)[ぁ-ん]*|[ァ-ヶー]|[ぁ-ん]{3}(?<![うも]と|おとと|うわた|[わあ]たく|くちば|めざま|がよう|[あう]さめ|ゆうめ|[んお]ご|いでん|しんぶん|おんな|おはな|ばな|らない|じる|はしか|^[きぎしじちひびり][ゅょ]う))$|^(?:|だ|さ|どう|なに|なん|ばか|かく|まわ|ころ|なお|おこ|だま|さが|かえ|はな|うつ|なが|のこ|おと|ため|いか|あか|なく|はた|いた|わた|こわ|たお|すま)$/u;

/** 書いとる and 用いとる. In kana a list, as it is the end of adjectives and of やさい, さいてい and だいたい too. */
export const ORU_STEM_BEFORE_I =
  /(?:\p{Script=Han}[ぁ-ん]*|[ァ-ヶー])(?<!な|て)$|^(?:[あおかきさすだつぬはひふまむやわ]|ある|うご|たた|つづ|のぞ|はたら|ひら|ひらめ|みが|かわ|きづ|おちつ|おどろ|かがや|かたづ|くっつ|ちかづ|つぶや|ささや|うなず|[ぁ-ん]{2,}(?<!おと)つ)$/u;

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
  (/^着と/.test(surface) && /[上下水肌古厚薄屋段れ]$/.test(before)) ||
  (/^煮と/.test(surface) && /[角佃雑]$/.test(before)) ||
  (/^居と/.test(surface) && /[鳥芝住]$/.test(before)) ||
  (/^見と/.test(surface) && /[意会発味花月外形拝]$/.test(before)) ||
  (/^焼けと/.test(surface) && /[夕日朝]$/.test(before)) ||
  (/^わたしと/.test(surface) && !before.endsWith("を"));

/**
 * What a short verb in kana stands behind: 花が|さいとる, 遊びに|きとる, お客さん|きとる and 出し|かけとる, but not けし|きとった, と|きとった,
 * はが|きとった, にお|いとった or からだ|しとった.
 */
const SHORT_VERB_IN_KANA: [stem: RegExp, before: RegExp][] = [
  [
    /^き$/,
    /(?:^|[^ぁ-んー\p{Script=Han}]|[をも]|(?<!あ)に|(?:[^ぁ-ん]|[これ])[がはへ]|[っえけせてねめれ]て|んで|から|まで|もう|まだ|よく|(?:みんな|さん|ちゃん|くん)が?)$/u,
  ],
  [
    /^[ぁ-ん]い$/,
    /(?:[\p{Script=Han}ァ-ヶ]|[をも]|(?:[^ぁ-ん]|[これ]|さん|ちゃん|くん)[がはにで]|もう|まだ|よく)$/u,
  ],
  // 昆布で|だし|とって, but 声をだしとる and 漕ぎだしとる.
  [/^だし$/, /(?:[をがもはに]|[^ぁ-ん、。「]|.[きぎちにびみりえけせべめれ])$/],
  [
    /^くれ$/,
    /(?:^|[^ぁ-ん]|(?:[^ぁ-ん]|[これ]|さん|ちゃん|くん)が|[はもをに]|[っえけせてねめれんい][てで])$/,
  ],
  [/^かけ$/, /(?:^|[^ぁ-ん]|[をがもはに]|.[きぎしちにびみりえけせべめれ])$/],
  [
    /^(?!し$|いたし$)[ぁ-ん]{1,3}(?<![っんう])$/,
    /(?:^|[^ぁ-ん]|(?<!は|な|^)が|[はもをにで]|[^ぁ-ん]へ|[っえけせてねめれ]て|と[はか]?|から|まで|だけ|もう|まだ|よく|みんな|さん|ちゃん|くん)$/,
  ],
];
const isCutFromKana = (surface: string, before: string) => {
  const stem = /^(.+)と/.exec(surface)?.[1] ?? "";
  const [, behind] = SHORT_VERB_IN_KANA.find(([short]) => short.test(stem)) ?? [];
  return !!behind && !(stem === "きい" && /(?:^|[^ぁ-ん])$/.test(before)) && !behind.test(before);
};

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
  if (isEndOfNoun(surface, before) || isCutFromKana(surface, before)) return true;
  if (surface.endsWith("って") && isOtherTotte(surface, before, after)) return true;
  // 黙っとれ。 and 黙っとれよ, but not やっと|れんらく or やっと|とれる.
  return surface.endsWith("れ") && /^[ぁ-ん](?<![よやとけかがしの])/.test(after);
}

/** What may be a noun that ends where ～とる begins: 値上げ and 上げ in 値|上げとった. One kanji needs two letters in front, 部屋着. */
export function nounsBeforeToru(before: string, onPage: string): string[] {
  const [, stem] = /^(\p{Script=Han}[ぁ-ん]*)と/u.exec(onPage) ?? [];
  const [front] = /[\p{Script=Han}ぁ-んァ-ヶー]*$/u.exec(before) ?? [""];
  if (!stem) return [];
  const lengths = [1, 2, 3].filter((n) => n <= front.length && n + stem.length > 2);
  return lengths.map((n) => front.slice(-n) + stem);
}
