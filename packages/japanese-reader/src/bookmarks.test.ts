import { describe, expect, it } from "vitest";

import { applyBookmarkHighlightsToHtml, resolveBookmarkedWordSurfacesInHtml } from "./bookmarks";

function createBookmarkTestDb() {
  const kanjiRows = [
    { text: "殻", entry_id: 1 },
    { text: "林", entry_id: 2 },
  ];
  const kanaRows = [
    { text: "から", entry_id: 1 },
    { text: "はやし", entry_id: 2 },
    { text: "のみ", entry_id: 3 },
  ];
  // All three are nouns, so nothing here may be reached by an inflection.
  const senseRows = [
    { entry_id: 1, part_of_speech: '["n"]' },
    { entry_id: 2, part_of_speech: '["n"]' },
    { entry_id: 3, part_of_speech: '["n"]' },
  ];

  return {
    async getAllAsync<T>(sql: string, params?: any[]): Promise<T[]> {
      if (sql.includes("SELECT text, entry_id FROM kanji WHERE text IN")) {
        return kanjiRows.filter((row) => params?.includes(row.text)) as T[];
      }
      if (sql.includes("SELECT text, entry_id FROM kana WHERE text IN")) {
        return kanaRows.filter((row) => params?.includes(row.text)) as T[];
      }
      if (sql.includes("FROM kanji WHERE entry_id IN")) {
        return kanjiRows
          .filter((row) => params?.includes(row.entry_id))
          .map((row) => ({ ...row, common: 0, tags: null })) as T[];
      }
      if (sql.includes("FROM kana WHERE entry_id IN")) {
        return kanaRows.filter((row) => params?.includes(row.entry_id)) as T[];
      }
      // The reading-pattern test behind the on-yomi gate; these fixtures carry
      // no kanji readings, so every reading classifies as irregular and the
      // gate stays out of the way.
      if (sql.includes("FROM kanji_characters")) {
        return [] as T[];
      }
      if (sql.includes("FROM senses WHERE entry_id IN")) {
        return senseRows.filter((row) => params?.includes(row.entry_id)) as T[];
      }
      if (sql.includes("FROM entries WHERE id IN")) {
        return (params ?? []).map((id) => ({ id, common: 0, jlpt_level: null })) as T[];
      }
      throw new Error(`Unexpected SQL in bookmark test db: ${sql}`);
    },
    async getFirstAsync<T>(): Promise<T | null> {
      return null;
    },
  };
}

describe("applyBookmarkHighlightsToHtml", () => {
  it("wraps the span the matcher placed", () => {
    const html = "<p>助手席に座る。</p>";
    const highlighted = applyBookmarkHighlightsToHtml(html, [
      { run: "助手席に座る", spans: [[0, 3]] },
    ]);
    expect(highlighted).toContain('<span class="bookmarked-word">助手席</span>');
  });

  it("wraps nothing where the run was not placed", () => {
    const html = "<p>助手席に座る。助手席。</p>";
    const highlighted = applyBookmarkHighlightsToHtml(html, [
      { run: "助手席に座る", spans: [[0, 3]] },
    ]);
    expect(highlighted).toBe('<p><span class="bookmarked-word">助手席</span>に座る。助手席。</p>');
  });

  it("skips rt content and can highlight ruby base text", () => {
    const html = "<p><ruby>理髪<rt>りはつ</rt></ruby>師</p>";
    const highlighted = applyBookmarkHighlightsToHtml(html, [{ run: "理髪師", spans: [[0, 2]] }]);
    expect(highlighted).toContain(
      '<ruby><span class="bookmarked-word">理髪</span><rt>りはつ</rt></ruby>',
    );
    expect(highlighted).not.toContain('<span class="bookmarked-word">理髪<rt>');
  });

  it("reads a run through the brackets Aozora's ruby hides", () => {
    const html = "<ruby>親譲<rp>（</rp><rt>おやゆず</rt><rp>）</rp></ruby>りの";
    expect(applyBookmarkHighlightsToHtml(html, [{ run: "親譲りの", spans: [[0, 3]] }])).toBe(
      '<ruby><span class="bookmarked-word">親譲</span><rp>（</rp><rt>おやゆず</rt><rp>）</rp></ruby>' +
        '<span class="bookmarked-word">り</span>の',
    );
  });

  it("does not highlight kana forms for bookmarked entries that have kanji forms", async () => {
    const html = "<p>殻が落ちたから、のみ飲んだ。</p>";
    const db = createBookmarkTestDb();
    const bookmarks = {
      version: "test",
      hasEntryId(entryId: number) {
        return entryId === 1 || entryId === 3;
      },
    };

    const surfaces = await resolveBookmarkedWordSurfacesInHtml(db, html, bookmarks);

    expect(surfaces.has("殻")).toBe(true);
    expect(surfaces.has("から")).toBe(false);
    expect(surfaces.has("のみ")).toBe(true);
  });
});

/**
 * A bookmark saved while reading is almost always saved from an inflected form
 * — you tap the text in front of you — and the highlighter only ever matched
 * spellings literally, so 縁がある never lit up 縁があったら and やり込める never
 * lit up やりこめてい.
 */
describe("resolveBookmarkedWordSurfacesInHtml, inflected", () => {
  const db = {
    async getAllAsync<T>(sql: string, params?: unknown[]): Promise<T[]> {
      const kanji = [
        { text: "縁がある", entry_id: 10 },
        { text: "やり込める", entry_id: 11 },
        { text: "事", entry_id: 12 },
      ];
      const kana = [
        { text: "えんがある", entry_id: 10 },
        { text: "やりこめる", entry_id: 11 },
        { text: "こと", entry_id: 12 },
      ];
      // The part of speech decides whether an inflection may be undone onto
      // the entry at all: ある is godan, やり込める ichidan, 事 a noun.
      const senses = [
        { entry_id: 10, part_of_speech: '["exp","v5r-i"]' },
        { entry_id: 11, part_of_speech: '["v1","vt"]' },
        { entry_id: 12, part_of_speech: '["n"]' },
      ];
      if (sql.includes("FROM kanji WHERE text IN"))
        return kanji.filter((row) => params?.includes(row.text)) as T[];
      if (sql.includes("FROM kana WHERE text IN"))
        return kana.filter((row) => params?.includes(row.text)) as T[];
      if (sql.includes("FROM kanji WHERE entry_id IN"))
        return kanji
          .filter((row) => params?.includes(row.entry_id))
          .map((row) => ({ ...row, common: 0, tags: null })) as T[];
      if (sql.includes("FROM kana WHERE entry_id IN"))
        return kana.filter((row) => params?.includes(row.entry_id)) as T[];
      if (sql.includes("FROM kanji_characters")) return [] as T[];
      if (sql.includes("FROM senses WHERE entry_id IN"))
        return senses.filter((row) => params?.includes(row.entry_id)) as T[];
      if (sql.includes("FROM entries WHERE id IN"))
        return (params ?? []).map((id) => ({ id, common: 0, jlpt_level: null })) as T[];
      throw new Error(`Unexpected SQL: ${sql}`);
    },
    async getFirstAsync<T>(): Promise<T | null> {
      return null;
    },
  };
  const bookmarked = (...ids: number[]) => ({
    version: "test",
    hasEntryId: (id: number) => ids.includes(id),
  });

  it("finds the page's inflected form for a bookmarked entry", async () => {
    const surfaces = await resolveBookmarkedWordSurfacesInHtml(
      db,
      "<p>どうせもう縁があったら、その時は</p>",
      bookmarked(10),
    );
    expect([...surfaces]).toContain("縁があったら");
  });

  it("follows an entry written in kana on the page", async () => {
    const surfaces = await resolveBookmarkedWordSurfacesInHtml(
      db,
      "<p>相手をやりこめていく痛快さ</p>",
      bookmarked(11),
    );
    expect([...surfaces]).toContain("やりこめてい");
  });

  it("still finds the plain dictionary form", async () => {
    const surfaces = await resolveBookmarkedWordSurfacesInHtml(
      db,
      "<p>縁がある人だ</p>",
      bookmarked(10),
    );
    expect([...surfaces]).toContain("縁がある");
  });

  /**
   * A bare kana reading of a bookmarked kanji word is not evidence — 事 would
   * light up every こと on the page. Only an undone inflection is.
   */
  it("does not light up a bare kana reading of a kanji entry", async () => {
    const surfaces = await resolveBookmarkedWordSurfacesInHtml(
      db,
      "<p>そんなことはない</p>",
      bookmarked(12),
    );
    expect([...surfaces]).not.toContain("こと");
  });

  it("finds nothing when the entry is not bookmarked", async () => {
    const surfaces = await resolveBookmarkedWordSurfacesInHtml(
      db,
      "<p>どうせもう縁があったら</p>",
      bookmarked(99),
    );
    expect(surfaces.size).toBe(0);
  });
});
