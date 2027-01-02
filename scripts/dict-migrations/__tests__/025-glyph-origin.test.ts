import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fetchGlyphOrigins } from "../../kanji/fetch-glyph-origin";
import migration from "../025-glyph-origin";

vi.mock("../../kanji/fetch-glyph-origin", () => ({ fetchGlyphOrigins: vi.fn() }));

describe("the origins of kanji", () => {
  let db: Database.Database;

  beforeEach(() => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.mocked(fetchGlyphOrigins)
      .mockReset()
      .mockResolvedValue(new Map([["一", "Ideogram"]]));
    db = new Database(":memory:");
    db.exec(`CREATE TABLE kanji_characters (literal TEXT PRIMARY KEY, heisig_index INTEGER,
      heisig_keyword TEXT, heisig_lesson INTEGER)`);
  });
  afterEach(() => {
    db.close();
    vi.restoreAllMocks();
  });

  /** As `yarn build:db` and step 13 leave them: with a keyword and without a number. */
  function addKanji(count: number) {
    const insert = db.prepare("INSERT INTO kanji_characters VALUES (?, NULL, ?, NULL)");
    for (let i = 0; i < count; i++) insert.run(String.fromCodePoint(0x4e00 + i), "keyword");
    insert.run("龜", null);
  }

  it("are asked for each kanji with a keyword", async () => {
    addKanji(3000);
    await migration.migrate(db);
    const [asked] = vi.mocked(fetchGlyphOrigins).mock.calls[0];
    expect([asked.length, asked.includes("龜")]).toEqual([3000, false]);
    const origins = db.prepare(
      "SELECT literal, glyph_origin FROM kanji_characters WHERE glyph_origin IS NOT NULL",
    );
    expect(origins.raw().all()).toEqual([["一", "Ideogram"]]);
  });

  it.each([0, 2899])("stop with an error if only %d kanji have one", async (count) => {
    addKanji(count);
    await expect(migration.migrate(db)).rejects.toThrow(`Only ${count} kanji`);
    expect(fetchGlyphOrigins).not.toHaveBeenCalled();
  });
});
