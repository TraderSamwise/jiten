import type Database from "better-sqlite3";
import type { DictMigration } from "../migrate-dict";
import { setKanjiJlptLevels } from "../lib/kanji-jlpt";

const migration: DictMigration = {
  version: 18,
  description: "Derive kanji JLPT levels from word JLPT data",
  async migrate(db) {
    setKanjiJlptLevels(db);
  },
};

export default migration;
