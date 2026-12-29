import type { DictMigration } from "../migrate-dict";
import { CORRECT_STROKE_COUNTS_SQL } from "../../db/stroke-count-corrections";

const migration: DictMigration = {
  version: 26,
  description: "Correct the stroke count of 45 kanji",
  async migrate(db) {
    const { changes } = db.prepare(CORRECT_STROKE_COUNTS_SQL).run();
    console.log(`  ${changes} stroke counts set`);
  },
};

export default migration;
