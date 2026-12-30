import type * as SQLite from "expo-sqlite";

/** What the course says of one kanji. */
export interface Frame {
  index: number;
  keyword: string | null;
  /** Null for the kanji that are in none of the 56 lessons. */
  lesson: number | null;
}

/** The kanji of the course, in its order. */
export type Frames = ReadonlyMap<string, Frame>;

/**
 * The course, for whoever has the flag `rtk`. `useDatabase()` gives it, or null, and nothing
 * else in the app says what the course has of a kanji.
 */
export interface Course {
  frames: Frames;
  /** With the primitives and the synonyms of the keywords. Null until it is there. */
  db: SQLite.SQLiteDatabase | null;
}

export async function loadFrames(dictDb: SQLite.SQLiteDatabase): Promise<Frames> {
  const rows = await dictDb.getAllAsync<Frame & { literal: string }>(
    `SELECT literal, heisig_index AS "index", heisig_keyword AS keyword, heisig_lesson AS lesson
     FROM kanji_characters WHERE heisig_index IS NOT NULL ORDER BY heisig_index`,
  );
  return new Map(rows.map(({ literal, ...frame }) => [literal, frame]));
}
