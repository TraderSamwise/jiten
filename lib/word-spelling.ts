import { shouldHide } from "@/lib/tags";
import type { DictEntry } from "@/db/types";

/**
 * Words that the dictionary calls "usually written in kana" and that are written with kanji all the same. The index of
 * Tatoeba has each of them so more often than in kana, except 段ボール, which would be だんボール.
 */
const WRITTEN_WITH_KANJI: ReadonlySet<number> = new Set([
  1611030, // 何でも
  1188420, // 何とか
  1579080, // 頃
  1601260, // 馬鹿
  1319580, // 叱る
  1448930, // 当てはまる
  1603050, // 故郷 ふるさと
  1302070, // 参る
  1335230, // 従って
  1577670, // 眼鏡
  1177390, // 猿
  1253270, // 鯨
  1365330, // 親父
  1312880, // 雌
  1589190, // 雄
  1533340, // 綿
  1419930, // 段ボール
  1487970, // 紐
  2261500, // 伯母さん
  2059390, // 良ければ
  1640370, // 首になる
  2019390, // 当てにする
  2203080, // 当てにならない
  1911810, // 眼鏡をかける, as 眼鏡
  1188400, // 何でもない, as 何でも
  2839191, // 他にも, as 他
]);

/** What of an entry says how it is written. */
export type SpelledEntry = Pick<DictEntry, "id" | "kanji" | "kana" | "senses">;

export interface WordSpelling {
  /** How the word is written: ページ, 雨. */
  text: string;
  /** What stands beside it: the kanji of a word in kana, 頁, or the reading of one with kanji, あめ. */
  beside: string | null;
  /** Whether it is written in kana, though it may have kanji. */
  isKana: boolean;
}

/** A spelling of today, not じゃ無い, which is only searched for, nor an outdated one. */
const isCurrent = ({ tags }: { tags: string[] }) =>
  !shouldHide(tags) && !tags.some((tag) => tag === "oK" || tag === "ok");

/** Whether the first meaning of a word is usually written in kana: 為る is する. */
function isUsuallyInKana({ id, senses }: Pick<DictEntry, "id" | "senses">): boolean {
  return /\buk\b/.test(senses[0]?.misc ?? "") && !WRITTEN_WITH_KANJI.has(id);
}

/** ダントツ and イケメン, not だんトツ and いけめん, which come first. But はまる, though ハマる is the common one. */
function kanaInUse(kana: DictEntry["kana"], first: DictEntry["kana"][number]) {
  if (first.common) return first;
  const mixed = /[ぁ-ゖ].*[ァ-ヺ]|[ァ-ヺ].*[ぁ-ゖ]/;
  return kana.find((one) => one.common && isCurrent(one) && !mixed.test(one.text)) ?? first;
}

/** How a word is written where nothing on a page says it: in a list, on a card and in a game. */
export function spellingOf({ id, kanji, kana, senses }: SpelledEntry): WordSpelling {
  const kanjiText = kanji.find(isCurrent)?.text ?? null;
  const first = kana.find(isCurrent) ?? kana[0];
  if (first && kanjiText === null) return { text: first.text, beside: null, isKana: true };
  if (first && isUsuallyInKana({ id, senses }))
    return { text: kanaInUse(kana, first).text, beside: kanjiText, isKana: true };
  return { text: kanjiText ?? "", beside: first?.text ?? null, isKana: false };
}

/** The kanji spelling of a word, and null for one in kana: that has none on a card or in a game. */
export function kanjiSpellingOf(entry: SpelledEntry): string | null {
  const { text, isKana } = spellingOf(entry);
  return isKana ? null : text;
}
