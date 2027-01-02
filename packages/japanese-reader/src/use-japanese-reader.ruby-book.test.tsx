/**
 * @vitest-environment jsdom
 *
 * A book that ships its own ruby: its places (JTN-39), its readings, and that the page gets it in
 * pieces like any other (JTN-328).
 */
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";

vi.mock("react-native", () => ({
  AppState: { addEventListener: () => ({ remove() {} }) },
  Dimensions: { get: () => ({ width: 390, height: 844 }) },
}));

import type { ReaderBookSource, ReaderSqlDb } from "./backend";
import type { ReaderBookRecord } from "./types";
import { useJapaneseReader, type JapaneseReaderSettings } from "./use-japanese-reader";

const NO_LEVELS = { n5: false, n4: false, n3: false, n2: false, n1: false, nonJouyou: false };

const SETTINGS: JapaneseReaderSettings = {
  pageAnimations: false,
  sourceFuriganaEnabled: true,
  readerCounterFurigana: false,
  readerNameFurigana: false,
  readerBookmarkHighlights: false,
  furiganaRuleLevels: {
    matchAnyKanji: NO_LEVELS,
    matchWordLevel: NO_LEVELS,
    matchIrregularReading: NO_LEVELS,
    matchMostlyKunyomi: NO_LEVELS,
    matchMostlyOnyomi: NO_LEVELS,
    matchMixedOnKun: NO_LEVELS,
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

const CONTENT =
  "<ruby><rb>親譲</rb><rp>（</rp><rt>おやゆず</rt><rp>）</rp></ruby>りの無鉄砲で<br />\r\n".repeat(
    80,
  );
const LINE_CHARS = "親譲（）りの無鉄砲で\n".length;
const PAGE_CHARS = LINE_CHARS * 80;
/** The same with a note in each line, which versions before JTN-143 showed and counted. */
const NOTED = CONTENT.replace(/<br/g, '<span class="notes">［＃改ページ］</span><br');
const NOTED_CHARS = LINE_CHARS + "［＃改ページ］".length;
/** Every kind of furigana turned off. */
const NO_FURIGANA = { ...SETTINGS, sourceFuriganaEnabled: false };

type OpenBook = { result: { current: ReturnType<typeof useJapaneseReader> } };
type Posted = {
  type: string;
  html?: string;
  sliceId?: number;
  targetLocalChar?: number;
  fontSize?: number;
};

/** The book's text as the page parses it: all of it, or without what no browser shows. */
function pageText(html: string, { hidden }: { hidden: boolean }) {
  const page = new DOMParser().parseFromString(html, "text/html");
  const root = page.getElementById("raw") ?? page.body;
  for (const el of root.querySelectorAll(hidden ? "rt" : "rt, rp")) el.remove();
  return root.textContent!;
}

/** That the page has the beginning of the book, character for character. */
function expectStartOf(rawContent: string, html: string, options: { hidden: boolean }) {
  const shown = pageText(html, options);
  expect(shown.length).toBeGreaterThan(0);
  expect(shown).toBe(pageText(rawContent, options).slice(0, shown.length));
}

const configOf = (html: string, field: string): number =>
  JSON.parse(/id="reader-config">(.*?)<\/script>/.exec(html)![1])[field];

afterEach(cleanup);

/** One row of the library, and the reader opened on it as often as asked. */
function library(
  row: Partial<ReaderBookRecord> = {},
  {
    settings = SETTINGS,
    pins = new Map<string, string>(),
    dictDb = null as ReaderSqlDb | null,
    onWarning = (_: string) => {},
  } = {},
) {
  const book: ReaderBookRecord = {
    id: "b1",
    title: "t",
    source: "aozora",
    rawContent: CONTENT,
    charOffset: 0,
    totalChars: 0,
    fontSize: 18,
    ...row,
  };
  const saves: Parameters<ReaderBookSource["saveProgress"]>[0][] = [];
  const bookSource: ReaderBookSource = {
    loadBook: async () => ({ ...book }),
    saveProgress: async (progress) => {
      saves.push(progress);
      book.charOffset = progress.charOffset ?? book.charOffset;
      book.totalChars = progress.totalChars ?? book.totalChars;
      book.readComplete = progress.readComplete ?? book.readComplete;
    },
  };
  const backend = {
    dictDb,
    furiganaPins: {
      list: async () => pins,
      set: async () => {},
      clear: async () => {},
      clearAll: async () => {},
    },
  };

  /** `whileOpening` runs after the row is read and before the page says anything. */
  async function open(whileOpening: (hook: OpenBook) => unknown = () => {}) {
    const hook = renderHook(() =>
      useJapaneseReader({
        bookId: "b1",
        bookSource,
        backend,
        settings,
        settingsActions: SETTINGS_ACTIONS,
        isDark: true,
        onMissingCapabilityWarning: onWarning,
      }),
    );
    const posted: Posted[] = [];
    let sliceId = -1;
    let place = 0;
    hook.result.current.readerViewRef.current = {
      postMessage: (raw: string) => {
        const message = JSON.parse(raw) as Posted;
        posted.push(message);
        if (message.type !== "reloadContent") return;
        sliceId = message.sliceId!;
        place = message.targetLocalChar!;
      },
      focus: () => {},
    };
    await waitFor(() => expect(hook.result.current.html).not.toBeNull());
    await whileOpening(hook);

    const send = (message: object) =>
      act(async () => {
        hook.result.current.readerViewProps!.onMessage(JSON.stringify({ sliceId, ...message }));
      });
    const report = (charOffset: number, more: object = {}) =>
      send({
        type: "scroll",
        charOffset,
        isLastPage: false,
        loadedEndChar: PAGE_CHARS,
        ...more,
      });
    /** A document boots from its own HTML, and says where that, or a reload since, put it. */
    const boot = async () => {
      const { html } = hook.result.current;
      sliceId = configOf(html!, "sliceId");
      place = configOf(html!, "targetLocalChar");
      await send({ type: "ready" });
      await report(place);
    };
    await boot();
    return {
      hook,
      report,
      boot,
      reloads: () => posted.filter((message) => message.type === "reloadContent"),
      openedAt: configOf(hook.result.current.html!, "targetLocalChar"),
      terminate: () =>
        act(() => hook.result.current.readerViewProps!.onContentProcessTerminated!()),
      close: () => act(async () => hook.unmount()),
    };
  }
  return { book, saves, open };
}

describe("a book that ships its own ruby", () => {
  test("reopens at the page it was left on", async () => {
    const { open } = library();
    const first = await open();
    expect(first.openedAt).toBe(0);
    await first.report(420);
    await first.close();
    expect((await open()).openedAt).toBe(420);
  });

  test("a place saved before this worked is where it opens", async () => {
    expect((await library({ charOffset: 640 }).open()).openedAt).toBe(640);
  });

  test("its length is saved on opening, with its place", async () => {
    const { book, saves, open } = library({ charOffset: 640, readComplete: true });
    await open();
    expect(book).toMatchObject({ charOffset: 640, totalChars: PAGE_CHARS, readComplete: true });
    expect(saves).toEqual([
      { bookId: "b1", charOffset: 640, totalChars: PAGE_CHARS, isDerived: true },
    ]);
  });

  test("a place synced in while the book was opening is left alone", async () => {
    const { book, open } = library({ charOffset: 100 });
    const reader = await open(() => Object.assign(book, { charOffset: 700, readComplete: true }));
    await reader.close();
    expect(book).toMatchObject({ charOffset: 700, totalChars: PAGE_CHARS, readComplete: true });
  });

  test("leaving at the very start saves the start", async () => {
    const { book, open } = library({ charOffset: 420 });
    const reader = await open();
    await reader.report(0);
    await reader.close();
    expect(book.charOffset).toBe(0);
    expect((await open()).openedAt).toBe(0);
  });

  test("opening and leaving writes no place", async () => {
    const { saves, open } = library({ charOffset: 420, totalChars: PAGE_CHARS });
    await (await open()).close();
    expect(saves).toHaveLength(0);
  });

  test("a length already saved is not saved again", async () => {
    const { saves, open } = library({ charOffset: 640, totalChars: PAGE_CHARS });
    await open();
    expect(saves).toHaveLength(0);
  });

  test("the length stays saved as the reader reads on", async () => {
    const { book, open } = library();
    const reader = await open();
    await reader.report(500);
    await reader.close();
    expect(book).toMatchObject({ charOffset: 500, totalChars: PAGE_CHARS, readComplete: false });
  });

  test("the slider opens at the percentage reached", async () => {
    const reader = await library().open();
    await reader.report(PAGE_CHARS / 4);
    await act(async () =>
      reader.hook.result.current.readerViewProps!.onMessage(JSON.stringify({ type: "percentTap" })),
    );
    expect(reader.hook.result.current.jumpPercent).toBe(25);
  });

  test("a restored page goes back to the place and the font size", async () => {
    const reader = await library({ charOffset: 100 }).open();
    await reader.report(420);
    act(() =>
      reader.hook.result.current.applySettingsDraft({
        ...reader.hook.result.current.createSettingsDraft(),
        fontSize: 30,
      }),
    );
    reader.terminate();
    await reader.boot();
    expect(reader.reloads()).toHaveLength(1);
    expect(reader.reloads()[0]).toMatchObject({ targetLocalChar: 420, fontSize: 30 });
    expect(reader.reloads()[0].html).toContain("<rt>おやゆず</rt>");
  });

  test("a page restored twice before it could be sent the book still gets it", async () => {
    const reader = await library({ charOffset: 100 }).open();
    await reader.report(420);
    reader.terminate();
    reader.terminate();
    await reader.boot();
    expect(reader.reloads()[0]).toMatchObject({ targetLocalChar: 420 });
  });

  test("what a restored page reports before it is sent the book is not saved", async () => {
    const { book, open } = library({ charOffset: 100 });
    const reader = await open();
    await reader.report(420);
    const beforeReload = { sliceId: configOf(reader.hook.result.current.html!, "sliceId") };
    reader.terminate();
    await reader.boot();
    await reader.report(100, { ...beforeReload, isLastPage: true });
    await reader.close();
    expect(book).toMatchObject({ charOffset: 420, readComplete: false });
  });

  test("the last page finishes it", async () => {
    const { book, open } = library();
    const reader = await open();
    await reader.report(950, { isLastPage: true });
    await reader.close();
    expect(book.readComplete).toBe(true);
  });

  test("the slider goes where it is moved to, and that is saved", async () => {
    const { book, open } = library({ charOffset: 100, readComplete: true });
    const reader = await open();
    await act(async () => reader.hook.result.current.jumpToPercent(75));
    expect(reader.reloads()).toHaveLength(1);
    expect(reader.reloads()[0]).toMatchObject({ targetLocalChar: PAGE_CHARS * 0.75 });
    expect(reader.reloads()[0].html).toContain("<rt>おやゆず</rt>");
    // Left before the page answers: it is where the reader was going.
    await reader.close();
    expect(book).toMatchObject({ charOffset: PAGE_CHARS * 0.75, readComplete: false });
  });

  test("what the page reported before the slider moved it is not saved", async () => {
    const { book, open } = library({ charOffset: 100 });
    const reader = await open();
    const beforeJump = { sliceId: configOf(reader.hook.result.current.html!, "sliceId") };
    await act(async () => reader.hook.result.current.jumpToPercent(75));
    await reader.report(100, beforeJump);
    await reader.close();
    expect(book.charOffset).toBe(PAGE_CHARS * 0.75);
  });

  test("the slider goes by the length of today before the page has said anything", async () => {
    const { book, open } = library({ rawContent: NOTED, totalChars: NOTED_CHARS * 80 });
    const reader = await open((hook) => act(() => hook.result.current.jumpToPercent(75)));
    await reader.close();
    expect(book).toMatchObject({ charOffset: PAGE_CHARS * 0.75, totalChars: PAGE_CHARS });
  });
});

describe("a place in a book whose notes were counted once", () => {
  const then = { charOffset: NOTED_CHARS * 60, totalChars: NOTED_CHARS * 80 };

  test.each([
    ["in a new book", { totalChars: 0 }],
    ["in one last left at its start by an old version", { totalChars: NOTED_CHARS * 80 }],
    ["in one last left further on by it", then],
  ])("%s is where it opens again", async (_name, row) => {
    const { book, open } = library({ rawContent: NOTED, ...row });
    const reader = await open();
    expect(reader.openedAt).toBe(row === then ? LINE_CHARS * 60 : 0);
    await reader.report(LINE_CHARS * 50);
    await reader.close();
    expect(book).toMatchObject({ charOffset: LINE_CHARS * 50, totalChars: PAGE_CHARS });
    expect((await open()).openedAt).toBe(LINE_CHARS * 50);
  });

  test("is converted if an old version sends it while the book is open", async () => {
    const { book, open } = library({ rawContent: NOTED, charOffset: 11, totalChars: PAGE_CHARS });
    await (await open(() => Object.assign(book, then))).close();
    expect(book).toMatchObject(then);
    expect((await open()).openedAt).toBe(LINE_CHARS * 60);
  });

  test("is not converted again if a page is turned after that", async () => {
    const { book, open } = library({ rawContent: NOTED, charOffset: 11, totalChars: PAGE_CHARS });
    const reader = await open(() => Object.assign(book, then));
    await reader.report(LINE_CHARS * 52);
    await reader.close();
    expect((await open()).openedAt).toBe(LINE_CHARS * 52);
  });
});

describe("a book that ships its own ruby, with all furigana off", () => {
  const withoutBrackets = (html: string) => html.replace(/<rp>.*?<\/rp>/g, "");

  test.each([
    ["with rb and rp", CONTENT],
    ["without them", withoutBrackets(CONTENT).replace(/<\/?rb>/g, "")],
    ["with rp only", CONTENT.replace(/<\/?rb>/g, "")],
    ["with a reading for each character", "<ruby>親<rt>おや</rt>譲<rt>ゆず</rt></ruby>りの"],
    ["with attributes", '<ruby class="x">親譲<rt lang="ja">おやゆず</rt></ruby>りの'],
    ["with end tags left out", "<ruby>親譲<rt>おやゆず</ruby>りの"],
    ["with brackets left open", "<ruby>親譲<rp>（<rt>おやゆず<rp>）</ruby>りの"],
    [
      "with a tag inside each part",
      "<ruby>親譲<rp><b>（</b></rp><rt><b>おやゆず</b></rt><rp><b>）</b></rp></ruby>りの",
    ],
  ])("shows the text without the ruby: markup %s", async (_what, rawContent) => {
    const reader = await library({ rawContent }, { settings: NO_FURIGANA }).open();
    const html = reader.hook.result.current.html!;
    const raw = html.slice(html.indexOf('<div id="raw"'), html.indexOf('<div id="content"'));
    expect(raw).not.toMatch(/<\/?(ruby|rb|rt)\b/);
    expectStartOf(rawContent, html, { hidden: false });
    // The page counts places in this, so it is the same with furigana on and off.
    expectStartOf(rawContent, html, { hidden: true });
  });

  test("opens a book with thousands of ruby words at once", async () => {
    const rawContent = CONTENT.repeat(50);
    const { open } = library({ rawContent }, { settings: NO_FURIGANA });
    const start = performance.now();
    await open();
    expect(performance.now() - start).toBeLessThan(2000);
  });

  test("still shows a reading the reader pinned, and no other", async () => {
    const other = CONTENT.replace(/親譲/g, "無闇").replace(/おやゆず/g, "むやみ");
    const rawContent = (
      CONTENT.slice(0, CONTENT.length / 80) + other.slice(0, CONTENT.length / 80)
    ).repeat(80);
    const pins = new Map([["親譲", "おやゆずり"]]);
    const reader = await library({ rawContent }, { settings: NO_FURIGANA, pins }).open();
    const html = reader.hook.result.current.html!;
    const readings = new Set(Array.from(html.matchAll(/<rt>(.*?)<\/rt>/g), (match) => match[1]));
    expect(readings).toEqual(new Set(["おやゆずり"]));
    expect(pageText(html, { hidden: false })).toContain("無闇");
    expectStartOf(rawContent, html, { hidden: true });
  });
});

describe("the dictionary is asked for no reading in a book that ships its own", () => {
  const asked = vi.fn(async () => []);
  const dictDb = { getAllAsync: asked, getFirstAsync: async () => null } as ReaderSqlDb;
  const everyReading = {
    ...SETTINGS,
    readerCounterFurigana: true,
    readerNameFurigana: true,
    furiganaRuleLevels: {
      ...SETTINGS.furiganaRuleLevels,
      matchAnyKanji: { ...NO_LEVELS, n1: true },
    },
  };

  test("on opening it, or as the settings change", async () => {
    const settings = { ...everyReading };
    const reader = await library({}, { dictDb, settings }).open();
    settings.readerCounterFurigana = false;
    await act(async () => reader.hook.rerender());
    expect(reader.reloads()).toHaveLength(1);
    expect(asked).not.toHaveBeenCalled();
    // The control: it is asked for a book without.
    const rawContent = "親譲りの無鉄砲で";
    const other = library({ source: "import", rawContent }, { dictDb, settings: everyReading });
    await other.open();
    expect(asked).toHaveBeenCalled();
  });

  test("so nobody is told that it is missing", async () => {
    const onWarning = vi.fn();
    await library({}, { settings: everyReading, onWarning }).open();
    expect(onWarning).not.toHaveBeenCalled();
  });
});

describe("a pinned reading in a book that ships its own ruby", () => {
  test.each([
    ["another reading", "おやゆずり"],
    ["no reading", ""],
  ])("leaves every character where it was: %s", async (_what, reading) => {
    const pins = new Map([["親譲", reading]]);
    const reader = await library({}, { pins }).open();
    const html = reader.hook.result.current.html!;
    expect(html).not.toContain("<rt>おやゆず</rt>");
    expectStartOf(CONTENT, html, { hidden: true });
  });
});
