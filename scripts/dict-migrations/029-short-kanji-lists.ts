import type { DictMigration } from "../migrate-dict";
import { readWordLevels, setKanjiListLevels } from "../lib/kanji-jlpt";

/**
 * No client migration goes with it: with an older dictionary the app shows the level by words.
 * It changes nothing but its own column, and does not depend on the word levels in the dictionary.
 */
const migration: DictMigration = {
  version: 29,
  description: "Give the kanji lists the usual sizes, by the levels of the old JLPT",
  async migrate(db) {
    setKanjiListLevels(db, readWordLevels());
  },
};

export default migration;
