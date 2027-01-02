import { isKanji } from "../../packages/japanese-reader-core/src/japanese-text";
import type { DictMigration } from "../migrate-dict";

/**
 * 34 is kept for the way back from 33. No client migration goes with this one: the app passes over
 * such signs itself.
 */
const migration: DictMigration = {
  version: 35,
  description: "Keep only kanji among the similar kanji",
  async migrate(db) {
    db.function("is_kanji", { deterministic: true }, (sign) => Number(isKanji(sign as string)));
    db.exec("DELETE FROM kanji_similarity WHERE NOT is_kanji(literal) OR NOT is_kanji(similar)");
  },
};

export default migration;
