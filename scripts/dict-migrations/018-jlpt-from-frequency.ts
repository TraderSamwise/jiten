import type Database from "better-sqlite3";
import * as fs from "fs";
import * as path from "path";
import type { DictMigration } from "../migrate-dict";
import { setKanjiJlptLevels } from "../lib/kanji-jlpt";

const CSV_PATH = path.resolve(__dirname, "../../data/jlpt-words.csv");

const migration: DictMigration = {
  version: 19,
  description: "Replace JLPT word levels from frequency-based list, re-derive kanji levels",
  async migrate(db) {
    // --- Part 1: Update entries.jlpt_level from CSV ---

    const csv = fs.readFileSync(CSV_PATH, "utf-8");
    const lines = csv.trim().split("\n").slice(1); // skip header

    // Clear all existing JLPT levels first (we're replacing, not patching)
    db.exec("UPDATE entries SET jlpt_level = NULL");

    const updateEntry = db.prepare("UPDATE entries SET jlpt_level = ? WHERE id = ?");
    const applyEntries = db.transaction(() => {
      let updated = 0;
      for (const line of lines) {
        // CSV: jmdict_id,kanji,reading,jlpt_level,frequency_rank,source
        const firstComma = line.indexOf(",");
        const id = parseInt(line.slice(0, firstComma), 10);
        // Parse jlpt_level — need to handle quoted kanji/reading so count from end.
        // jlpt_level is 3rd-from-last (before frequency_rank and source).
        const parts = line.split(",");
        const jlptLevel = parseInt(parts[parts.length - 3], 10);
        if (isNaN(id) || isNaN(jlptLevel)) continue;
        const result = updateEntry.run(jlptLevel, id);
        if (result.changes > 0) updated++;
      }
      return updated;
    });

    const entryCount = applyEntries();
    console.log(`  ${entryCount} entries updated with frequency-based JLPT levels`);

    // --- Part 2: Re-derive kanji JLPT levels ---

    setKanjiJlptLevels(db);
  },
};

export default migration;
