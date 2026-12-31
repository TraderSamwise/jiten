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
]);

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

/** How a word is written where nothing on a page says it: in a list and on a card. */
export function spellingOf(
  entry: Pick<DictEntry, "id" | "kanji" | "kana" | "senses">,
): WordSpelling {
  const kanji = entry.kanji.find(isCurrent)?.text ?? null;
  const kana = (entry.kana.find(isCurrent) ?? entry.kana[0])?.text ?? null;
  if (kana !== null && (kanji === null || isUsuallyInKana(entry)))
    return { text: kana, beside: kanji, isKana: true };
  return { text: kanji ?? "", beside: kana, isKana: false };
}
