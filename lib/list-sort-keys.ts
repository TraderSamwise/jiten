import type * as SQLite from "expo-sqlite";
import type { Frames } from "@/db/course";
import type { SortMode } from "@/stores/list-sort";

export type SortRow = { entry_id: number; kanji_literal: string | null };

// SQLite variable-limit safety; matches the 500 cap used elsewhere in db/search.ts.
const CHUNK = 500;

/** Above every `list_rank`. */
const AFTER_RANKED = 1_000_000;
/** Words come before kanji, whose ranks are of another scale. */
const BEFORE_KANJI = -2 * AFTER_RANKED;

async function chunkedIn<T>(
  db: SQLite.SQLiteDatabase,
  sql: (placeholders: string) => string,
  keys: (string | number)[],
): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < keys.length; i += CHUNK) {
    const batch = keys.slice(i, i + CHUNK);
    const placeholders = batch.map(() => "?").join(",");
    out.push(...(await db.getAllAsync<T>(sql(placeholders), batch)));
  }
  return out;
}

/** Re-sort list rows by a dict-derived key (dict tables can't join list_entries).
 *  Ascending "most relevant first" (low heisig/strokes/rank);
 *  rows with no value for the mode (e.g. a word under Heisig) sort last. Stable. */
export async function sortRowsByDictKey(
  dictDb: SQLite.SQLiteDatabase,
  rows: SortRow[],
  mode: SortMode,
  /** For "heisig". */
  frames?: Frames,
): Promise<SortRow[]> {
  if (mode !== "freq" && mode !== "heisig" && mode !== "strokes") return rows;

  const kanjiLiterals = rows
    .filter((r) => r.kanji_literal != null)
    .map((r) => r.kanji_literal as string);
  const wordIds = rows.filter((r) => r.kanji_literal == null).map((r) => r.entry_id);

  const kanjiVal = new Map<string, number>();
  const wordVal = new Map<number, number>();

  if (mode === "heisig") {
    for (const literal of kanjiLiterals) {
      const index = frames?.get(literal)?.index;
      if (index != null) kanjiVal.set(literal, index);
    }
  } else if (kanjiLiterals.length) {
    const krows = await chunkedIn<{
      literal: string;
      stroke_count: number;
      frequency_rank: number | null;
    }>(
      dictDb,
      (ph) =>
        `SELECT literal, stroke_count, frequency_rank FROM kanji_characters WHERE literal IN (${ph})`,
      kanjiLiterals,
    );
    for (const k of krows) {
      const v = mode === "strokes" ? k.stroke_count : k.frequency_rank;
      if (v != null) kanjiVal.set(k.literal, v);
    }
  }

  // By the place in the ready-made lists. Words that have none, or all with a dictionary before
  // version 31, come after those by priority + common*50, which mostly says how short they are.
  if (wordIds.length && mode === "freq") {
    const wrows = await chunkedIn<{
      id: number;
      priority: number;
      common: number;
      list_rank?: number | null;
    }>(dictDb, (ph) => `SELECT * FROM entries WHERE id IN (${ph})`, wordIds);
    for (const w of wrows) {
      const place = w.list_rank ?? AFTER_RANKED - (w.priority + w.common * 50);
      wordVal.set(w.id, BEFORE_KANJI + place);
    }
  }

  const MISSING = Number.POSITIVE_INFINITY;
  const valueOf = (r: SortRow): number => {
    const v = r.kanji_literal != null ? kanjiVal.get(r.kanji_literal) : wordVal.get(r.entry_id);
    return v ?? MISSING;
  };

  return rows
    .map((r, i) => ({ r, i, v: valueOf(r) }))
    .sort((a, b) => a.v - b.v || a.i - b.i)
    .map((x) => x.r);
}
