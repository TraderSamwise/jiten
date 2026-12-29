import * as path from "path";
import { emptyDictionaryOfCourse } from "../lib/build-course";
import { ASSETS_DIR } from "../lib/download";
import type { DictMigration } from "../migrate-dict";

/**
 * No client migration goes with it: the app reads the course from its own file, whatever an
 * older dictionary still has.
 */
const migration: DictMigration = {
  version: 28,
  description: "Leave the course to its own file (run `yarn build:course` first)",
  async migrate(db) {
    emptyDictionaryOfCourse(db, path.join(ASSETS_DIR, "dictionary-course.db"));
  },
};

export default migration;
