import Database from "better-sqlite3";
import { mkdtempSync, readFileSync, rmSync } from "fs";
import { tmpdir } from "os";
import * as path from "path";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  buildCourseFile,
  createEmptyCourseTables,
  emptyDictionaryOfCourse,
  emptyStrokesOfCourse,
} from "./lib/build-course";

let dir: string;
const at = (name: string) => path.join(dir, name);
const open = (name: string) => new Database(at(name));

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "build-course-"));
  const dict = open("dict.db");
  dict.exec(`
    CREATE TABLE kanji_characters (literal TEXT PRIMARY KEY, stroke_count INTEGER, meanings TEXT,
      heisig_index INTEGER, heisig_keyword TEXT, heisig_lesson INTEGER);
    CREATE INDEX idx_kc_heisig ON kanji_characters(heisig_index);
    INSERT INTO kanji_characters VALUES ('二', 2, '["two"]', 2, 'two', 1),
      ('一', 1, '["one"]', 1, 'one', 1), ('鰻', 22, '["eel"]', 2500, NULL, NULL),
      ('猫', 11, '["cat"]', NULL, NULL, NULL);
  `);
  dict.close();
  const strokes = open("strokes.db");
  strokes.exec(
    "CREATE TABLE kanji_strokes (literal TEXT); INSERT INTO kanji_strokes VALUES ('一')",
  );
  createEmptyCourseTables(strokes);
  strokes.exec(`
    CREATE INDEX idx_kp_literal ON kanji_primitives(literal);
    INSERT INTO kanji_primitives VALUES ('二', 0, '一', NULL, 'one', 0);
    INSERT INTO primitives VALUES (7, 'it''s', NULL, NULL, 3);
    INSERT INTO keyword_synonyms VALUES ('one', 'single'), ('one', 'unity');
  `);
  strokes.close();
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const build = () => buildCourseFile(at("dict.db"), at("strokes.db"), at("course.db"));

it("moves the course into its own file, and leaves empty columns and tables", () => {
  expect(build()).toEqual({ frames: 3, keywords: 2, lessons: 2, primitives: 1, synonyms: 2 });
  const course = open("course.db");
  expect(course.prepare("SELECT * FROM frames ORDER BY number").raw().all()).toEqual([
    ["一", 1, "one", 1],
    ["二", 2, "two", 1],
    ["鰻", 2500, null, null],
  ]);
  expect(course.prepare("SELECT keyword FROM primitives").pluck().all()).toEqual(["it's"]);
  expect(
    course.prepare("SELECT 1 FROM sqlite_master WHERE name = 'idx_kp_literal'").get(),
  ).toBeTruthy();
  course.close();

  const [dict, strokes] = [open("dict.db"), open("strokes.db")];
  emptyDictionaryOfCourse(dict, at("course.db"));
  expect(emptyStrokesOfCourse(strokes, at("course.db"))).toBe(true);
  expect(emptyStrokesOfCourse(strokes, at("course.db"))).toBe(false);
  // What earlier apps ask, which would fail without the columns.
  expect(
    dict
      .prepare(
        "SELECT literal FROM kanji_characters WHERE heisig_index IS NOT NULL OR heisig_keyword IS NOT NULL OR heisig_lesson = 1",
      )
      .all(),
  ).toEqual([]);
  expect(dict.prepare("SELECT COUNT(meanings) FROM kanji_characters").pluck().get()).toBe(4);
  for (const table of ["kanji_primitives", "primitives", "keyword_synonyms"])
    expect(strokes.prepare(`SELECT COUNT(*) FROM ${table}`).pluck().get()).toBe(0);
  expect(strokes.prepare("SELECT COUNT(*) FROM kanji_strokes").pluck().get()).toBe(1);
  // Again, as after a rebuild of the dictionary.
  emptyDictionaryOfCourse(dict, at("course.db"));
  dict.close();
  strokes.close();
  expect(build).toThrow("no course any more");
});

it("empties a dictionary as the full build makes it, which has no course", () => {
  build();
  const source = readFileSync(path.resolve(__dirname, "kanji/build-kanji-tables.ts"), "utf8");
  const [table] = source.match(/CREATE TABLE kanji_characters \([^;]*\);/)!;
  const dict = open("rebuilt.db");
  dict.exec(table);
  expect(() => emptyDictionaryOfCourse(dict, at("course.db"))).not.toThrow();
  dict.close();
});

it("empties nothing that the course file lacks", () => {
  const [dict, strokes] = [open("dict.db"), open("strokes.db")];
  expect(() => emptyDictionaryOfCourse(dict, at("course.db"))).toThrow();
  build();
  dict.exec("UPDATE kanji_characters SET heisig_keyword = 'pair' WHERE literal = '二'");
  strokes.exec("DELETE FROM keyword_synonyms WHERE synonym = 'unity'");
  expect(() => emptyDictionaryOfCourse(dict, at("course.db"))).toThrow("does not have");
  expect(() => emptyStrokesOfCourse(strokes, at("course.db"))).toThrow("keyword_synonyms");
  expect(dict.prepare("SELECT COUNT(heisig_index) FROM kanji_characters").pluck().get()).toBe(3);
  expect(strokes.prepare("SELECT COUNT(*) FROM primitives").pluck().get()).toBe(1);
  dict.close();
  strokes.close();
});
