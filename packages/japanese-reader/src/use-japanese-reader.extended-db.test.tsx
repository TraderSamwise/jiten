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
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";

vi.mock("react-native", () => ({
  Dimensions: { get: () => ({ width: 390, height: 844 }) },
}));

import { calcCharsPerPage } from "@tradersamwise/jiten-reader-core";
import { DICT_DB_PATH, EXT_DB_PATH, hasBothDbs } from "../../../test/dictionary-db";
import type { JapaneseReaderBackend, ReaderBookSource, ReaderSqlDb } from "./backend";
import type { ReaderBookRecord, ReaderFuriganaPins } from "./types";
import { useJapaneseReader, type JapaneseReaderSettings } from "./use-japanese-reader";

const FONT_SIZE = 18;
const CHARS_PER_PAGE = calcCharsPerPage(390, 844, FONT_SIZE, true);
/** The hook opens a book at 0 with three pages, and loads three more at a time. */
const SLICE = CHARS_PER_PAGE * 3;
/** It keeps ten pages behind the position it opens at. */
const BACK_WINDOW = CHARS_PER_PAGE * 10;

const NO_LEVELS = { n5: false, n4: false, n3: false, n2: false, n1: false, nonJouyou: false };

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
const pad = (text: string, length: number) => text + FILLER.repeat(length - text.length);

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
  sliceCharOffset?: number;
  targetLocalChar?: number;
};

/** The columns the reader queries, and no rows: every reading here is a name. */
function memoryDictDb(): Database.Database {
  const db = new Database(":memory:");
  db.exec(`
    CREATE TABLE entries (id INTEGER PRIMARY KEY, common INTEGER, jlpt_level INTEGER);
    CREATE TABLE kanji (entry_id INTEGER, text TEXT, tags TEXT, common INTEGER);
    CREATE TABLE kana (entry_id INTEGER, text TEXT, tags TEXT);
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
    CREATE TABLE counter_readings (combined_kanji TEXT, reading TEXT);
  `);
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
    }: {
      settings?: JapaneseReaderSettings;
      ready?: boolean;
      furiganaPins?: ReaderFuriganaPins;
    } = {},
  ) {
    const book: ReaderBookRecord = {
      id: "b1",
      title: "t",
      source: "import",
      rawContent,
      scrollPosition: 0,
      charOffset,
      totalChars: rawContent.length,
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
          bookSource,
          backend,
          settings: props.settings,
          settingsActions: SETTINGS_ACTIONS,
          isDark: true,
          onMissingCapabilityWarning: ignoreWarning,
        });
      },
      { initialProps: { extendedDb, settings } as Props },
    );
    hook.result.current.readerViewRef.current = {
      postMessage: (message: string) => posted.push(JSON.parse(message) as Posted),
      injectJavaScript: () => {},
    } as never;
    // A gated handle holds the opening itself, and is let go by the test.
    if (!(extendedDb && "held" in extendedDb && extendedDb.held)) {
      await waitFor(() => expect(hook.result.current.html).not.toBeNull());
    }

    const send = (message: object) =>
      act(async () => {
        await hook.result.current.readerViewProps!.onMessage(JSON.stringify(message));
      });
    if (ready && hook.result.current.html) await send({ type: "ready" });
    const last = (type: string) => posted.filter((message) => message.type === type).at(-1);
    return {
      hook,
      last,
      send,
      posted,
      /** Close the book, and answer the last position it saved. */
      close: async () => {
        hook.unmount();
        await settle();
        return saved.at(-1)?.charOffset;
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
      pageRendered: async (lastCharIndex: number) => {
        await act(async () => {
          await hook.result.current.readerViewProps!.onMessage(
            JSON.stringify({ type: "pageRendered", lastCharIndex, localPage: 1 }),
          );
        });
      },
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

  describe("work in flight when the DB changes", () => {
    test("a slice resolving against the old DB is neither painted nor kept", async () => {
      const old = gated(shipped);
      const reader = await open(old);
      old.held = true;
      let next!: Promise<void>;
      act(() => {
        next = reader.hook.result.current.readerViewProps!.onMessage(
          JSON.stringify({ type: "pageRendered", lastCharIndex: SLICE - 1, localPage: 1 }),
        ) as unknown as Promise<void>;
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

      await reader.send({ type: "ready" });
      await settle();
      expect(reader.repaints()).toHaveLength(2);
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
      let prefetch!: Promise<void>;
      act(() => {
        prefetch = reader.hook.result.current.readerViewProps!.onMessage(
          JSON.stringify({
            type: "pageRendered",
            lastCharIndex: turnedTo + CHARS_PER_PAGE - 1 - (OPENED_AT - BACK_WINDOW),
            localPage: 13,
          }),
        ) as unknown as Promise<void>;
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
        lastCharIndex: loadedEnd - 1 - reader.last("reloadContent")!.sliceCharOffset!,
        localPage: 13,
      });
      expect(reader.posted.filter((message) => message.type === "setNextContent")).toHaveLength(
        prefetched + 1,
      );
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
      expect(target(reader.last("reloadContent"))).toBe(LONG_BOOK.length);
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
      act(() => reader.hook.result.current.readerViewProps!.onContentProcessTerminated!());
      slow.held = true;
      act(
        () =>
          void reader.hook.result.current.readerViewProps!.onMessage(
            JSON.stringify({ type: "ready" }),
          ),
      );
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
      expect(target(reader.last("reloadContent"))).toBe(Math.round(LONG_BOOK.length * 0.83));
    });

    test("a reload that fails leaves the reader listening to its page", async () => {
      const flaky = closable(shipped);
      const reader = await open(flaky, LONG_BOOK, OPENED_AT);
      await reader.send({ type: "scroll", charOffset: OPENED_AT + CHARS_PER_PAGE * 14 });
      act(() => reader.hook.result.current.readerViewProps!.onContentProcessTerminated!());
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
      act(() => reader.hook.result.current.readerViewProps!.onContentProcessTerminated!());
      old.held = true;
      let ready!: Promise<void>;
      act(() => {
        ready = reader.hook.result.current.readerViewProps!.onMessage(
          JSON.stringify({ type: "ready" }),
        ) as unknown as Promise<void>;
      });
      await waitFor(() => expect(old.waiting).toBeGreaterThan(0));
      await reader.send({ type: "scroll", charOffset: OPENED_AT });
      await reader.swap(other);
      old.release();
      await act(() => ready);
      expect(target(reader.last("reloadContent"))).toBe(reached);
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
