/**
 * The jouyou and jinmeiyou kanji whose first count in KANJIDIC is not the one of the form
 * that Japanese fonts and the stroke order diagram show. 謎, for one, is counted with a
 * single dot on 辶.
 *
 * Each count here is both the total (総画数) of that form in the MJ character table
 * (MJ文字情報一覧表 00602) and the number of strokes in the KanjiVG diagram. The diagrams
 * alone will not do: some draw a rarer form, such as 飴 with 14 strokes in place of 13.
 */
export const STROKE_COUNT_CORRECTIONS: ReadonlyMap<string, number> = new Map([
  ["僅", 13],
  ["牙", 4],
  ["葛", 12],
  ["謎", 17],
  ["賭", 16],
  ["遜", 14],
  ["遡", 14],
  ["餅", 15],
  ["餌", 15],
  ["倦", 10],
  ["儲", 18],
  ["兎", 7],
  ["厩", 14],
  ["噌", 15],
  ["堵", 12],
  ["娩", 10],
  ["晦", 11],
  ["榊", 14],
  ["槌", 14],
  ["樋", 15],
  ["櫛", 19],
  ["歎", 15],
  ["漣", 14],
  ["瀕", 19],
  ["灘", 22],
  ["煉", 13],
  ["祁", 8],
  ["祇", 9],
  ["禰", 19],
  ["禱", 19],
  ["穿", 9],
  ["笈", 10],
  ["繡", 19],
  ["蓬", 14],
  ["襖", 18],
  ["辻", 6],
  ["辿", 7],
  ["迂", 7],
  ["迄", 7],
  ["迦", 9],
  ["逗", 11],
  ["這", 11],
  ["逢", 11],
  ["遁", 13],
  ["搜", 12],
]);

const literals = [...STROKE_COUNT_CORRECTIONS.keys()].map((literal) => `'${literal}'`).join(", ");
const cases = [...STROKE_COUNT_CORRECTIONS]
  .map(([literal, count]) => `WHEN '${literal}' THEN ${count}`)
  .join(" ");

/** The same for a dictionary that is already built. */
export const CORRECT_STROKE_COUNTS_SQL = `UPDATE kanji_characters SET stroke_count = CASE literal ${cases} END WHERE literal IN (${literals})`;
