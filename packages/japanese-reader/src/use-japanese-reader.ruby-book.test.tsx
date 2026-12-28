/**
 * @vitest-environment jsdom
 *
 * JTN-39: a book that ships its own ruby is given to the page whole and has no
 * text model, so the only place known for it is the one the page reported.
 */
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";

vi.mock("react-native", () => ({
  Dimensions: { get: () => ({ width: 390, height: 844 }) },
}));

import type { ReaderBookSource } from "./backend";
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
/** What the page counts. Not what the hook could: the page alone knows its text. */
const PAGE_CHARS = 1000;
const NOTHING_PINNED = new Map<string, string>();

type Posted = {
  type: string;
  html?: string;
  sliceId?: number;
  targetLocalChar?: number;
  fontSize?: number;
};

const configOf = (html: string, field: string) =>
  Number(new RegExp(`__READER_CONFIG__=\\{[^<]*?\\b${field}:([\\d.]+)`).exec(html)![1]);

afterEach(cleanup);

/** One row of the library, and the reader opened on it as often as asked. */
function library(row: Partial<ReaderBookRecord> = {}) {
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
    furiganaPins: {
      list: async () => NOTHING_PINNED,
      set: async () => {},
      clear: async () => {},
      clearAll: async () => {},
    },
  };

  /** `whileOpening` runs after the row is read and before the page says anything. */
  async function open(whileOpening = () => {}) {
    const hook = renderHook(() =>
      useJapaneseReader({
        bookId: "b1",
        bookSource,
        backend,
        settings: SETTINGS,
        settingsActions: SETTINGS_ACTIONS,
        isDark: true,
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
    whileOpening();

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

  test("its length is saved on opening, and its place is left alone", async () => {
    const { book, saves, open } = library({ charOffset: 640, readComplete: true });
    await open();
    expect(book).toMatchObject({ charOffset: 640, totalChars: PAGE_CHARS, readComplete: true });
    expect(saves).toEqual([{ bookId: "b1", totalChars: PAGE_CHARS }]);
  });

  test("saving the length leaves alone a place synced in while the book was opening", async () => {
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
    await reader.report(250);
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
});
