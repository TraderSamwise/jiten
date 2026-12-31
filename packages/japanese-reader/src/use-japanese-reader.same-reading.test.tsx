/**
 * @vitest-environment jsdom
 *
 * JTN-289: a tap on a noun in kanji has the word first that the page reads, whatever the page shows of it.
 */
import Database from "better-sqlite3";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";

vi.mock("react-native", async () => ({
  ...(await vi.importActual<object>("../../../test/__mocks__/react-native")),
  Dimensions: { get: () => ({ width: 390, height: 844 }) },
}));

import { DICT_DB_PATH, EXT_DB_PATH, hasBothDbs } from "../../../test/dictionary-db";
import type { ReaderSqlDb } from "./backend";
import { useJapaneseReader, type JapaneseReaderSettings } from "./use-japanese-reader";

const levels = (on: boolean) => ({ n5: on, n4: on, n3: on, n2: on, n1: on, nonJouyou: on });
const settings = (names: boolean, shown: boolean): JapaneseReaderSettings => ({
  pageAnimations: false,
  sourceFuriganaEnabled: false,
  readerCounterFurigana: false,
  readerNameFurigana: names,
  readerBookmarkHighlights: false,
  furiganaRuleLevels: {
    matchAnyKanji: levels(shown),
    matchWordLevel: levels(shown),
    matchIrregularReading: levels(false),
    matchMostlyKunyomi: levels(false),
    matchMostlyOnyomi: levels(false),
    matchMixedOnKun: levels(false),
  },
});
const ACTIONS = {
  setPageAnimations: () => {},
  setSourceFuriganaEnabled: () => {},
  setReaderCounterFurigana: () => {},
  setReaderNameFurigana: () => {},
  setReaderBookmarkHighlights: () => {},
  setFuriganaRuleLevels: () => {},
};

const dict = hasBothDbs ? new Database(DICT_DB_PATH, { readonly: true }) : null;
const ext = hasBothDbs ? new Database(EXT_DB_PATH, { readonly: true }) : null;
afterEach(cleanup);
afterAll(() => {
  dict?.close();
  ext?.close();
});
const wrap = (db: Database.Database): ReaderSqlDb => ({
  getAllAsync: async <T,>(sql: string, params: unknown[] = []) =>
    db.prepare(sql).all(...params) as T[],
  getFirstAsync: async <T,>(sql: string, params: unknown[] = []) =>
    (db.prepare(sql).get(...params) as T) ?? null,
});

const TEXT = "下手な字で仮名を書き、大家の一行と通りに出た。";
/** What a tap has first and second, the reading on the page being the first. */
const CARDS = {
  下手: ["へた", "したて"],
  仮名: ["かな", "かめい"],
  大家: ["たいか", "おおや"],
  一行: ["いっこう", "いちぎょう"],
  通り: ["とおり", "どおり"],
};

describe.skipIf(!hasBothDbs)("a noun that is read in two ways", () => {
  it.each([
    ["auto", false, true],
    ["auto", true, true],
    ["auto", false, false],
    ["auto", true, false],
    ["word", false, true],
    ["word", true, false],
  ] as const)(
    "has the reading of the page first, %s mode, names %s, furigana %s",
    async (initialLookupMode, names, shown) => {
      const book = {
        id: "b",
        title: "t",
        source: "import" as const,
        rawContent: TEXT,
        charOffset: 0,
        totalChars: TEXT.length,
        fontSize: 18,
      };
      const props = {
        bookId: "b",
        bookSource: { loadBook: async () => book, saveProgress: async () => {} },
        backend: { dictDb: wrap(dict!), extendedDb: wrap(ext!) },
        settings: settings(names, shown),
        settingsActions: ACTIONS,
        isDark: true,
        initialLookupMode,
      };
      const { result } = renderHook(() => useJapaneseReader(props));
      await waitFor(() => expect(result.current.html).toContain("</html>"), { timeout: 20000 });
      const html = result.current.html!;
      for (const [word, [first, second]] of Object.entries(CARDS)) {
        const reading = word === "通り" ? "とお" : first;
        expect(html.includes(`<rt>${reading}</rt>`), word).toBe(shown);
        await act(() =>
          result.current.readerViewProps!.onMessage(
            JSON.stringify({ type: "tap", text: TEXT, tapOffset: TEXT.indexOf(word) }),
          ),
        );
        await waitFor(() => expect(result.current.lookupResults[0]?.matchedText).toBe(word));
        const [found] = result.current.lookupResults;
        expect(found.entries.slice(0, 2).map(({ kana }) => kana[0].text)).toEqual([first, second]);
      }
    },
    60000,
  );
});
