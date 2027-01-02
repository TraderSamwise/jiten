/**
 * @vitest-environment jsdom
 *
 * JTN-251: the reader hands the text around a tap and a drag to the lookup, and 関羽 is a person where the
 * book has the name again and again.
 */
import Database from "better-sqlite3";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";

vi.mock("react-native", () => ({
  AppState: { addEventListener: () => ({ remove() {} }) },
  Dimensions: { get: () => ({ width: 390, height: 844 }) },
}));

import { DICT_DB_PATH, EXT_DB_PATH, hasBothDbs } from "../../../test/dictionary-db";
import type { ReaderSqlDb } from "./backend";
import { useJapaneseReader, type JapaneseReaderSettings } from "./use-japanese-reader";

const SETTINGS: JapaneseReaderSettings = {
  pageAnimations: false,
  sourceFuriganaEnabled: true,
  readerCounterFurigana: false,
  readerNameFurigana: false,
  readerBookmarkHighlights: false,
  furiganaRuleLevels: {} as JapaneseReaderSettings["furiganaRuleLevels"],
};
const SETTINGS_ACTIONS = {
  setPageAnimations: () => {},
  setSourceFuriganaEnabled: () => {},
  setReaderCounterFurigana: () => {},
  setReaderNameFurigana: () => {},
  setReaderBookmarkHighlights: () => {},
  setFuriganaRuleLevels: () => {},
};

const wrap = (db: Database.Database): ReaderSqlDb => ({
  getAllAsync: async <T,>(sql: string, params: unknown[] = []) =>
    db.prepare(sql).all(...params) as T[],
  getFirstAsync: async <T,>(sql: string, params: unknown[] = []) =>
    (db.prepare(sql).get(...params) as T) ?? null,
});

describe.skipIf(!hasBothDbs)("a person of the book in the reader", () => {
  const raw = hasBothDbs
    ? [DICT_DB_PATH, EXT_DB_PATH].map((path) => new Database(path, { readonly: true }))
    : [];
  afterAll(() => raw.forEach((db) => db.close()));
  afterEach(cleanup);

  async function answer(rawContent: string, message: object): Promise<string> {
    const source = rawContent.includes("<ruby>") ? ("aozora" as const) : ("import" as const);
    const book = { id: "b", title: "t", source, rawContent, charOffset: 0, fontSize: 18 };
    const bookSource = {
      loadBook: async () => ({ ...book, totalChars: rawContent.length }),
      saveProgress: async () => {},
    };
    const backend = { dictDb: wrap(raw[0]), extendedDb: wrap(raw[1]) };
    const { result } = renderHook(() =>
      useJapaneseReader({
        bookId: "b",
        bookSource,
        backend,
        settings: SETTINGS,
        settingsActions: SETTINGS_ACTIONS,
        isDark: true,
        initialLookupMode: "auto",
      }),
    );
    await waitFor(() => expect(result.current.readerViewProps).not.toBeNull());
    await result.current.readerViewProps!.onMessage(JSON.stringify(message));
    await waitFor(() => expect(result.current.lookupResults.length).toBeGreaterThan(0));
    const [{ matchedText, nameMatches, lookupKind }] = result.current.lookupResults;
    return lookupKind === "name" ? `${matchedText} ${nameMatches?.[0]?.kana}` : matchedText;
  }

  const LINE = "関羽は３人と馬に乗った。";
  const TAP = { type: "tap", text: LINE, tapOffset: 1, place: 1 };
  const DRAG = {
    type: "selection",
    text: "関羽",
    prefix: "",
    suffix: "は３人と馬に乗った",
    place: 0,
  };
  const book = (between: string) =>
    `関羽は3人と馬に乗った。\n${between}関羽が来た。\n関羽が笑った。`;

  it.each([
    ["a tap", TAP],
    ["a drag", DRAG],
  ])("is found by %s", async (_, message) => {
    expect(await answer(book(""), message)).toBe("関羽 かんう");
  });

  it("is found in a book with readings of its own", async () => {
    const withRuby = book("").replaceAll("関羽", "<ruby>関羽<rt>かんう</rt></ruby>");
    // Such a page leaves the digits as they are.
    const message = { ...TAP, text: "関羽は3人と馬に乗った。" };
    expect(await answer(withRuby, message)).toBe("関羽 かんう");
  });

  it.each([
    ["a note", "関羽は馬［＃「馬」に傍点］に乗った。", "関羽は馬に乗った。"],
    ["half-width marks", "「関羽!」と言った。", "「関羽！」と言った。"],
  ])("is found in a line with %s", async (_, written, text) => {
    const message = { type: "tap", text, tapOffset: text.indexOf("羽"), place: text.indexOf("羽") };
    expect(await answer(`${written}\n関羽が来た。\n関羽が笑った。`, message)).toBe("関羽 かんう");
  });

  it.each([
    ["far", 2000, false],
    ["so near that both are in the text", 297, false],
    ["far, in a book with readings of its own", 2000, true],
  ])(
    "is found at the place of the tap, though its line stands %s in front too",
    async (_, n, ruby) => {
      const line = "関羽は3人と馬に乗った。";
      const plain = `${line}\n${"山を見た。".repeat(n)}\n${book("")}`;
      const text = ruby ? plain.replaceAll("関羽", "<ruby>関羽<rt>かんう</rt></ruby>") : plain;
      const tap = ruby ? { ...TAP, text: line } : TAP;
      expect(await answer(text, { ...tap, place: 13 + n * 5 })).toBe("関羽 かんう");
      expect(await answer(text, tap)).toBe("羽");
    },
  );

  it("is found at the place of the tap behind many readings in brackets", async () => {
    const ruby = "<ruby>山<rp>（</rp><rt>やま</rt><rp>）</rp></ruby>を見た。";
    const line = "関羽は3人と馬に乗った。";
    const front = `${ruby.repeat(2200)}${"山を見た。".repeat(800)}\n${line}\n`;
    const text = `${front}${"山を見た。".repeat(1000)}\n${book("")}${"山を見た。".repeat(400)}`;
    // A place counts the brackets, though they do not show.
    const second = 2200 * 7 + 800 * 5 + 1 + line.length + 1 + 5000 + 1;
    expect(await answer(text, { ...TAP, text: line, place: second + 1 })).toBe("関羽 かんう");
  });

  it("is not where the book has the name again only far behind", async () => {
    expect(await answer(book("山を見た。".repeat(400)), TAP)).toBe("羽");
  });
});
