/**
 * @vitest-environment jsdom
 *
 * JTN-23: the extended dictionary can arrive, or be replaced, while a book is
 * open. Name readings come from it, so the open page has to be resolved again.
 *
 * Every test states the behaviour a reader should see. The "control" tests
 * prove the fixture and the harness; the others are the defect.
 *
 * The same cases run over small in-memory databases, which CI has, and over the
 * published ones, which it does not.
 */
import Database from "better-sqlite3";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { AppState } from "react-native";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("react-native", async () => ({
  ...(await vi.importActual<object>("../../../test/__mocks__/react-native")),
  Dimensions: { get: () => ({ width: 390, height: 844 }) },
}));

import { calcCharsPerPage } from "@tradersamwise/jiten-reader-core";
import { DICT_DB_PATH, EXT_DB_PATH, hasBothDbs } from "../../../test/dictionary-db";
import type { JapaneseReaderBackend, ReaderBookSource, ReaderSqlDb } from "./backend";
import type { ReaderBookRecord, ReaderFuriganaPins } from "./types";
import { useJapaneseReader, type JapaneseReaderSettings } from "./use-japanese-reader";

const app = AppState as unknown as { _simulateChange: (to: string) => void };

const FONT_SIZE = 18;
const CHARS_PER_PAGE = calcCharsPerPage(390, 844, FONT_SIZE, true);
/** The hook opens a book at 0 with three pages, and loads three more at a time. */
const SLICE = CHARS_PER_PAGE * 3;
/** It keeps ten pages behind the position it opens at. */
const BACK_WINDOW = CHARS_PER_PAGE * 10;

const NO_LEVELS = { n5: false, n4: false, n3: false, n2: false, n1: false, nonJouyou: false };

const ALL_LEVELS = { n5: true, n4: true, n3: true, n2: true, n1: true, nonJouyou: true };

/** Names on and every other rule off, so any ruby is a name reading. */
const SETTINGS: JapaneseReaderSettings = {
  pageAnimations: false,
  sourceFuriganaEnabled: false,
  readerCounterFurigana: false,
  readerNameFurigana: true,
  readerBookmarkHighlights: false,
  furiganaRuleLevels: {
    matchAnyKanji: { ...NO_LEVELS },
    matchWordLevel: { ...NO_LEVELS },
    matchIrregularReading: { ...NO_LEVELS },
    matchMostlyKunyomi: { ...NO_LEVELS },
    matchMostlyOnyomi: { ...NO_LEVELS },
    matchMixedOnKun: { ...NO_LEVELS },
  },
};

const SETTINGS_ACTIONS = {
  setPageAnimations: () => {},
  setSourceFuriganaEnabled: () => {},
  setReaderCounterFurigana: () => {},
  setReaderNameFurigana: () => {},
  setReaderBookmarkHighlights: () => {},
  setFuriganaRuleLevels: () => {},
};

const ignoreWarning = () => {};

const FILLER = "あ";
/** A paragraph of this length, so that the book can be cut after it. */
const pad = (text: string, length: number) => `${text}${FILLER.repeat(length - text.length)}\n`;
/** A line break is not among the characters of a book. */
const charsIn = (book: string) => book.replaceAll("\n", "").length;

/** 杏子 is on the first slice and again on the next; 丸木 is only on the next. */
const FORWARD_BOOK = pad("杏子は帰った。", SLICE) + pad("杏子は泣いた。丸木は笑った。", SLICE);

/** Opened at the end, so the start of the book is the slice loaded backwards. */
const BACK_OFFSET = BACK_WINDOW + 200;
const BACK_BOOK = pad("杏子は泣いた。丸木は笑った。", BACK_OFFSET) + pad("杏子は帰った。", 60);

function wrap(db: Database.Database): ReaderSqlDb {
  return {
    getAllAsync: async <T,>(sql: string, params?: unknown[]) =>
      db.prepare(sql).all(...((params ?? []) as never[])) as T[],
    getFirstAsync: async <T,>(sql: string, params?: unknown[]) =>
      (db.prepare(sql).get(...((params ?? []) as never[])) as T) ?? null,
  };
}

/** The reading painted over `run`, or null when it carries no ruby. */
function rubyOver(html: string | null | undefined, run: string): string | null {
  return new RegExp(`<ruby[^>]*>${run}<rt[^>]*>([^<]*)</rt>`).exec(html ?? "")?.[1] ?? null;
}

/** Far longer than a repaint takes, which is a few milliseconds. */
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 150)));

/** A handle whose name lookups wait, while held, until they are released. */
type GatedDb = ReaderSqlDb & { held: boolean; waiting: number; release: () => void };

function gated(db: ReaderSqlDb, held = false): GatedDb {
  let queue: (() => void)[] = [];
  const gate: GatedDb = {
    held,
    get waiting() {
      return queue.length;
    },
    getAllAsync: async (sql, params) => {
      if (gate.held && sql.includes("FROM names")) {
        await new Promise<void>((resolve) => queue.push(resolve));
      }
      return db.getAllAsync(sql, params);
    },
    getFirstAsync: (sql, params) => db.getFirstAsync(sql, params),
    release: () => {
      gate.held = false;
      for (const resolve of queue) resolve();
      queue = [];
    },
  };
  return gate;
}

type SavedProgress = Parameters<ReaderBookSource["saveProgress"]>[0];

type Posted = {
  type: string;
  html?: string;
  sliceId?: number;
  sliceCharOffset?: number;
  loadedEndChar?: number;
  targetLocalChar?: number;
};

type Report = { type: string; [field: string]: unknown };

/** What a page says of the content it holds, in every report about it. */
type HeldSlice = { sliceId: number; loadedEndChar: number };

/** The slice baked into a document, read back the way the document reads it. */
function bootSlice(html: string): HeldSlice {
  const config = /__READER_CONFIG__=(\{.*?\})<\/script>/.exec(html)![1];
  const field = (name: string) => Number(new RegExp(`\\b${name}:(\\d+)`).exec(config)![1]);
  return { sliceId: field("sliceId"), loadedEndChar: field("loadedEndChar") };
}

/** The columns the reader queries, and no rows: every reading here is a name. */
function memoryDictDb(): Database.Database {
  const db = new Database(":memory:");
  db.exec(`
    CREATE TABLE entries (id INTEGER PRIMARY KEY, common INTEGER, jlpt_level INTEGER);
    CREATE TABLE kanji (entry_id INTEGER, text TEXT, tags TEXT, common INTEGER);
    CREATE TABLE kana (entry_id INTEGER, text TEXT, tags TEXT);
    CREATE TABLE senses (entry_id INTEGER, part_of_speech TEXT, misc TEXT);
    CREATE TABLE kanji_characters (
      literal TEXT, readings_on TEXT, readings_kun TEXT, nanori TEXT, jlpt_level INTEGER
    );
  `);
  return db;
}

function memoryExtendedDb(kyouko: string, maruki: string): Database.Database {
  const db = new Database(":memory:");
  db.exec(`
    CREATE TABLE names (
      kanji TEXT, kana TEXT, name_type TEXT, translation TEXT, category TEXT, name_freq INTEGER
    );
    CREATE TABLE counter_readings (
      counter_kanji TEXT, counter_reading TEXT, number_kanji TEXT, combined_kanji TEXT, reading TEXT
    );
    INSERT INTO counter_readings VALUES ('頁', 'ページ', '四', '四頁', 'よんページ');
  `);
  const count = db.prepare("INSERT INTO counter_readings VALUES ('冊', 'さつ', ?, ?, ?)");
  "いっさつ にさつ さんさつ よんさつ ごさつ ろくさつ ななさつ はっさつ きゅうさつ じゅっさつ"
    .split(" ")
    .forEach((reading, i) => {
      const number = "一二三四五六七八九十"[i];
      count.run(number, `${number}冊`, reading);
    });
  const insert = db.prepare(
    "INSERT INTO names (kanji, kana, name_type, translation, category, name_freq) VALUES (?, ?, ?, ?, 'person', 500)",
  );
  insert.run("杏子", kyouko, "fem", kyouko);
  insert.run("丸木", maruki, "surname", maruki);
  return db;
}

const openPublished = (file: string) => new Database(file, { readonly: true });

describe.each([
  {
    source: "in-memory databases",
    available: true,
    openDict: memoryDictDb,
    openShipped: () => memoryExtendedDb("きょうこ", "まるき"),
  },
  {
    source: "published databases",
    available: hasBothDbs,
    openDict: () => openPublished(DICT_DB_PATH),
    openShipped: () => openPublished(EXT_DB_PATH),
  },
])("useJapaneseReader when the extended DB changes: $source", (databases) => {
  if (!databases.available) {
    test.skip("the databases are not here", () => {});
    return;
  }

  let rawDict: Database.Database;
  let rawShipped: Database.Database;
  let rawOther: Database.Database;
  let dictDb: ReaderSqlDb;
  /** 杏子 is きょうこ, 丸木 is まるき. */
  let shipped: ReaderSqlDb;
  /** Same schema, different readings: 杏子 is ももこ, 丸木 is まるぎ. */
  let other: ReaderSqlDb;

  beforeAll(() => {
    rawDict = databases.openDict();
    rawShipped = databases.openShipped();
    rawOther = memoryExtendedDb("ももこ", "まるぎ");
    dictDb = wrap(rawDict);
    shipped = wrap(rawShipped);
    other = wrap(rawOther);
  });

  afterAll(() => {
    rawDict.close();
    rawShipped.close();
    rawOther.close();
  });
  afterEach(cleanup);

  async function open(
    extendedDb: ReaderSqlDb | null,
    rawContent = FORWARD_BOOK,
    charOffset = 0,
    {
      settings = SETTINGS,
      ready = true,
      furiganaPins,
      dictDb: openedWith,
    }: {
      settings?: JapaneseReaderSettings;
      ready?: boolean;
      furiganaPins?: ReaderFuriganaPins;
      dictDb?: ReaderSqlDb;
    } = {},
  ) {
    const book: ReaderBookRecord = {
      id: "b1",
      title: "t",
      // Only a download is shown with ruby of its own.
      source: rawContent.includes("<ruby>") ? "aozora" : "import",
      rawContent,
      charOffset,
      totalChars: charsIn(rawContent),
      fontSize: FONT_SIZE,
    };
    // A new object each time, as a row read from the database is.
    const loadBook = vi.fn(async () => ({ ...book }));
    // Stable across renders, as the app memoises them: the DB is all that moves.
    const saved: SavedProgress[] = [];
    const bookSource: ReaderBookSource = {
      loadBook,
      saveProgress: async (progress) => void saved.push(progress),
    };
    const posted: Posted[] = [];
    type Props = {
      extendedDb: ReaderSqlDb | null;
      settings: JapaneseReaderSettings;
      dictDb?: ReaderSqlDb | null;
      source?: ReaderBookSource;
    };

    const hook = renderHook(
      (props: Props) => {
        const backend: JapaneseReaderBackend = {
          dictDb: props.dictDb === undefined ? dictDb : props.dictDb,
          extendedDb: props.extendedDb,
          furiganaPins,
        };
        return useJapaneseReader({
          bookId: "b1",
          bookSource: props.source ?? bookSource,
          backend,
          settings: props.settings,
          settingsActions: SETTINGS_ACTIONS,
          isDark: true,
          onMissingCapabilityWarning: ignoreWarning,
        });
      },
      { initialProps: { extendedDb, settings, dictDb: openedWith } as Props },
    );
    /** What the page holds, or null while no document has booted to hold it. */
    let page: HeldSlice | null = null;
    hook.result.current.readerViewRef.current = {
      postMessage: (raw: string) => {
        const message = JSON.parse(raw) as Posted;
        posted.push(message);
        if (!page) return;
        page = {
          sliceId: message.sliceId ?? page.sliceId,
          loadedEndChar: message.loadedEndChar ?? page.loadedEndChar,
        };
      },
      injectJavaScript: () => {},
    } as never;
    // A gated handle holds the opening itself, and is let go by the test.
    if (!(extendedDb && "held" in extendedDb && extendedDb.held)) {
      await waitFor(() => expect(hook.result.current.html).not.toBeNull());
    }

    /** Pass `from` for a report the page sent before it handled what came since. */
    const start = (message: Report, from?: HeldSlice) => {
      if (message.type === "ready") page = bootSlice(hook.result.current.html!);
      let handled!: Promise<void>;
      act(() => {
        handled = hook.result.current.readerViewProps!.onMessage(
          JSON.stringify({ ...(from ?? page), ...message }),
        ) as unknown as Promise<void>;
      });
      return handled;
    };
    const send = (message: Report, from?: HeldSlice) => act(() => start(message, from));
    if (ready && hook.result.current.html) await send({ type: "ready" });
    const last = (type: string) => posted.filter((message) => message.type === type).at(-1);
    return {
      hook,
      last,
      /** Report something and wait until it has been dealt with. */
      send,
      /** Report something, and go on while it is dealt with. */
      start,
      posted,
      saved,
      /** The stored row, which sync can change while the book is open. */
      row: book,
      heldSlice: () => ({ ...page! }),
      /** The document is destroyed; the one that replaces it has yet to boot. */
      terminate: () => {
        page = null;
        act(() => hook.result.current.readerViewProps!.onContentProcessTerminated!());
      },
      /** Close the book, and answer the last position it saved. */
      close: async () => {
        hook.unmount();
        await settle();
        return saved.at(-1)?.charOffset;
      },
      /** As the app does once a sync has brought rows. */
      replaceSource: async () => {
        hook.rerender({ extendedDb, settings, dictDb: openedWith, source: { ...bookSource } });
        await settle();
      },
      /** Everything repainted so far, oldest first. */
      repaints: () => posted.filter((message) => message.type === "reloadContent"),
      openedWith: hook.result.current.html,
      /** Swap the DB, then give the hook far longer than a repaint takes. */
      swap: async (next: ReaderSqlDb | null) => {
        const loads = loadBook.mock.calls.length;
        hook.rerender({ extendedDb: next, settings });
        await waitFor(() => expect(loadBook.mock.calls.length).toBeGreaterThan(loads));
        await settle();
      },
      /** What the page shows now: the last repaint, or what it opened with. */
      onPage: (run: string) =>
        rubyOver(last("reloadContent")?.html ?? hook.result.current.html, run),
      pageRendered: (lastCharOffset: number) =>
        send({ type: "pageRendered", lastCharOffset, localPage: 1 }),
    };
  }

  describe("control", () => {
    test("each DB gives its own readings when the book is opened fresh", async () => {
      expect(rubyOver((await open(null)).openedWith, "杏子")).toBeNull();
      expect(rubyOver((await open(shipped)).openedWith, "杏子")).toBe("きょうこ");
      expect(rubyOver((await open(other)).openedWith, "杏子")).toBe("ももこ");
    });

    test.each([
      ["shipped", () => shipped, "きょうこ", "まるき"],
      ["other", () => other, "ももこ", "まるぎ"],
    ])(
      "later slices of a book opened fresh with %s use it",
      async (_name, db, seenReading, newReading) => {
        const forward = await open(db());
        await forward.pageRendered(SLICE - 1);
        expect(rubyOver(forward.last("setNextContent")?.html, "杏子")).toBe(seenReading);
        expect(rubyOver(forward.last("setNextContent")?.html, "丸木")).toBe(newReading);

        const back = await open(db(), BACK_BOOK, BACK_OFFSET);
        await back.pageRendered(0);
        expect(rubyOver(back.last("setPrevContent")?.html, "杏子")).toBe(seenReading);
        expect(rubyOver(back.last("setPrevContent")?.html, "丸木")).toBe(newReading);
      },
    );

    /** Same swap and same spy, plus one setting: a repaint is seen if it happens. */
    test("a settings change after the swap repaints with the new DB", async () => {
      const reader = await open(shipped);
      await reader.swap(other);
      const started = performance.now();
      reader.hook.rerender({
        extendedDb: other,
        settings: { ...SETTINGS, sourceFuriganaEnabled: true },
      });
      await waitFor(() => expect(reader.last("reloadContent")).toBeDefined());
      console.info(`control repaint took ${Math.round(performance.now() - started)} ms`);
      expect(reader.onPage("杏子")).toBe("ももこ");
    });
  });

  describe.each([
    ["(a) null, then a handle", () => null, () => shipped, "きょうこ", "まるき"],
    ["(b) one handle, then another", () => shipped, () => other, "ももこ", "まるぎ"],
  ])("%s", (_name, before, after, seenReading, newReading) => {
    test("the open page repaints by itself", async () => {
      const reader = await open(before());
      await reader.swap(after());
      expect(reader.last("reloadContent"), "a repaint was posted").toBeDefined();
      expect(reader.onPage("杏子")).toBe(seenReading);
    });

    test("next slice: a name already seen on an earlier slice", async () => {
      const reader = await open(before());
      await reader.swap(after());
      await reader.pageRendered(SLICE - 1);
      expect(reader.last("setNextContent")).toBeDefined();
      expect(rubyOver(reader.last("setNextContent")?.html, "杏子")).toBe(seenReading);
    });

    test("next slice: a name not seen before", async () => {
      const reader = await open(before());
      await reader.swap(after());
      await reader.pageRendered(SLICE - 1);
      expect(reader.last("setNextContent")).toBeDefined();
      expect(rubyOver(reader.last("setNextContent")?.html, "丸木")).toBe(newReading);
    });

    test("previous slice: a name already seen on a later slice", async () => {
      const reader = await open(before(), BACK_BOOK, BACK_OFFSET);
      await reader.swap(after());
      await reader.pageRendered(0);
      expect(reader.last("setPrevContent")).toBeDefined();
      expect(rubyOver(reader.last("setPrevContent")?.html, "杏子")).toBe(seenReading);
    });

    test("jumping back to a slice already rendered", async () => {
      const reader = await open(before());
      await reader.swap(after());
      await act(() => reader.hook.result.current.jumpToPercent(0));
      expect(reader.last("reloadContent")).toBeDefined();
      expect(reader.onPage("杏子")).toBe(seenReading);
    });

    test("one swap is one repaint", async () => {
      const reader = await open(before());
      await reader.swap(after());
      expect(reader.repaints()).toHaveLength(1);
    });
  });

  test("a book opened with the DB already there is not repainted", async () => {
    const reader = await open(shipped);
    await settle();
    reader.hook.rerender({ extendedDb: shipped, settings: SETTINGS });
    await settle();
    expect(reader.repaints()).toHaveLength(0);
  });

  test("a swap repaints nothing when no reading on the page can come from it", async () => {
    const reader = await open(shipped, FORWARD_BOOK, 0, {
      settings: { ...SETTINGS, readerNameFurigana: false },
    });
    await reader.swap(other);
    expect(reader.repaints()).toHaveLength(0);
  });

  test("a swap repaints nothing in a book that ships its own ruby", async () => {
    const reader = await open(shipped, "<p><ruby>杏子<rt>あんず</rt></ruby>は帰った。</p>");
    await reader.swap(other);
    expect(reader.repaints()).toHaveLength(0);
  });

  describe("with names and counters off and the rules for words on", () => {
    const WORDS: JapaneseReaderSettings = {
      ...SETTINGS,
      readerNameFurigana: false,
      furiganaRuleLevels: { ...SETTINGS.furiganaRuleLevels, matchWordLevel: ALL_LEVELS },
    };
    const COUNTS = pad("三冊を四頁まで読む。", SLICE) + pad("三冊を四頁まで読む。", SLICE);

    test("a book opens without the DB, and is repainted once, where it is, when it comes", async () => {
      const reader = await open(null, COUNTS, 0, { settings: WORDS });
      expect(reader.openedWith).toContain("まで");
      expect(rubyOver(reader.openedWith, "三冊")).toBeNull();
      await reader.send({ type: "scroll", charOffset: SLICE - 5 });

      await reader.swap(shipped);
      expect(reader.repaints()).toHaveLength(1);
      expect(reader.onPage("三冊")).toBe("さんさつ");
      const { sliceCharOffset, targetLocalChar } = reader.last("reloadContent")!;
      expect(sliceCharOffset! + targetLocalChar!).toBe(SLICE - 5);
      expect(await reader.close()).toBe(SLICE - 5);
    });

    test("the counter setting takes no reading from the other one, on this page or the next", async () => {
      const reader = await open(shipped, COUNTS, 0, { settings: WORDS });
      const next = async () => {
        await reader.pageRendered(SLICE - 1);
        return rubyOver(reader.last("setNextContent")?.html, "四頁");
      };
      expect(reader.onPage("四頁")).toBeNull();
      expect(await next()).toBeNull();
      for (const [counters, reading] of [
        [true, "よんページ"],
        [false, null],
        [true, "よんページ"],
      ] as const) {
        reader.hook.rerender({
          extendedDb: shipped,
          settings: { ...WORDS, readerCounterFurigana: counters },
        });
        await settle();
        expect(reader.onPage("四頁")).toBe(reading);
        expect(reader.onPage("三冊")).toBe("さんさつ");
        expect(await next()).toBe(reading);
      }
    });
  });

  describe("work in flight when the DB changes", () => {
    test("a slice resolving against the old DB is neither painted nor kept", async () => {
      const old = gated(shipped);
      const reader = await open(old);
      old.held = true;
      const next = reader.start({
        type: "pageRendered",
        lastCharOffset: SLICE - 1,
        localPage: 1,
      });
      await waitFor(() => expect(old.waiting).toBeGreaterThan(0));

      await reader.swap(other);
      const paintedBefore = reader.posted.length;
      old.release();
      await act(() => next);
      expect(reader.posted.slice(paintedBefore)).toEqual([]);

      await reader.pageRendered(SLICE - 1);
      expect(rubyOver(reader.last("setNextContent")?.html, "杏子")).toBe("ももこ");
      expect(rubyOver(reader.last("setNextContent")?.html, "丸木")).toBe("まるぎ");
    });

    test("a repaint overtaken by another swap leaves the last DB's readings", async () => {
      const middle = gated(other, true);
      const reader = await open(shipped);
      await reader.swap(middle);
      expect(middle.waiting).toBeGreaterThan(0);
      await reader.swap(shipped);
      middle.release();
      await settle();
      expect(reader.repaints()).toHaveLength(1);
      expect(reader.onPage("杏子")).toBe("きょうこ");
      await reader.pageRendered(SLICE - 1);
      expect(rubyOver(reader.last("setNextContent")?.html, "杏子")).toBe("きょうこ");
    });

    test("a book still opening on the old DB opens on the new one", async () => {
      const old = gated(shipped, true);
      const reader = await open(old);
      await waitFor(() => expect(old.waiting).toBeGreaterThan(0));
      await reader.swap(other);
      old.release();
      await settle();
      expect(rubyOver(reader.hook.result.current.html, "杏子")).toBe("ももこ");
      expect(reader.repaints()).toHaveLength(0);
      await reader.send({ type: "ready" });
      await reader.pageRendered(SLICE - 1);
      expect(rubyOver(reader.last("setNextContent")?.html, "杏子")).toBe("ももこ");
    });

    /** Messages to a document that has not booted are lost, so it has to be asked again. */
    test("a repaint the document was not ready for is sent when it is", async () => {
      const reader = await open(shipped, FORWARD_BOOK, 0, { ready: false });
      await reader.swap(other);
      expect(reader.repaints()).toHaveLength(1);
      await reader.send({ type: "ready" });
      await settle();
      expect(reader.repaints()).toHaveLength(2);
      expect(reader.onPage("杏子")).toBe("ももこ");

      await reader.send({ type: "scroll", charOffset: 5 });
      expect(await reader.close()).toBe(5);
    });
  });

  describe("reading position", () => {
    const target = (message: Posted | undefined) =>
      message!.sliceCharOffset! + message!.targetLocalChar!;

    test("a swap repaints where the reader has got to", async () => {
      const reader = await open(shipped);
      await reader.send({ type: "scroll", charOffset: SLICE + 5 });
      await reader.swap(other);
      expect(target(reader.last("reloadContent"))).toBe(SLICE + 5);
    });

    test("a swap before the page has reported a position keeps the one it opened at", async () => {
      const reader = await open(shipped, BACK_BOOK, BACK_OFFSET);
      await reader.swap(other);
      expect(target(reader.last("reloadContent"))).toBe(BACK_OFFSET);
    });

    test("a swap straight after a jump stays where the jump went", async () => {
      const reader = await open(shipped);
      await reader.send({ type: "scroll", charOffset: 3 });
      await act(() => reader.hook.result.current.jumpToPercent(50));
      await reader.swap(other);
      expect(target(reader.last("reloadContent"))).toBe(SLICE);
    });
  });

  describe("the page moving while the repaint is rendered", () => {
    /** 杏子 on every page but one, so that every slice has something to look up. */
    const LONG_BOOK = Array.from({ length: 36 }, (_, page) =>
      pad(page === 30 ? "丸木は笑った。" : "杏子は泣いた。", CHARS_PER_PAGE),
    ).join("");
    const OPENED_AT = CHARS_PER_PAGE * 20;
    const target = (message: Posted | undefined) =>
      message!.sliceCharOffset! + message!.targetLocalChar!;

    async function openMidRepaint() {
      const reader = await open(shipped, LONG_BOOK, OPENED_AT);
      const next = gated(other, true);
      await reader.send({ type: "scroll", charOffset: OPENED_AT + CHARS_PER_PAGE });
      await reader.swap(next);
      expect(next.waiting).toBeGreaterThan(0);
      expect(reader.repaints()).toHaveLength(0);
      return { reader, next };
    }

    test("a page turn is followed, and the next slice still loads", async () => {
      const { reader, next } = await openMidRepaint();
      const turnedTo = OPENED_AT + CHARS_PER_PAGE * 2;
      await reader.send({ type: "scroll", charOffset: turnedTo });
      const prefetch = reader.start({
        type: "pageRendered",
        lastCharOffset: turnedTo + CHARS_PER_PAGE - 1,
        localPage: 13,
      });
      next.release();
      await act(() => prefetch);
      await settle();
      expect(reader.repaints()).toHaveLength(1);
      expect(target(reader.last("reloadContent"))).toBe(turnedTo);
      // Before the repaint it is replaced along with the page; after, it is not.
      const types = reader.posted.map((message) => message.type);
      expect(types.slice(types.indexOf("reloadContent"))).not.toContain("setNextContent");

      const prefetched = types.filter((type) => type === "setNextContent").length;
      const loadedEnd = OPENED_AT + CHARS_PER_PAGE * 4;
      await reader.send({
        type: "pageRendered",
        lastCharOffset: loadedEnd - 1,
        localPage: 13,
      });
      expect(reader.posted.filter((message) => message.type === "setNextContent")).toHaveLength(
        prefetched + 1,
      );
    });

    /** Past what the repaint holds, which is three pages on and ten back. */
    test.each([
      ["on", 5],
      ["back", -12],
    ])("page turns past what is being rendered are followed: %s", async (_way, pages) => {
      const { reader, next } = await openMidRepaint();
      const turnedTo = OPENED_AT + CHARS_PER_PAGE * pages;
      await reader.send({ type: "scroll", charOffset: turnedTo });
      next.release();
      await settle();
      expect(reader.repaints()).toHaveLength(1);
      expect(target(reader.last("reloadContent"))).toBe(turnedTo);
      expect(await reader.close()).toBe(turnedTo);
    });

    /** Read on from `openAt` to `at`, a page at a time, loading as the page would. */
    async function readTo(openAt: number, at: number) {
      const reader = await open(shipped, LONG_BOOK, openAt * CHARS_PER_PAGE);
      for (let page = openAt; page <= at; page++) {
        await reader.send({ type: "scroll", charOffset: page * CHARS_PER_PAGE });
        await reader.send({
          type: "pageRendered",
          lastCharOffset: (page + 1) * CHARS_PER_PAGE - 1,
          localPage: 9,
        });
      }
      return reader;
    }

    const REPLACE = {
      "a database swap": (reader: Awaited<ReturnType<typeof open>>) => reader.swap(other),
      "a settings change": async (reader: Awaited<ReturnType<typeof open>>) => {
        reader.hook.rerender({
          extendedDb: shipped,
          settings: { ...SETTINGS, sourceFuriganaEnabled: true },
        });
        await settle();
      },
      "a jump back": (reader: Awaited<ReturnType<typeof open>>) =>
        act(() => reader.hook.result.current.jumpToPercent(50)),
    };
    const REPLACEMENTS = Object.keys(REPLACE) as (keyof typeof REPLACE)[];

    /** Everything a page turn reports, sent before the page handled the reload. */
    async function crossWithPageTurn(
      reader: Awaited<ReturnType<typeof open>>,
      by: keyof typeof REPLACE,
      turnedTo: number,
    ) {
      const before = reader.heldSlice();
      await REPLACE[by](reader);
      const reload = reader.last("reloadContent")!;
      const sent = reader.posted.length;
      await reader.send(
        { type: "scroll", charOffset: turnedTo * CHARS_PER_PAGE, isLastPage: true },
        before,
      );
      await reader.send(
        {
          type: "pageRendered",
          lastCharOffset: (turnedTo + 1) * CHARS_PER_PAGE - 1,
          localPage: 1,
        },
        before,
      );
      expect(reader.posted.slice(sent), "nothing is loaded for a slice that has gone").toEqual([]);
      return reload;
    }

    test.each(REPLACEMENTS)(
      "a page turn that crosses %s loads nothing, and later pages still load",
      async (by) => {
        const reader = await readTo(20, 23);
        const reload = await crossWithPageTurn(reader, by, 24);
        await reader.send({ type: "scroll", charOffset: target(reload) });
        await reader.send({
          type: "pageRendered",
          lastCharOffset: reload.loadedEndChar! - 1,
          localPage: 9,
        });
        expect(reader.last("setNextContent")).toMatchObject({
          replaceFromChar: reload.loadedEndChar,
        });
      },
    );

    test.each(REPLACEMENTS)("a page turn that crosses %s does not finish the book", async (by) => {
      const reader = await readTo(26, 29);
      const reload = await crossWithPageTurn(reader, by, 30);
      await reader.send({ type: "scroll", charOffset: target(reload) });
      await reader.send({
        type: "scroll",
        charOffset: reload.loadedEndChar! - CHARS_PER_PAGE,
        isLastPage: true,
      });
      await reader.close();
      expect(reader.saved.some((progress) => progress.readComplete)).toBe(false);
    });

    test("a page turn that crosses a jump does not take the saved position back", async () => {
      const reader = await readTo(20, 23);
      const reload = await crossWithPageTurn(reader, "a jump back", 24);
      expect(await reader.close()).toBe(target(reload));
    });

    test("the last loaded page is not the end of a book whose end is on its way", async () => {
      const lastLoaded = 32;
      const reader = await readTo(30, lastLoaded - 1);
      const before = reader.heldSlice();
      await reader.send({
        type: "pageRendered",
        lastCharOffset: (lastLoaded + 1) * CHARS_PER_PAGE - 1,
        localPage: 13,
      });
      expect(reader.last("setNextContent")?.loadedEndChar).toBe(charsIn(LONG_BOOK));
      const report = { type: "scroll", charOffset: lastLoaded * CHARS_PER_PAGE, isLastPage: true };
      await reader.send(report, before);
      await reader.send(report, before);
      await reader.close();
      expect(reader.saved.some((progress) => progress.readComplete)).toBe(false);
    });

    test("the last page of the book finishes it", async () => {
      const reader = await readTo(30, 35);
      await reader.send({ type: "scroll", charOffset: 35 * CHARS_PER_PAGE, isLastPage: true });
      await reader.close();
      expect(reader.saved.at(-1)?.readComplete).toBe(true);
    });

    test("a restored document that cannot be repainted reads on from where it opened", async () => {
      const flaky = closable(shipped);
      const reader = await open(flaky, LONG_BOOK, OPENED_AT);
      await reader.pageRendered(OPENED_AT + SLICE - 1);
      await act(() => reader.hook.result.current.jumpToPercent(70));
      await reader.send({ type: "scroll", charOffset: 33 * CHARS_PER_PAGE });
      reader.terminate();
      flaky.failing = true;
      await reader.send({ type: "ready" });
      expect(reader.repaints()).toHaveLength(1);
      flaky.failing = false;
      await reader.send({
        type: "pageRendered",
        lastCharOffset: OPENED_AT + SLICE - 1,
        localPage: 13,
      });
      const loaded = reader.posted.filter((message) => message.type === "setNextContent");
      expect(loaded).toHaveLength(2);
      expect(loaded[1]).toMatchObject({ replaceFromChar: OPENED_AT + SLICE });
    });

    test("a slice still resolving when a jump lands is not added to where it landed", async () => {
      const slow = gated(shipped);
      const reader = await open(slow, LONG_BOOK, 27 * CHARS_PER_PAGE);
      slow.held = true;
      const prefetch = reader.start({
        type: "pageRendered",
        lastCharOffset: 30 * CHARS_PER_PAGE - 1,
        localPage: 13,
      });
      await waitFor(() => expect(slow.waiting).toBeGreaterThan(0));
      await act(() => reader.hook.result.current.jumpToPercent(0));
      expect(reader.repaints()).toHaveLength(1);
      slow.release();
      await act(() => prefetch);
      expect(reader.last("setNextContent")).toBeUndefined();
    });

    test("a jump to where the page already is does not follow a page turn", async () => {
      const slow = gated(shipped);
      const reader = await open(slow, LONG_BOOK, OPENED_AT);
      await act(() => reader.hook.result.current.jumpToPercent(75));
      const jumpedTo = target(reader.last("reloadContent"));
      // A larger window, so that the same jump has something new to look up.
      act(() => reader.hook.result.current.applySettingsDraft({ ...SETTINGS, fontSize: 12 }));
      slow.held = true;
      let jump!: Promise<void>;
      act(() => {
        jump = reader.hook.result.current.jumpToPercent(75);
      });
      await waitFor(() => expect(slow.waiting).toBeGreaterThan(0));
      await reader.send({ type: "scroll", charOffset: jumpedTo + CHARS_PER_PAGE });
      slow.release();
      await act(() => jump);
      expect(reader.repaints()).toHaveLength(2);
      expect(target(reader.last("reloadContent"))).toBe(jumpedTo);
    });

    test("a page turn made during a repaint survives a second one", async () => {
      const { reader, next } = await openMidRepaint();
      const turnedTo = OPENED_AT + CHARS_PER_PAGE * 2;
      await reader.send({ type: "scroll", charOffset: turnedTo });
      await reader.swap(shipped);
      next.release();
      await settle();
      expect(reader.repaints()).toHaveLength(1);
      expect(target(reader.last("reloadContent"))).toBe(turnedTo);
    });

    describe("loading backwards", () => {
      const turnBack = {
        type: "pageRendered",
        lastCharOffset: 11 * CHARS_PER_PAGE - 1,
        localPage: 1,
      };
      const loadedBack = (reader: Awaited<ReturnType<typeof open>>) =>
        reader.posted.filter((message) => message.type === "setPrevContent");
      /** Twenty pages back is a slice whose names have not been looked up. */
      const BACK_LONG_BOOK =
        pad("丸木は笑った。", CHARS_PER_PAGE * 10) +
        pad("杏子は泣いた。", CHARS_PER_PAGE * 10) +
        pad("杏子は帰った。", CHARS_PER_PAGE * 10);

      test("a jump that fails does not have the same slice loaded twice", async () => {
        const slow = gated(shipped);
        const flaky = closable(slow);
        const reader = await open(flaky, BACK_LONG_BOOK, OPENED_AT);
        slow.held = true;
        const first = reader.start(turnBack);
        await waitFor(() => expect(slow.waiting).toBeGreaterThan(0));
        flaky.failing = true;
        await act(() => reader.hook.result.current.jumpToPercent(0).catch(() => {}));
        flaky.failing = false;
        const second = reader.start(turnBack);
        slow.release();
        await act(async () => void (await Promise.all([first, second])));
        expect(loadedBack(reader)).toHaveLength(1);
      });

      test("a query that fails is tried again on the next page turn", async () => {
        const flaky = closable(shipped);
        const reader = await open(flaky, BACK_LONG_BOOK, OPENED_AT);
        flaky.failing = true;
        await reader.send(turnBack);
        expect(loadedBack(reader)).toHaveLength(0);
        flaky.failing = false;
        await reader.send(turnBack);
        expect(loadedBack(reader)).toHaveLength(1);
      });
    });

    /** Nothing can be rendered again for it, so what was sent has to be sent again. */
    test("a book with its own ruby is repainted, and heard, once its document is ready", async () => {
      const reader = await open(shipped, "<p><ruby>杏子<rt>あんず</rt></ruby>は帰った。</p>", 0, {
        ready: false,
      });
      reader.hook.rerender({
        extendedDb: shipped,
        settings: { ...SETTINGS, readerCounterFurigana: true },
      });
      await settle();
      expect(reader.repaints()).toHaveLength(1);
      await reader.send({ type: "ready" });
      expect(reader.repaints()).toHaveLength(2);
      expect(reader.heldSlice().sliceId).toBe(reader.repaints()[0].sliceId);
      await reader.send({ type: "scroll", charOffset: 4 });
      expect(await reader.close()).toBe(4);
    });

    test("a jump wins over the repaint", async () => {
      const { reader, next } = await openMidRepaint();
      let jump!: Promise<void>;
      act(() => {
        jump = reader.hook.result.current.jumpToPercent(100);
      });
      next.release();
      await act(() => jump);
      await settle();
      expect(target(reader.last("reloadContent"))).toBe(charsIn(LONG_BOOK));
    });

    /** Pins re-run the opening. This one is being read while the second run is held. */
    async function openPinnedMidSecondOpening() {
      let finishSecondOpen: (() => void) | undefined;
      const list = vi
        .fn(async () => new Map([["帰", "かえ"]]))
        .mockImplementationOnce(async () => new Map([["帰", "かえ"]]))
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              finishSecondOpen = () => resolve(new Map([["帰", "かえ"]]));
            }),
        );
      const slow = gated(shipped, true);
      const reader = await open(slow, LONG_BOOK, OPENED_AT, {
        furiganaPins: { list, set: vi.fn(), clear: vi.fn(), clearAll: vi.fn() },
      });
      await waitFor(() => expect(finishSecondOpen).toBeDefined());
      slow.release();
      await waitFor(() => expect(reader.hook.result.current.html).not.toBeNull());
      await reader.send({ type: "ready" });
      return { reader, slow, finishSecondOpen: finishSecondOpen! };
    }

    test("a book with pins goes on listening to its page after a repaint", async () => {
      const { reader, finishSecondOpen } = await openPinnedMidSecondOpening();
      finishSecondOpen();
      await settle();

      await reader.swap(other);
      await reader.send({ type: "scroll", charOffset: OPENED_AT + CHARS_PER_PAGE });
      await reader.swap(shipped);
      expect(target(reader.last("reloadContent"))).toBe(OPENED_AT + CHARS_PER_PAGE);
    });

    test("a book with pins goes on listening to a document restored as it opened", async () => {
      const { reader, slow, finishSecondOpen } = await openPinnedMidSecondOpening();
      await reader.send({ type: "scroll", charOffset: OPENED_AT + CHARS_PER_PAGE * 14 });
      reader.terminate();
      slow.held = true;
      void reader.start({ type: "ready" });
      await waitFor(() => expect(slow.waiting).toBeGreaterThan(0));
      finishSecondOpen();
      await settle();
      slow.release();
      await settle();
      await reader.send({ type: "scroll", charOffset: OPENED_AT + CHARS_PER_PAGE * 2 });
      expect(await reader.close()).toBe(OPENED_AT + CHARS_PER_PAGE * 2);
    });

    test("a page turned while a book with pins finishes opening is remembered", async () => {
      const { reader, finishSecondOpen } = await openPinnedMidSecondOpening();
      await reader.send({ type: "scroll", charOffset: OPENED_AT + CHARS_PER_PAGE });
      finishSecondOpen();
      await settle();
      expect(await reader.close()).toBe(OPENED_AT + CHARS_PER_PAGE);
    });

    /** Every query fails once `failing` is set, as they do on a closed handle. */
    function closable(db: ReaderSqlDb) {
      const handle = {
        failing: false,
        getFirstAsync: db.getFirstAsync,
        getAllAsync: async <T,>(sql: string, params?: unknown[]) => {
          if (handle.failing) throw new Error("closed");
          return db.getAllAsync<T>(sql, params);
        },
      };
      return handle;
    }

    test("a jump that fails leaves the saved position where the page is", async () => {
      const flaky = closable(shipped);
      const reader = await open(flaky, LONG_BOOK, OPENED_AT);
      await reader.send({ type: "scroll", charOffset: OPENED_AT + CHARS_PER_PAGE });
      flaky.failing = true;
      await act(() => reader.hook.result.current.jumpToPercent(83).catch(() => {}));
      expect(reader.repaints()).toHaveLength(0);
      expect(await reader.close()).toBe(OPENED_AT + CHARS_PER_PAGE);
    });

    /** Jumps, and is held there: `book` must have a name to look up where it goes. */
    async function openMidJump(percent = 83, openedAt = OPENED_AT, book = LONG_BOOK) {
      const flaky = closable(shipped);
      const slow = gated(flaky);
      const reader = await open(slow, book, openedAt);
      await reader.send({ type: "scroll", charOffset: openedAt });
      if (openedAt > 0) await reader.send({ type: "scroll", charOffset: TURNED_TO });
      slow.held = true;
      let jump!: Promise<void>;
      act(() => {
        jump = reader.hook.result.current.jumpToPercent(percent).catch(() => {});
      });
      await waitFor(() => expect(slow.waiting).toBeGreaterThan(0));
      const finish = async ({ failing }: { failing: boolean }) => {
        flaky.failing = failing;
        slow.release();
        await act(() => jump);
        expect(reader.repaints()).toHaveLength(failing ? 0 : 1);
      };
      return { reader, finish };
    }
    /** 丸木 on the first page only, so that a jump there has something to look up. */
    const NAME_AT_START =
      pad("丸木は笑った。", CHARS_PER_PAGE) +
      LONG_BOOK.slice(CHARS_PER_PAGE).replace("丸木は笑った。", "杏子は泣いた。");
    const TURNED_TO = OPENED_AT + CHARS_PER_PAGE;
    const JUMPED_TO = Math.round(charsIn(LONG_BOOK) * 0.83);

    test("leaving while a jump is still being rendered saves where the jump was going", async () => {
      const { reader } = await openMidJump();
      expect(await reader.close()).toBe(JUMPED_TO);
    });

    test("leaving a book at its start while a jump is still being rendered does too", async () => {
      const { reader } = await openMidJump(83, 0);
      expect(await reader.close()).toBe(JUMPED_TO);
    });

    test("a repaint that overtakes a jump to the end goes there once", async () => {
      const { reader, finish } = await openMidJump(
        100,
        OPENED_AT,
        LONG_BOOK.slice(0, -8) + "丸木は笑った。",
      );
      await finish({ failing: false });
      await reader.swap(other);
      expect(reader.repaints()).toHaveLength(2);
      expect(target(reader.last("reloadContent"))).toBe(charsIn(LONG_BOOK));
    });

    test("leaving while a jump to the start is still being rendered saves the start", async () => {
      const { reader } = await openMidJump(0, OPENED_AT, NAME_AT_START);
      expect(await reader.close()).toBe(0);
    });

    test("a jump that fails once the reader has left does not take the save back", async () => {
      const { reader, finish } = await openMidJump();
      expect(await reader.close()).toBe(JUMPED_TO);
      await finish({ failing: true });
      await settle();
      expect(reader.saved.at(-1)?.charOffset).toBe(JUMPED_TO);
    });

    test("leaving a finished book while a jump back is rendered does not leave it finished", async () => {
      const slow = gated(shipped);
      const reader = await open(slow, NAME_AT_START, 35 * CHARS_PER_PAGE);
      const lastPage = { type: "scroll", charOffset: 35 * CHARS_PER_PAGE, isLastPage: true };
      await reader.send(lastPage);
      await reader.send(lastPage);
      expect(reader.saved.at(-1)?.readComplete).toBe(true);
      slow.held = true;
      act(() => void reader.hook.result.current.jumpToPercent(0));
      await waitFor(() => expect(slow.waiting).toBeGreaterThan(0));
      await reader.close();
      expect(reader.saved.at(-1)).toMatchObject({ charOffset: 0, readComplete: false });
    });

    test("leaving a finished book just after a jump back does not leave it finished", async () => {
      const reader = await open(shipped, LONG_BOOK, 35 * CHARS_PER_PAGE);
      const lastPage = { type: "scroll", charOffset: 35 * CHARS_PER_PAGE, isLastPage: true };
      await reader.send(lastPage);
      await reader.send(lastPage);
      await act(() => reader.hook.result.current.jumpToPercent(50));
      await reader.close();
      expect(reader.saved.at(-1)?.readComplete).toBe(false);
    });

    test("leaving at the start of a book saves the start", async () => {
      const reader = await open(shipped, LONG_BOOK, OPENED_AT);
      await act(() => reader.hook.result.current.jumpToPercent(0));
      expect(await reader.close()).toBe(0);
    });

    test.each([0, OPENED_AT])(
      "a position synced in while the book is open at %i is not overwritten by leaving",
      async (openedAt) => {
        const reader = await open(shipped, LONG_BOOK, openedAt);
        await reader.send({ type: "scroll", charOffset: openedAt });
        Object.assign(reader.row, { charOffset: JUMPED_TO, readComplete: true });
        await reader.swap(other);
        expect(await reader.close()).toBeUndefined();
      },
    );

    describe("the timed save", () => {
      beforeEach(() => void vi.useFakeTimers({ shouldAdvanceTime: true }));
      afterEach(() => void vi.useRealTimers());
      const elapse = () => act(() => vi.advanceTimersByTimeAsync(16_000));

      test("saves where a jump still being rendered is going", async () => {
        const { reader, finish } = await openMidJump();
        await elapse();
        expect(reader.saved.at(-1)?.charOffset).toBe(JUMPED_TO);
        await finish({ failing: false });
        await elapse();
        expect(reader.saved.map((progress) => progress.charOffset)).toEqual([JUMPED_TO]);
      });

      test("is undone on leaving if that jump then fails at the start of the book", async () => {
        const { reader, finish } = await openMidJump(83, 0);
        // The page's first report is not timed; a second one is.
        await reader.send({ type: "scroll", charOffset: 0 });
        await elapse();
        expect(reader.saved.at(-1)?.charOffset).toBe(JUMPED_TO);
        await finish({ failing: true });
        reader.hook.unmount();
        await elapse();
        expect(reader.saved.at(-1)?.charOffset).toBe(0);
      });

      test("is not waited for by an app put in the background, and undone if the jump fails", async () => {
        const { reader, finish } = await openMidJump();
        act(() => app._simulateChange("background"));
        expect(reader.saved.at(-1)?.charOffset).toBe(JUMPED_TO);
        await finish({ failing: true });
        await elapse();
        expect(reader.saved.at(-1)?.charOffset).toBe(TURNED_TO);
      });

      test("is undone if a jump fails that was saved as the book source was replaced", async () => {
        const { reader, finish } = await openMidJump();
        await reader.replaceSource();
        expect(reader.saved.at(-1)?.charOffset).toBe(JUMPED_TO);
        await finish({ failing: true });
        await elapse();
        expect(reader.saved.at(-1)?.charOffset).toBe(TURNED_TO);
      });

      test("goes back to where the page is if that jump then fails", async () => {
        const { reader, finish } = await openMidJump();
        await elapse();
        expect(reader.saved.at(-1)?.charOffset).toBe(JUMPED_TO);
        await finish({ failing: true });
        await elapse();
        expect(reader.saved.at(-1)?.charOffset).toBe(TURNED_TO);
      });
    });

    test("a repaint that takes over a jump and fails leaves it there too", async () => {
      const slow = gated(shipped);
      const dead = closable(other);
      dead.failing = true;
      const reader = await open(slow, LONG_BOOK, OPENED_AT);
      await reader.send({ type: "scroll", charOffset: OPENED_AT + CHARS_PER_PAGE });
      slow.held = true;
      let jump!: Promise<void>;
      act(() => {
        jump = reader.hook.result.current.jumpToPercent(83);
      });
      await waitFor(() => expect(slow.waiting).toBeGreaterThan(0));
      const unhandled = vi.fn();
      process.on("unhandledRejection", unhandled);
      await reader.swap(dead);
      process.off("unhandledRejection", unhandled);
      slow.release();
      await act(() => jump);
      expect(unhandled).toHaveBeenCalled();
      expect(reader.repaints()).toHaveLength(0);
      expect(await reader.close()).toBe(OPENED_AT + CHARS_PER_PAGE);
    });

    test("a repaint that takes over a jump goes where the jump was going", async () => {
      const slow = gated(shipped);
      const reader = await open(slow, LONG_BOOK, OPENED_AT);
      slow.held = true;
      let jump!: Promise<void>;
      act(() => {
        jump = reader.hook.result.current.jumpToPercent(83);
      });
      await waitFor(() => expect(slow.waiting).toBeGreaterThan(0));
      await reader.swap(other);
      slow.release();
      await act(() => jump);
      expect(reader.repaints()).toHaveLength(1);
      expect(target(reader.last("reloadContent"))).toBe(Math.round(charsIn(LONG_BOOK) * 0.83));
    });

    test("a reload that fails leaves the reader listening to its page", async () => {
      const flaky = closable(shipped);
      const reader = await open(flaky, LONG_BOOK, OPENED_AT);
      await reader.send({ type: "scroll", charOffset: OPENED_AT + CHARS_PER_PAGE * 14 });
      reader.terminate();
      flaky.failing = true;
      await reader.send({ type: "ready" });
      expect(reader.repaints()).toHaveLength(0);

      await reader.send({ type: "scroll", charOffset: OPENED_AT + 5 });
      await reader.swap(other);
      expect(target(reader.last("reloadContent"))).toBe(OPENED_AT + 5);
    });

    /** It boots from the HTML the book was opened with, and reports that position. */
    test("a restored document does not send the reader back to the start", async () => {
      const old = gated(shipped);
      const reader = await open(old, LONG_BOOK, OPENED_AT);
      const reached = OPENED_AT + CHARS_PER_PAGE * 14;
      await reader.send({ type: "scroll", charOffset: reached });
      reader.terminate();
      old.held = true;
      const ready = reader.start({ type: "ready" });
      await waitFor(() => expect(old.waiting).toBeGreaterThan(0));
      await reader.send({ type: "scroll", charOffset: OPENED_AT });
      await reader.swap(other);
      old.release();
      await act(() => ready);
      expect(target(reader.last("reloadContent"))).toBe(reached);
    });
  });

  /** The small dictionary of a first install is replaced by the full one minutes later. */
  describe("the base dictionary being replaced", () => {
    const WORDS_ON: JapaneseReaderSettings = {
      ...SETTINGS,
      readerNameFurigana: false,
      furiganaRuleLevels: { ...SETTINGS.furiganaRuleLevels, matchAnyKanji: { ...ALL_LEVELS } },
    };
    const WORD_BOOK = pad("読書は楽しい。", SLICE) + pad("読書は続く。", SLICE);
    let rawSmall: Database.Database;
    let rawFull: Database.Database;
    let small: ReaderSqlDb;
    let full: ReaderSqlDb;

    beforeAll(() => {
      rawSmall = memoryDictDb();
      rawFull = memoryDictDb();
      for (const db of [rawSmall, rawFull]) {
        db.exec(`
          INSERT INTO kanji_characters VALUES ('読', '[]', '[]', '[]', 5), ('書', '[]', '[]', '[]', 5);
        `);
      }
      rawFull.exec(`
        INSERT INTO entries VALUES (1, 1, 5);
        INSERT INTO kanji VALUES (1, '読書', '', 1);
        INSERT INTO kana VALUES (1, 'どくしょ', '');
      `);
      small = wrap(rawSmall);
      full = wrap(rawFull);
    });
    afterAll(() => {
      rawSmall.close();
      rawFull.close();
    });

    async function openThenReplace(
      settings: JapaneseReaderSettings,
      { rawContent = WORD_BOOK, charOffset = 0 } = {},
    ) {
      const reader = await open(null, rawContent, charOffset, { settings, dictDb: small });
      expect(reader.onPage("読書")).toBeNull();
      return {
        reader,
        replace: async () => {
          reader.hook.rerender({ extendedDb: null, settings, dictDb: full });
          await settle();
        },
      };
    }

    test("control: a book opened with the full one has its readings", async () => {
      const reader = await open(null, WORD_BOOK, 0, { settings: WORDS_ON, dictDb: full });
      expect(reader.onPage("読書")).toBe("どくしょ");
    });

    test("the open page and the next one take their readings from it", async () => {
      const { reader, replace } = await openThenReplace(WORDS_ON);
      await replace();
      expect(reader.repaints()).toHaveLength(1);
      expect(reader.onPage("読書")).toBe("どくしょ");
      await reader.pageRendered(SLICE - 1);
      expect(rubyOver(reader.last("setNextContent")?.html, "読書")).toBe("どくしょ");
    });

    test("the page stays where the reader has got to", async () => {
      const { reader, replace } = await openThenReplace(WORDS_ON);
      await reader.send({ type: "scroll", charOffset: SLICE - 5 });
      await replace();
      const reload = reader.last("reloadContent")!;
      expect(reload.sliceCharOffset! + reload.targetLocalChar!).toBe(SLICE - 5);
    });

    test("a book still opening on the small one opens on the full one", async () => {
      const settings = { ...WORDS_ON, readerNameFurigana: true };
      const slow = gated(other, true);
      const reader = await open(slow, WORD_BOOK, 0, { settings, dictDb: small });
      await waitFor(() => expect(slow.waiting).toBeGreaterThan(0));
      reader.hook.rerender({ extendedDb: slow, settings, dictDb: full });
      await settle();
      slow.release();
      await settle();
      expect(rubyOver(reader.hook.result.current.html, "読書")).toBe("どくしょ");
      expect(reader.repaints()).toHaveLength(0);
    });

    test("nothing is repainted when dictionary furigana is off, as it is by default", async () => {
      const { reader, replace } = await openThenReplace({ ...SETTINGS, readerNameFurigana: false });
      await replace();
      expect(reader.repaints()).toHaveLength(0);
    });

    test("nothing is repainted in a book that ships its own ruby", async () => {
      const { reader, replace } = await openThenReplace(WORDS_ON, {
        rawContent: "<p><ruby>杏子<rt>あんず</rt></ruby>の読書。</p>",
      });
      await replace();
      expect(reader.repaints()).toHaveLength(0);
    });
  });

  describe("the DB going away", () => {
    test("name readings leave the page once, and come back with the next handle", async () => {
      const reader = await open(shipped);
      await reader.swap(null);
      expect(reader.repaints()).toHaveLength(1);
      expect(reader.onPage("杏子")).toBeNull();
      await reader.pageRendered(SLICE - 1);
      expect(rubyOver(reader.last("setNextContent")?.html, "杏子")).toBeNull();

      await reader.swap(shipped);
      expect(reader.repaints()).toHaveLength(2);
      expect(reader.onPage("杏子")).toBe("きょうこ");
    });

    test("losing both dictionaries at once neither throws nor loops", async () => {
      const reader = await open(shipped);
      reader.hook.rerender({ extendedDb: null, settings: SETTINGS, dictDb: null });
      await settle();
      expect(reader.repaints()).toHaveLength(1);
      expect(reader.onPage("杏子")).toBeNull();

      reader.hook.rerender({ extendedDb: other, settings: SETTINGS });
      await settle();
      expect(reader.repaints()).toHaveLength(2);
      expect(reader.onPage("杏子")).toBe("ももこ");
    });
  });
});
