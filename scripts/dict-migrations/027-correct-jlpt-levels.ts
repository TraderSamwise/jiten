import type { DictMigration } from "../migrate-dict";
import { CORRECT_JLPT_LEVELS_SQL } from "../../db/jlpt-level-corrections";

const migration: DictMigration = {
  version: 27,
  description: "Correct the JLPT level of words that had the frequency of another reading",
  async migrate(db) {
    const changes = CORRECT_JLPT_LEVELS_SQL.map((sql) => db.prepare(sql).run().changes);
    console.log(`  ${changes.reduce((sum, n) => sum + n, 0)} levels set`);
  },
};

export default migration;
