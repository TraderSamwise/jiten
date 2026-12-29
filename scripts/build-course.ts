/**
 * Makes assets/dictionary-course.db out of assets/dictionary.db and
 * assets/dictionary-strokes.db, empties the course's tables in the strokes database, and notes
 * both in the manifest. Once. `yarn migrate:dict` then empties the dictionary's columns.
 *
 * Usage: yarn build:course
 */
import Database from "better-sqlite3";
import * as fs from "fs";
import * as path from "path";
import { buildCourseFile, COURSE_VERSION, emptyStrokesOfCourse } from "./lib/build-course";

const ASSETS = path.join(__dirname, "..", "assets");
const at = (file: string) => path.join(ASSETS, file);
const COURSE = at("dictionary-course.db");
const STROKES = at("dictionary-strokes.db");
const MANIFEST = at("dict-manifest.json");

if (fs.existsSync(COURSE)) {
  console.error(`${COURSE} is there already. Patch it, and raise its version in the manifest.`);
  process.exit(1);
}

const manifest = JSON.parse(fs.readFileSync(MANIFEST, "utf-8"));
console.log(buildCourseFile(at("dictionary.db"), STROKES, COURSE));

const strokes = new Database(STROKES);
emptyStrokesOfCourse(strokes, COURSE);
strokes.close();

manifest.course = { version: COURSE_VERSION, sizeBytes: fs.statSync(COURSE).size };
manifest.strokes = {
  ...manifest.strokes,
  version: manifest.strokes.version + 1,
  sizeBytes: fs.statSync(STROKES).size,
};
fs.writeFileSync(MANIFEST, JSON.stringify(manifest, null, 2));
console.log(`Manifest: course v${COURSE_VERSION}, strokes v${manifest.strokes.version}`);
