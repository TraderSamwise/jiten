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
  /** The file of the course, also with the primitives and the synonyms of the keywords. */
  db: SQLite.SQLiteDatabase;
}

export async function loadFrames(courseDb: SQLite.SQLiteDatabase): Promise<Frames> {
  const rows = await courseDb.getAllAsync<Frame & { literal: string }>(
    `SELECT literal, number AS "index", keyword, lesson FROM frames ORDER BY number`,
  );
  return new Map(rows.map(({ literal, ...frame }) => [literal, frame]));
}
