import type { DictMigration } from "../migrate-dict";
import { readNounCounters, setNounCounters } from "../lib/noun-counters";

/** No client migration goes with it: with an older dictionary the app shows no such section. */
const migration: DictMigration = {
  version: 33,
  description: "Say which counters go with which nouns",
  async migrate(db) {
    setNounCounters(db, readNounCounters());
  },
};

export default migration;
