import { isKanji } from "@tradersamwise/jiten-reader-core";

/**
 * Words that older books write with a kana less than any spelling the dictionary has: 始る for 始まる.
 * Each is one that was seen so, or a common word, and was read in its sentences. A rule for all words
 * would make 薄れ a form of 薄まる. See docs/reader-lookup-decisions.md.
 */
const FULL_SPELLINGS = [
  "始まる 加わる 改まる 隔たる 教わる 群がる 繋がる 固まる 刺さる 停まる 授かる 助かる 閉まる 締まる 転がる 伝わる",
  "抜かる 掴まる 摑まる 預かる 埋まる 静まる 鎮まる 拡がる 塞がる 儲かる 叢がる 暖まる",
  "覚ます 醒ます 慣らす 馴らす 及ぼす 散らす 照らす 澄ます 晴らす 霽らす 動かす 悩ます 費やす 飛ばす 閉ざす",
  "満たす 充たす 明かす 鳴らす 励ます 墜とす 延ばす 殖やす 漏らす 洩らす 惑わす 溶かす 融かす 熔かす 鎔かす",
  "憐れむ 憫れむ 愍れむ 怪しむ 危ぶむ 苦しむ 惜しむ 吝しむ 悲しむ 哀しむ 膨らむ 脹らむ",
  "確かめる 慥かめる 傷つける 浮かれる 埋もれる 浴びせる 圧さえる 掴まえる 囚われる 聞かせる",
  "危ない 冷たい 恐ろしい 怖ろしい 忌まわしい 勇ましい 騒がしい 可笑しい 慌ただしい 軟らかい 輝かしい 疑わしい 紛らわしい 待ち遠しい",
  "うかび上がる でき上がる くい下がる ぶら下がる はね上がる 思い上がる 伸び上がる 震え上がる 燃え上がる 躍り上がる 起ち上がる",
  "捲れ上がる 垂れ下がる 喰い下がる 値下がる 寄り集まる 凝り固まる 思い止まる 思い留まる 立ち留まる 寝静まる 折れ曲がる",
  "当て嵌まる 突き刺さる 命じ終わる 言い終わる 入れ換わる 取って代わる 打って変わる 度重なる 取り締まる 衝き当たる",
  "飲み明かす 語り明かす 言い暮らす 待ち暮らす 撒き散らす 蹴飛ばす 住み荒らす 聞き洩らす 聞き澄ます 食い延ばす 寝過ごす",
  "取り交わす 混ぜ合わす 吹き落とす 叩き落とす 投げ落とす 剃り落とす 取り落とす 追い落とす 払い落とす 揺り起こす",
  "吹き下ろす 振り下ろす 投げ下ろす 出し惜しむ 泣き悲しむ 馴れ親しむ",
  "繋ぎ合わせる 重ね合わせる 抜き合わせる 言い合わせる",
  // 危く is "nearly", あやうく, and not a form of 危い, あぶない.
  "危うく",
].flatMap((words) => words.split(" "));

/** Their short spelling is another word as well, たかる, ゆかしい, うつる, おもる, しさる and のす. That one comes second. */
const ALSO_ANOTHER_WORD = "集まる 懐かしい 染まる 重なる 退がる 伸ばす".split(" ");

/** 始る of 始まる: the kana straight behind the last kanji is the one left out. */
const shortened = (full: string) => full.replace(/[ぁ-ん]([ぁ-ん]+)$/, "$1");

const fullSpellings = new Map(
  [...FULL_SPELLINGS, ...ALSO_ANOTHER_WORD].map((full) => [shortened(full), full]),
);

/** Whether a word has its entry only by its full spelling: 重る is 重なる so, and おもる by itself. */
export function isByFullSpelling(word: string, kanji: readonly { text: string }[]): boolean {
  const full = fullSpellings.get(word);
  return !!full && kanji.some(({ text }) => text === full);
}

/** 始まる for 始る, or null where a word has no short spelling that is known. */
export function fullSpelling(word: string): string | null {
  return fullSpellings.get(word) ?? null;
}

/** A number, katakana or letters, behind which a kanji ends a noun: 10％減, バス停 and キリスト教. */
const ENDS_IN_NOUN = /[ァ-ヺーA-Za-zＡ-Ｚａ-ｚ0-9０-９〇%％]$/;
/** Words in kana that a noun or a name can stand before: 明すごい but 照すごとく, 冷いくら but 冷いくらい. */
const WORD_IN_KANA =
  /^(?:す(?:っ[かごきぱ]|ご(?!と)|げ[えー]|ぐ(?!らい)|ぎ|き(?:[でだなじ]|$)|でに|こし|ばら|み?ま[んせな]|い[まか]|なお|くす|んご|ら(?![しん])|てき|やす|わ(?:[っらるれ]|り(?!に))|ね[てる]|べ[っらりる])|み(?:たい|んな)|いく[らつ](?!い)|いい[ねよな子])/;
/**
 * The same behind し and せ, only at a verb in す, as 恐しか is the start of 恐しかった: 明しか, but 照しかける.
 * And the end of a noun half in kana, 延しょう and 惑せい.
 */
const WORD_IN_SHI_OR_SE =
  /^(?:し(?:[ゃゅょ]|か(?![けえねたか])|っ(?!ぱ)|だい|ば[らし]|ん[どじぱ]|つこ|あわ|ごと|ら[なず])|せ(?:[いきつ]|ん[ぱせた]|が|っか|めて))/;

const isOfOneKanji = (word: string) => /^.[ぁ-ん]+$/u.test(word) && isKanji([...word][0]);

/** Whether the spelling is that of no other word, as that of 集る is. */
export function isOnlyShort(word: string): boolean {
  const full = fullSpellings.get(word);
  return !!full && !ALSO_ANOTHER_WORD.includes(full);
}

/** Whether only the context tells `word` from a noun or a name. */
const mayBeNoun = (word: string) => fullSpellings.has(word) && isOfOneKanji(word);

/** And ったら, 宗教ったら. */
const TTE = /^(?:って|ったら|ったって)/;

/**
 * Whether what looks like a form of a short spelling is a noun with する or って, or stands before a word
 * in kana: 旋動した, 減する, 10％減した, バス停って. `onPage` is the text from the kanji on.
 */
export function isNounInstead(
  { word, reasons }: UndoneForm,
  before: string,
  onPage: string,
): boolean {
  if (!mayBeNoun(word)) return false;
  const [kanji] = onPage;
  const kana = onPage.slice(kanji.length);
  if (WORD_IN_KANA.test(kana)) return true;
  const isBehindKanji = isKanji([...before].at(-1) ?? "");
  if (word.endsWith("す")) {
    const isCutOff = reasons.length === 0 && /^[るれ]/.test(onPage.slice(word.length));
    if (WORD_IN_SHI_OR_SE.test(kana)) return true;
    // 伸す is a verb of its own as well, and was one behind a kanji before.
    return isOnlyShort(word) && (isCutOff || isBehindKanji || ENDS_IN_NOUN.test(before));
  }
  // 苦めのコーヒー and 苦めらしい are にがめ, and 苦めて and 苦めらる くるしめ.
  if (word === "苦む" && /^め(?!ら(?!し)|[るてぬず]|た(?!っぷ))/.test(kana)) return true;
  if (/^(?:ってば|り[んっゅょ]|る(?:んるん|すば)|れ(?:っ|ん[らしあ]))/.test(kana)) return true;
  // The end of a noun or a name, 宗教って, 古墳群って and 圭助ったら. 立停って is given up for them, and
  // 一歩退って is not, see `nounsEndingIn`.
  return isOnlyShort(word) && TTE.test(kana) && (isBehindKanji || ENDS_IN_NOUN.test(before));
}

/** The nouns that the kanji could end, for the dictionary to say: 汚染 at 染って, 保冷 at 冷い, まん延 at 延し. */
export function nounsEndingIn(word: string, before: string, onPage: string): string[] {
  if (!mayBeNoun(word)) return [];
  const [kanji] = onPage;
  if (word.endsWith("す")) {
    const [kana = ""] = /[ぁ-ん]{1,2}$/.exec(before) ?? [];
    return [...kana].map((_, i) => kana.slice(i) + kanji);
  }
  const inFront = [...before].at(-1) ?? "";
  const kana = onPage.slice(kanji.length);
  return isKanji(inFront) && (kana.startsWith("い") || TTE.test(kana)) ? [inFront + kanji] : [];
}

/** One spelling as an entry has it. */
interface SpelledWord {
  kana: string;
  common: boolean;
  /** Whether the spelling is a usual one of the entry, or its headword. */
  isUsual: boolean;
}

/** What する has as well as a verb in す, or alone, 脱出せざる. Not 感染さない, 噴出そう, 噴出せば and 噴出すな, which only that verb has. */
const FORM_OF_SURU = /^(?:し|さ[れせ]|せ(?:[ずよぬんる]|ざ|し)|す(?:べ|[られ]|りゃ|ま[いじ]))/;

/** The noun that stands with する in `onPage`, where a form of `verb` begins as well: 指示 in 指示した for 指示す. */
export function nounBeforeSuru(verb: string, onPage: string): string | null {
  const [, noun] = /^(\p{Script=Han}{2,})す$/u.exec(verb) ?? [];
  return noun && onPage.startsWith(noun) && FORM_OF_SURU.test(onPage.slice(noun.length))
    ? noun
    : null;
}

/**
 * Whether 指示した is しじ with する and not さししめす, which is hardly ever spelled so. 貸出した is かしだした either
 * way, 相対す is the headword of あいたいす, and 産出 is no commoner than 生み出す.
 */
export function isNounBeforeSuru(verb: SpelledWord, noun: SpelledWord): boolean {
  const isItsStem = noun.kana === verb.kana.replace(/す$/, "し");
  return !verb.isUsual && noun.common && noun.isUsual && !isItsStem;
}

interface UndoneForm {
  word: string;
  reasons: readonly string[];
}

/**
 * `forms` of one surface without those of a short spelling where the dictionary has the surface itself,
 * 重り おもり, or a verb with the same form as the page writes it: 伝った is 伝う and not 伝わる.
 */
export function withoutShortRivals<Form extends UndoneForm>(
  forms: readonly Form[],
  isListed: (form: Form) => boolean,
): Form[] {
  const isShort = ({ word }: Form) => fullSpellings.has(word);
  if (!forms.some((form) => form.reasons.length > 0 && isShort(form))) return [...forms];
  if (forms.some((form) => form.reasons.length === 0 && (isShort(form) || isListed(form)))) {
    return forms.filter((form) => form.reasons.length === 0 || !isShort(form));
  }
  const taken = new Set(
    forms.filter((form) => !isShort(form) && isListed(form)).map(({ reasons }) => reasons.join()),
  );
  return forms.filter((form) => !isShort(form) || !taken.has(form.reasons.join()));
}
