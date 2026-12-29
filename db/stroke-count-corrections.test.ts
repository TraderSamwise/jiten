import { afterEach, beforeEach, describe, expect, it } from "vitest";
import Database from "better-sqlite3";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import type { SQLiteDatabase } from "expo-sqlite";
import migration from "../scripts/dict-migrations/026-correct-stroke-counts";
import { parseKanjidic } from "../scripts/kanji/parse-kanjidic";
import { runClientDictMigrations } from "./dict-client-migrations";
import { DICT_VERSION } from "./dict-version";
import { STROKE_COUNT_CORRECTIONS } from "./stroke-count-corrections";

/** 飴 is right as it is, though its diagram has 14. */
const BEFORE = { 謎: 16, 牙: 5, 厩: 12, 祓: 9, 飴: 13 };
const AFTER = { 謎: 17, 牙: 4, 厩: 14, 祓: 10, 飴: 13 };

describe("the corrected stroke counts", () => {
  it("cover the 84 kanji", () => {
    expect(STROKE_COUNT_CORRECTIONS.size).toBe(84);
  });

  it("reach a dictionary built from KANJIDIC", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kanjidic-"));
    const file = path.join(dir, "kanjidic2-en.json");
    const characters = Object.entries(BEFORE).map(([literal, count]) => ({
      literal,
      codepoints: [],
      radicals: [],
      misc: { strokeCounts: [count] },
      dictionaryReferences: [],
    }));
    fs.writeFileSync(file, JSON.stringify({ characters }));
    try {
      const counts = [...parseKanjidic(file)].map(([literal, kanji]) => [
        literal,
        kanji.strokeCount,
      ]);
      expect(Object.fromEntries(counts)).toEqual(AFTER);
    } finally {
      fs.rmSync(dir, { recursive: true });
    }
  });

  describe("in a dictionary that is already built", () => {
    let raw: Database.Database;

    beforeEach(() => {
      raw = new Database(":memory:");
      raw.exec(`
        CREATE TABLE dict_meta (key TEXT PRIMARY KEY, value TEXT);
        INSERT INTO dict_meta VALUES ('version', '25');
        CREATE TABLE kanji_characters (literal TEXT PRIMARY KEY, stroke_count INTEGER NOT NULL);
      `);
      const insert = raw.prepare("INSERT INTO kanji_characters VALUES (?, ?)");
      for (const row of Object.entries(BEFORE)) insert.run(...row);
    });

    afterEach(() => raw.close());

    const counts = () =>
      Object.fromEntries(
        raw.prepare("SELECT literal, stroke_count FROM kanji_characters").raw().all() as [
          string,
          number,
        ][],
      );

    it("are set before it is published", async () => {
      expect(migration.version).toBeLessThanOrEqual(DICT_VERSION);
      await migration.migrate(raw);
      expect(counts()).toEqual(AFTER);
    });

    it("are set on a phone", async () => {
      const db = {
        execAsync: async (sql: string) => void raw.exec(sql),
        getFirstAsync: async (sql: string) => raw.prepare(sql).get() ?? null,
      } as unknown as SQLiteDatabase;
      expect(await runClientDictMigrations(db, 25, DICT_VERSION)).toBe(DICT_VERSION);
      expect(counts()).toEqual(AFTER);
    });
  });
});
