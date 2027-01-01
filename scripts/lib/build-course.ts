/**
 * Moves the course out of the dictionary and the strokes database into a file of its own,
 * dictionary-course.db: the number, keyword and lesson of each kanji, its primitives, and the
 * synonyms of the keywords.
 *
 * What it leaves behind are the columns and the tables, empty: apps from before the course had
 * its own file still ask for them, and fail without.
 */
import Database from "better-sqlite3";
import * as fs from "fs";

export const COURSE_VERSION = 1;
const STROKES_TABLES = ["kanji_primitives", "primitives", "keyword_synonyms"];

export interface CourseCounts {
  frames: number;
  keywords: number;
  lessons: number;
  primitives: number;
  synonyms: number;
}

const has = (db: Database.Database, table: string) =>
  db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) != null;

const rowsOf = (db: Database.Database, sql: string) => JSON.stringify(db.prepare(sql).raw().all());

const OLD_FRAMES = `SELECT literal, heisig_index, heisig_keyword, heisig_lesson
  FROM kanji_characters WHERE heisig_index IS NOT NULL ORDER BY heisig_index, literal`;
const NEW_FRAMES = "SELECT literal, number, keyword, lesson FROM frames ORDER BY number, literal";

/** Throws unless the file has every row of the two it is made from. They stay as they are. */
export function buildCourseFile(
  dictPath: string,
  strokesPath: string,
  coursePath: string,
): CourseCounts {
  const dict = new Database(dictPath, { readonly: true });
  const strokes = new Database(strokesPath, { readonly: true });
  const pending = `${coursePath}.new`;
  fs.rmSync(pending, { force: true });
  const course = new Database(pending);
  let counts: CourseCounts;
  try {
    course.exec(`
      CREATE TABLE frames (
        literal TEXT PRIMARY KEY,
        number INTEGER NOT NULL,
        keyword TEXT,
        lesson INTEGER
      );
      CREATE TABLE course_meta (key TEXT PRIMARY KEY, value TEXT);
      INSERT INTO course_meta VALUES ('version', '${COURSE_VERSION}');
    `);
    const frames = dict.prepare(OLD_FRAMES).raw().all() as unknown[][];
    if (frames.length === 0) throw new Error("The dictionary has no course any more.");
    const insert = course.prepare("INSERT INTO frames VALUES (?, ?, ?, ?)");
    course.transaction(() => frames.forEach((frame) => insert.run(...frame)))();

    for (const table of STROKES_TABLES) {
      const schema = strokes
        .prepare("SELECT sql FROM sqlite_master WHERE tbl_name = ? AND sql IS NOT NULL")
        .all(table) as { sql: string }[];
      if (schema.length === 0) throw new Error(`The strokes database has no ${table}.`);
      for (const { sql } of schema) course.exec(sql);
      const rows = strokes
        .prepare(`SELECT * FROM ${table} ORDER BY rowid`)
        .raw()
        .all() as unknown[][];
      if (rows.length === 0) throw new Error(`The strokes database has no ${table} any more.`);
      const add = course.prepare(
        `INSERT INTO ${table} VALUES (${rows[0].map(() => "?").join(", ")})`,
      );
      course.transaction(() => rows.forEach((row) => add.run(...row)))();
      const all = `SELECT * FROM ${table} ORDER BY rowid`;
      if (rowsOf(course, all) !== rowsOf(strokes, all)) throw new Error(`${table} differs.`);
    }
    if (rowsOf(course, NEW_FRAMES) !== rowsOf(dict, OLD_FRAMES)) throw new Error("frames differ.");
    course.exec("VACUUM");

    const count = (sql: string) => course.prepare(`SELECT ${sql}`).pluck().get() as number;
    counts = {
      frames: count("COUNT(*) FROM frames"),
      keywords: count("COUNT(keyword) FROM frames"),
      lessons: count("COUNT(lesson) FROM frames"),
      primitives: count("COUNT(*) FROM kanji_primitives"),
      synonyms: count("COUNT(*) FROM keyword_synonyms"),
    };
  } finally {
    course.close();
    dict.close();
    strokes.close();
  }
  fs.renameSync(pending, coursePath);
  return counts;
}

/** What apps from before the course file ask of the strokes database. */
export function createEmptyCourseTables(strokes: Database.Database): void {
  strokes.exec(`
    CREATE TABLE kanji_primitives (literal TEXT NOT NULL, position INTEGER NOT NULL, glyph TEXT,
      primitive_id INTEGER, keyword TEXT, is_primitive INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE primitives (id INTEGER PRIMARY KEY, keyword TEXT, display_glyph TEXT,
      real_glyph TEXT, strokes INTEGER);
    CREATE TABLE keyword_synonyms (keyword TEXT NOT NULL, synonym TEXT NOT NULL);
  `);
}

/** Refuses if the course file lacks anything of it. */
export function emptyDictionaryOfCourse(dict: Database.Database, coursePath: string): void {
  const course = new Database(coursePath, { readonly: true, fileMustExist: true });
  try {
    const left = rowsOf(dict, OLD_FRAMES);
    if (left !== "[]" && left !== rowsOf(course, NEW_FRAMES))
      throw new Error("The course file does not have what the dictionary has of the course.");
  } finally {
    course.close();
  }
  dict.exec(`
    DROP INDEX IF EXISTS idx_kc_heisig;
    DROP INDEX IF EXISTS idx_kc_heisig_lesson;
    DROP INDEX IF EXISTS idx_kc_heisig_keyword;
    UPDATE kanji_characters SET heisig_index = NULL, heisig_keyword = NULL, heisig_lesson = NULL;
  `);
}

/** Refuses if the course file lacks anything of it. False if there was nothing of it. */
export function emptyStrokesOfCourse(strokes: Database.Database, coursePath: string): boolean {
  let hadCourse = false;
  const course = new Database(coursePath, { readonly: true, fileMustExist: true });
  try {
    for (const table of STROKES_TABLES.filter((table) => has(strokes, table))) {
      const all = `SELECT * FROM ${table} ORDER BY rowid`;
      const left = rowsOf(strokes, all);
      if (left === "[]") continue;
      hadCourse = true;
      if (left !== rowsOf(course, all))
        throw new Error(`The course file does not have ${table} as the strokes database has it.`);
    }
  } finally {
    course.close();
  }
  if (!hadCourse) return false;
  for (const table of STROKES_TABLES) if (has(strokes, table)) strokes.exec(`DELETE FROM ${table}`);
  strokes.exec("VACUUM");
  return true;
}
