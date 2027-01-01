import type { DictMigration } from "../migrate-dict";
import { setKanjiJlptLevels, setWordLevels } from "../lib/kanji-jlpt";

/**
 * The list was read again since 22: a word has no basic level for its frequency alone. No client
 * migration goes with it. Before the steps that order words, as those go by the level.
 */
const migration: DictMigration = {
  version: 30,
  description: "Take the JLPT levels of the corrected list, for words and their kanji",
  async migrate(db) {
    setWordLevels(db);
    setKanjiJlptLevels(db);
  },
};

export default migration;
