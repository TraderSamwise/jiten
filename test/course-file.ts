import Database from "better-sqlite3";
import { existsSync } from "fs";
import type { Frame, Frames } from "@/db/course";
import { DICT_DB_PATH } from "./dictionary-db";

/**
 * The course file, `yarn build:course`, which a fresh checkout and CI do not have. See
 * `dictionary-db.ts` for what tests do then.
 */
export const COURSE_DB_PATH = DICT_DB_PATH.replace("dictionary.db", "dictionary-course.db");
export const hasCourseDb = existsSync(COURSE_DB_PATH);

/** A course of these kanji, five to a lesson unless they are all to be in one. */
export const courseOf = (literals: string[], perLesson = Infinity): Frames =>
  new Map(
    literals.map((literal, i): [string, Frame] => [
      literal,
      {
        index: i + 1,
        keyword: null,
        lesson: perLesson === Infinity ? 1 : Math.floor(i / perLesson) + 1,
      },
    ]),
  );

/** The tables of the course file, empty. */
export function createCourseTables(db: Database.Database) {
  db.exec(`
    CREATE TABLE frames (literal TEXT PRIMARY KEY, number INTEGER NOT NULL, keyword TEXT,
      lesson INTEGER);
    CREATE TABLE kanji_primitives (literal TEXT NOT NULL, position INTEGER NOT NULL, glyph TEXT,
      primitive_id INTEGER, keyword TEXT, is_primitive INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE primitives (id INTEGER PRIMARY KEY, keyword TEXT, display_glyph TEXT,
      real_glyph TEXT, strokes INTEGER);
    CREATE TABLE keyword_synonyms (keyword TEXT NOT NULL, synonym TEXT NOT NULL);
  `);
}
