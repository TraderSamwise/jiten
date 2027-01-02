/**
 * Makes assets/dictionary-course.db out of assets/dictionary.db and
 * assets/dictionary-strokes.db, empties the course's tables in the strokes database, and notes
 * both in the manifest. `yarn migrate:dict` then empties the dictionary's columns. With a course
 * file that is there already, as once that is published, it does the rest.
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

const manifest = JSON.parse(fs.readFileSync(MANIFEST, "utf-8"));
if (fs.existsSync(COURSE)) {
  console.log(`${COURSE} is there already. To change it, patch it and raise its version.`);
} else {
  console.log(buildCourseFile(at("dictionary.db"), STROKES, COURSE));
  manifest.course = undefined;
}
manifest.course ??= { version: COURSE_VERSION, sizeBytes: fs.statSync(COURSE).size };

const strokes = new Database(STROKES, { fileMustExist: true });
const hadCourse = emptyStrokesOfCourse(strokes, COURSE);
strokes.close();
const sizeBytes = fs.statSync(STROKES).size;
// The size tells of a run that broke off between the two.
if (hadCourse || manifest.strokes.sizeBytes !== sizeBytes)
  manifest.strokes = { ...manifest.strokes, version: manifest.strokes.version + 1, sizeBytes };
fs.writeFileSync(MANIFEST, JSON.stringify(manifest, null, 2));
console.log(`Manifest: course v${manifest.course.version}, strokes v${manifest.strokes.version}`);
