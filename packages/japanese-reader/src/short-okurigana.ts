import { isKanji } from "@tradersamwise/jiten-reader-core";

/**
 * Words that older books write with a kana less than any spelling the dictionary has: 始る for 始まる.
 * Each is one that was seen so, or a common word, and was read in its sentences. A rule for all words
 * would make 薄れ a form of 薄まる. See docs/reader-lookup-decisions.md.
 */
const FULL_SPELLINGS = [
  "始まる 加わる 改まる 隔たる 教わる 群がる 繋がる 固まる 刺さる 停まる 授かる 助かる 閉まる 締まる 転がる 伝わる",
  "抜かる 掴まる 摑まる 預かる 埋まる 静まる 鎮まる 拡がる 塞がる 雑じる 儲かる 叢がる 暖まる",
  "覚ます 醒ます 慣らす 馴らす 及ぼす 減らす 散らす 照らす 澄ます 晴らす 霽らす 動かす 悩ます 費やす 飛ばす 聞かす 閉ざす",
  "満たす 充たす 明かす 鳴らす 励ます 墜とす 延ばす 殖やす 漏らす 洩らす 惑わす 溶かす 融かす 熔かす 鎔かす",
  "憐れむ 憫れむ 愍れむ 怪しむ 危ぶむ 苦しむ 惜しむ 吝しむ 悲しむ 哀しむ 膨らむ 脹らむ",
  "確かめる 慥かめる 傷つける 浮かれる 埋もれる 浴びせる 圧さえる 掴まえる 囚われる",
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
  // The short spelling is another word as well, たかる, ゆかしい, うつる, おもる, しさる and のす. That one comes second.
  "集まる 懐かしい 染まる 重なる 退がる 伸ばす",
].flatMap((words) => words.split(" "));

/** 始る of 始まる: the kana straight behind the last kanji is the one left out. */
const shortened = (full: string) => full.replace(/[ぁ-ん]([ぁ-ん]+)$/, "$1");

const fullSpellings = new Map(FULL_SPELLINGS.map((full) => [shortened(full), full]));

/** 始まる for 始る, or null where a word has no short spelling that is known. */
export function fullSpelling(word: string): string | null {
  return fullSpellings.get(word) ?? null;
}

/** 動す, which 旋動す is no form of: a verb of one kanji in す. */
export function isShortVerbInSu(word: string): boolean {
  return word.length === 2 && word.endsWith("す") && fullSpellings.has(word);
}

/** Whether what looks like a short verb in す is a noun with する: 旋動した, or 減する with its る cut off. */
export function isNounWithSuru(word: string, before: string, after: string): boolean {
  if (!isShortVerbInSu(word)) return false;
  return isKanji([...before].at(-1) ?? "") || /^[るれ]/.test(after);
}

interface UndoneForm {
  word: string;
  reasons: readonly string[];
}

/**
 * `forms` without those of a short spelling where a verb that the dictionary has as the page writes it
 * has the same form: 伝った is 伝う and not 伝わる, and 集って is 集う.
 */
export function withoutShortRivals<Form extends UndoneForm>(
  forms: readonly Form[],
  isVerb: (form: Form) => boolean,
): Form[] {
  const isShort = ({ word }: Form) => fullSpellings.has(word);
  if (!forms.some((form) => form.reasons.length > 0 && isShort(form))) return [...forms];
  const taken = new Set(
    forms.filter((form) => !isShort(form) && isVerb(form)).map(({ reasons }) => reasons.join()),
  );
  return forms.filter((form) => !isShort(form) || !taken.has(form.reasons.join()));
}
