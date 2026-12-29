/**
 * What the `kanji_radicals` table means. Its rows are KRADFILE's, which writes a whole kanji
 * for a part that JIS X 0208 has no character for: 海 has 汁 in it for 氵.
 */

/**
 * The complete list, from the header of KRADFILE (https://www.edrdg.org/krad/kradinf.html).
 * The parts are the header's, as unified ideographs where there are some (氵 for U+2EA1).
 * Its ⻏ and ⻖ are both 阝: Japanese fonts draw them alike.
 */
const PART_OF_STAND_IN: Readonly<Record<string, string>> = {
  化: "亻",
  个: "𠆢",
  并: "丷",
  刈: "刂",
  込: "辶",
  尚: "⺌",
  忙: "忄",
  扎: "扌",
  汁: "氵",
  犯: "犭",
  艾: "艹",
  邦: "阝",
  阡: "阝",
  老: "耂",
  杰: "灬",
  礼: "礻",
  疔: "疒",
  禹: "禸",
  初: "衤",
  買: "罒",
  滴: "啇",
  乞: "𠂉",
};

/**
 * Kanji whose rows have a stand-in that is really in them, which KRADFILE does not mark: 花 has
 * 化, 休 only 亻. From the CJKVI ideographic description sequences; docs/ARCHITECTURE.md
 * ("Kanji search") says what a second source confirms and which cases are open to doubt.
 */
const WHOLE_IN: Readonly<Record<string, string>> = {
  化: "花貨靴椛囮埖硴糀訛錵吪炛誮",
  并: "併瓶餅屏剏垪絣胼迸駢拼摒栟缾聠荓蓱賆跰鉼骿鮩",
  刈: "苅",
  尚: "敞廠厰幤淌倘僘徜惝氅趟躺鋿",
  艾: "哎",
  邦: "帮梆綁",
  老: "姥鰭咾嗜耄耆耋蓍蛯佬搘栳耈荖螧銠鬐鮱",
  禹: "属嘱齲偊瑀竬踽鄅",
  買: "賣蕒",
  乞: "乾吃屹訖迄",
};

/** The parts of a kanji whose rows have these characters. */
export function partsFromRows(literal: string, stored: string[]): string[] {
  const parts = stored.flatMap((radical) => {
    const part = PART_OF_STAND_IN[radical] ?? radical;
    return WHOLE_IN[radical]?.includes(literal) ? [part, radical] : [part];
  });
  return [...new Set(parts)];
}

/** Every part in the table, given every character in its rows. */
export function allParts(stored: string[]): string[] {
  return [...new Set(stored.map((radical) => PART_OF_STAND_IN[radical] ?? radical))].sort();
}

/** SQL for the kanji `column` having a part. */
export function hasPart(column: string, part: string): { sql: string; params: string[] } {
  const literals = [...(WHOLE_IN[part] ?? "")];
  if (part in PART_OF_STAND_IN) {
    return { sql: `${column} IN (${literals.map(() => "?").join(", ")})`, params: literals };
  }
  const standIns = Object.keys(PART_OF_STAND_IN).filter((k) => PART_OF_STAND_IN[k] === part);
  const stored = [part, ...standIns];
  return {
    sql: `${column} IN (SELECT literal FROM kanji_radicals
      WHERE radical IN (${stored.map(() => "?").join(", ")}))`,
    params: stored,
  };
}
