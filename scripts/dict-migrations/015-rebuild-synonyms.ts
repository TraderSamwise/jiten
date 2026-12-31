import type { DictMigration } from "../migrate-dict";

const migration: DictMigration = {
  version: 15,
  description: "Rebuild synonyms table from WordNet (no longer: 16 drops it)",
  async migrate() {
    // It took a quarter of an hour, and no dictionary kept the table: step 16 drops it.
  },
};

export default migration;
