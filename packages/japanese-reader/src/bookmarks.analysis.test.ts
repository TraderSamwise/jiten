/**
 * Saving a word should repaint the page, not re-read it.
 *
 * Nearly the whole cost of a match is working out what the page COULD say —
 * deinflecting every substring of it and asking the dictionary about each —
 * and none of that changes when a bookmark is added or removed. These pin the
 * split: the analysis is taken once, and matching against it afterwards asks
 * the dictionary nothing.
 */
import Database from "better-sqlite3";
import { afterAll, describe, expect, it, vi } from "vitest";

import { DICT_DB_PATH, hasDictDb } from "../../../test/dictionary-db";
import {
  analyseHtmlForBookmarks,
  analysePage,
  matchAnalysedBookmarks,
  matchBookmarksInHtml,
  matchPage,
  type BookmarkPlacements,
} from "./bookmarks";

const db = hasDictDb ? new Database(DICT_DB_PATH, { readonly: true }) : null;
afterAll(() => db?.close());

function countingDb() {
  let queries = 0;
  return {
    get queries() {
      return queries;
    },
    db: {
      async getAllAsync<T>(sql: string, params?: unknown[]): Promise<T[]> {
        queries++;
        return db!.prepare(sql).all(...(params ?? [])) as T[];
      },
      async getFirstAsync<T>(sql: string, params?: unknown[]): Promise<T | null> {
        queries++;
        return (db!.prepare(sql).get(...(params ?? [])) as T) ?? null;
      },
    },
  };
}

const HTML = "<p>毎朝ウォーキングに励み、体を動かす。岩盤浴にも通い、お茶を飲む。</p>";
const HAGEMU = 1557390;
const KAYOU = 1432850;

describe.skipIf(!hasDictDb)("analysis and match", () => {
  it("asks the dictionary nothing once the page has been read", async () => {
    const counting = countingDb();
    const analysis = await analyseHtmlForBookmarks(counting.db, HTML);
    const afterReading = counting.queries;
    expect(afterReading).toBeGreaterThan(0);

    matchAnalysedBookmarks(analysis, { version: "a", hasEntryId: (id) => id === HAGEMU });
    matchAnalysedBookmarks(analysis, { version: "b", hasEntryId: (id) => id === KAYOU });

    expect(counting.queries).toBe(afterReading);
  });

  it("lets a tap in between again and again while it reads", async () => {
    let now = 0;
    vi.spyOn(Date, "now").mockImplementation(() => (now += 5));
    let taps = 0;
    const tapping = setInterval(() => taps++, 0);
    await analysePage(countingDb().db, HTML);
    clearInterval(tapping);
    vi.restoreAllMocks();
    // Its text has hundreds of words that could be one, each looked at by itself.
    expect(taps).toBeGreaterThan(20);
  });

  it("gives the same answer as reading the page each time", async () => {
    const counting = countingDb();
    const analysis = await analyseHtmlForBookmarks(counting.db, HTML);

    for (const entryId of [HAGEMU, KAYOU]) {
      const bookmarks = { version: `v${entryId}`, hasEntryId: (id: number) => id === entryId };
      const cached = matchAnalysedBookmarks(analysis, bookmarks);
      const fresh = await matchBookmarksInHtml(counting.db, HTML, bookmarks);
      expect([...cached.provenance.keys()]).toEqual([...fresh.provenance.keys()]);
      expect(cached.placements).toEqual(fresh.placements);
    }
  });

  it("answers a different bookmark set differently", async () => {
    const analysis = await analyseHtmlForBookmarks(countingDb().db, HTML);
    const one = matchAnalysedBookmarks(analysis, {
      version: "a",
      hasEntryId: (id) => id === HAGEMU,
    });
    const other = matchAnalysedBookmarks(analysis, {
      version: "b",
      hasEntryId: (id) => id === KAYOU,
    });
    expect([...one.provenance.keys()]).toEqual(["励み"]);
    expect([...other.provenance.keys()]).toEqual(["通い"]);
  });

  it("has nothing to say about a page with no Japanese in it", async () => {
    const analysis = await analyseHtmlForBookmarks(countingDb().db, "<p>hello</p>");
    const match = matchAnalysedBookmarks(analysis, { version: "a", hasEntryId: () => true });
    expect(match.provenance.size).toBe(0);
    expect(match.placements).toEqual([]);
  });
});

describe.skipIf(!hasDictDb)("a page that text comes to, and goes from", () => {
  const all = { version: "all", hasEntryId: () => true };
  const byRun = (placements: BookmarkPlacements[]) =>
    [...placements].sort((a, b) => (a.run < b.run ? -1 : 1));
  /** The marks after each of these pages, and that they are those of a page that is read afresh. */
  async function marksOn(pages: string[]) {
    const counting = countingDb();
    let page = await analysePage(counting.db, "");
    const asked: number[] = [];
    let marks: BookmarkPlacements[] = [];
    for (const html of pages) {
      const before = counting.queries;
      page = await analysePage(counting.db, html, page);
      asked.push(counting.queries - before);
      marks = byRun(matchPage(page, all));
      const fresh = await matchBookmarksInHtml(countingDb().db, html, all);
      expect(marks, html).toEqual(byRun(fresh.placements));
    }
    const words = marks.flatMap(({ run, spans }) =>
      spans.map(([start, length]) => run.slice(start, start + length)),
    );
    return { asked, words };
  }

  it("asks the dictionary about what is new, and about nothing as text goes", async () => {
    const more = "<p>毎朝ウォーキングに励む。</p><p>公園で犬が走る。</p>";
    const { asked } = await marksOn([HTML, HTML + more, more, HTML + more]);
    expect(asked[0]).toBeGreaterThan(0);
    expect(asked[1]).toBeGreaterThan(0);
    expect(asked[2]).toBe(0);
    // What was gone is asked for again.
    expect(asked[3]).toBeGreaterThan(0);
  });

  it("lets go of what it knew of text that is gone", async () => {
    const { db } = countingDb();
    const first = await analysePage(db, HTML);
    const both = await analysePage(db, `${HTML}<p>公園で犬が走る。</p>`, first);
    expect(both).toHaveLength(2);
    expect(await analysePage(db, "<p>公園で犬が走る。</p>", both)).toHaveLength(1);
  });

  it("finds a word whose second half comes later", async () => {
    const { words } = await marksOn(["明日は飛行<br />", "明日は飛行<br />機で帰る。"]);
    expect(words).toContain("飛行機");
    expect(words).not.toContain("飛行");
  });

  it.each([
    ["its reading", "<p>「主人。」</p>", "<p>「<ruby>主人<rt>あるじ</rt></ruby>。」</p>"],
    ["what is in front of it", "<p>「照した。」</p>", "<p>％照した。</p>"],
    ["what is behind it", "<p>今日は。</p>", "<p>今日は、犬がいる。</p>"],
    ["a line break in it", "<p>今日は<br />いい天気だ。</p>", "<p>今日はいい天気だ。</p>"],
  ])("looks again at text that stands elsewhere too, for %s", async (_, one, other) => {
    const { asked } = await marksOn([one, one + other, other, one]);
    expect(asked[1]).toBeGreaterThan(0);
    await marksOn([other, other + one, one]);
  });
});
