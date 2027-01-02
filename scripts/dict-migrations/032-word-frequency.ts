import type { DictMigration } from "../migrate-dict";
import { readWordFrequencies, setWordFrequencies } from "../lib/word-frequency";

/** No client migration goes with it: with an older dictionary the app goes by the JLPT level. */
const migration: DictMigration = {
  version: 32,
  description: "Give the words with a JLPT level a frequency of their own",
  async migrate(db) {
    setWordFrequencies(db, readWordFrequencies());
  },
};

export default migration;
