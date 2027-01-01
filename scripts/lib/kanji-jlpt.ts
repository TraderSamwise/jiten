import type Database from "better-sqlite3";
import * as fs from "fs";
import * as path from "path";
import { parseCsvLine } from "./jlpt";

const kanjiIn = (text: string) => new Set(text.match(/[\u4e00-\u9fff]/g));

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
    for (const literal of kanjiIn(text)) {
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

/** The levels of the test before 2010, of KANJIDIC. Its level 2 became N3 and N2. */
const LEVEL_OF_OLD: Record<number, number> = { 4: 5, 3: 4, 1: 1 };
/** In so many words of N5 to N3 a kanji of the old level 2 is N3. */
const WORDS_FOR_N3 = 4;

/** The level of each word in `data/jlpt-words.csv`, by its id. */
export function readWordLevels(): Map<number, number> {
  const list = fs.readFileSync(path.resolve(__dirname, "../../data/jlpt-words.csv"), "utf-8");
  const rows = list.trim().split("\n").slice(1).map(parseCsvLine);
  return new Map(rows.map(([id, , , level]) => [Number(id), Number(level)]));
}

/** Gives the words of `data/jlpt-words.csv` the level they have there, all others none. */
export function setWordLevels(db: Database.Database): void {
  const update = db.prepare("UPDATE entries SET jlpt_level = ? WHERE id = ?");
  let count = 0;
  db.transaction(() => {
    db.exec("UPDATE entries SET jlpt_level = NULL");
    for (const [id, level] of readWordLevels()) count += update.run(level, id).changes;
  })();
  console.log(`  ${count} words have the level of the list`);
}

/**
 * Gives each jouyou kanji the level by which the lists of kanji and the badges go, in a column
 * of its own. By `jlpt_level`, the easiest word, N5 is four to six times the usual size. Which of the old
 * level 2 are N3, and the level of those that had none, is told by the words of the list.
 */
export function setKanjiListLevels(
  db: Database.Database,
  wordLevels: ReadonlyMap<number, number>,
): void {
  const words = db
    .prepare(
      `SELECT k.text, k.entry_id FROM kanji k JOIN entries e ON e.id = k.entry_id
       WHERE k.common AND e.common`,
    )
    .raw()
    .all() as [string, number][];
  const inN5 = new Set<string>();
  const upToN3 = new Map<string, Set<number>>();
  for (const [text, id] of words) {
    const level = wordLevels.get(id) ?? 0;
    if (level < 3) continue;
    for (const literal of kanjiIn(text)) {
      if (level === 5) inN5.add(literal);
      upToN3.set(literal, (upToN3.get(literal) ?? new Set()).add(id));
    }
  }
  const byWords = (literal: string, old: number | null) => {
    const count = upToN3.get(literal)?.size ?? 0;
    if (inN5.has(literal) || count >= WORDS_FOR_N3) return 3;
    return old === 2 || count > 0 ? 2 : 1;
  };

  const columns = db.pragma("table_info(kanji_characters)") as { name: string }[];
  if (!columns.some(({ name }) => name === "jlpt_list_level"))
    db.exec("ALTER TABLE kanji_characters ADD COLUMN jlpt_list_level INTEGER");
  const jouyou = db
    .prepare("SELECT literal, jlpt_old FROM kanji_characters WHERE grade BETWEEN 1 AND 8")
    .raw()
    .all() as [string, number | null][];
  const update = db.prepare("UPDATE kanji_characters SET jlpt_list_level = ? WHERE literal = ?");
  const sizes = [0, 0, 0, 0, 0];
  db.transaction(() => {
    for (const [literal, old] of jouyou) {
      const level = LEVEL_OF_OLD[old ?? 0] ?? byWords(literal, old);
      update.run(level, literal);
      sizes[5 - level] += 1;
    }
  })();
  console.log(`  Kanji in the lists of N5 to N1: ${sizes.join(", ")}`);
}
