import type { DictMigration } from "../migrate-dict";
import { setKanjiJlptLevels, setWordLevels } from "../lib/kanji-jlpt";

const migration: DictMigration = {
  version: 22,
  description: "Update JLPT levels from audited word list (2-step audit round)",
  async migrate(db) {
    setWordLevels(db);
    setKanjiJlptLevels(db);
  },
};

export default migration;
