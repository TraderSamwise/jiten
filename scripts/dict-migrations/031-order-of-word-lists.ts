import { setListRanks } from "../lib/word-order";
import type { DictMigration } from "../migrate-dict";

/**
 * No client migration goes with it: with an older dictionary the app orders the lists as before.
 * It changes nothing but its own column, by the levels of `data/jlpt-words.csv`, which step 30 gives the words.
 */
const migration: DictMigration = {
  version: 31,
  description: "Begin the word lists with the most common words",
  async migrate(db) {
    setListRanks(db);
  },
};

export default migration;
