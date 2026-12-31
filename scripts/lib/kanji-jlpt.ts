import type Database from "better-sqlite3";

/** For a jouyou kanji that no common spelling has: by its rank among the 2,500 of newspapers. */
function levelByFrequency(rank: number | null): number {
  if (rank !== null && rank <= 1000) return 3;
  return rank !== null && rank <= 1500 ? 2 : 1;
}

/**
 * Gives each jouyou kanji the easiest level of the common words it is in, and the others none.
 * Only spellings that JMdict marks as common count: 西班牙語 is スペイン語, and made 牙 N5.
 */
export function setKanjiJlptLevels(db: Database.Database): void {
  const words = db
    .prepare(
      `SELECT k.text, e.jlpt_level FROM kanji k JOIN entries e ON e.id = k.entry_id
       WHERE k.common AND e.common AND e.jlpt_level IS NOT NULL`,
    )
    .raw()
    .all() as [string, number][];
  const easiest = new Map<string, number>();
  for (const [text, level] of words) {
    for (const literal of text.match(/[\u4e00-\u9fff]/g) ?? []) {
      easiest.set(literal, Math.max(easiest.get(literal) ?? 0, level));
    }
  }

  const jouyou = db
    .prepare("SELECT literal, frequency_rank FROM kanji_characters WHERE grade BETWEEN 1 AND 8")
    .raw()
    .all() as [string, number | null][];
  const byFrequency = jouyou.filter(([literal]) => !easiest.has(literal)).map(([c]) => c);
  const update = db.prepare("UPDATE kanji_characters SET jlpt_level = ? WHERE literal = ?");
  db.transaction(() => {
    db.exec("UPDATE kanji_characters SET jlpt_level = NULL");
    for (const [literal, rank] of jouyou) {
      update.run(easiest.get(literal) ?? levelByFrequency(rank), literal);
    }
  })();
  console.log(`  ${jouyou.length} jouyou kanji have the level of their easiest common word`);
  console.log(
    `  ${byFrequency.length} of them by frequency, for want of one: ${byFrequency.join("")}`,
  );
}
