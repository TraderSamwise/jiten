/**
 * @vitest-environment jsdom
 *
 * JTN-40: how the reader keeps its place. The hook and the page are both the
 * shipping code; layout, frames and the bridge between them are stood in for.
 */
import { act, cleanup, renderHook } from "@testing-library/react";
import Database from "better-sqlite3";
import { AppState } from "react-native";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

// A page of 36 characters by the hook's reckoning, about what the layout holds.
vi.mock("react-native", async () => ({
  ...(await vi.importActual<object>("../../../test/__mocks__/react-native")),
  Dimensions: { get: () => ({ width: 132, height: 152 }) },
}));

import { parseStoredBook } from "@tradersamwise/jiten-reader-core";
import {
  caretFromPoint,
  firstLine,
  installLayout,
  layout,
  layOut,
  pointOn,
  shownText,
} from "../../../test/vertical-layout";
import type { JapaneseReaderBackend, ReaderBookSource, ReaderSqlDb } from "./backend";
import type { ReaderBookRecord } from "./types";
import { useJapaneseReader, type JapaneseReaderSettings } from "./use-japanese-reader";

const NO_LEVELS = { n5: false, n4: false, n3: false, n2: false, n1: false, nonJouyou: false };
const SETTINGS: JapaneseReaderSettings = {
  pageAnimations: false,
  sourceFuriganaEnabled: true,
  readerCounterFurigana: true,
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
const BACKEND: JapaneseReaderBackend = { dictDb: null };

const LINE = 7;
const PAGE = LINE * 5;
/** No two places read the same, so what a page shows says where it is. */
const TEXT = Array.from({ length: 40 * PAGE }, (_, i) => String.fromCharCode(0x4e00 + i)).join("");
const LINES = TEXT.match(new RegExp(`.{${LINE}}`, "g"))!;
const MODEL_BOOK = LINES.join("\n");
/** One with readings of its own, which goes to the page as it is. */
const RUBY_BOOK = LINES.join("<br />").replace(/^./, "<ruby>$&<rt>いち</rt></ruby>");
const placeOf = (shown: string) => TEXT.indexOf(shown[0]);

const app = AppState as unknown as { _simulateChange: (to: string) => void; _reset: () => void };

const undo: (() => void)[] = [];

async function open(
  row: Partial<ReaderBookRecord> = {},
  {
    pageAnimations = false,
    backend = BACKEND,
  }: { pageAnimations?: boolean; backend?: JapaneseReaderBackend } = {},
) {
  const rawContent = row.rawContent ?? MODEL_BOOK;
  const book: ReaderBookRecord = {
    id: "b1",
    title: "t",
    source: rawContent === RUBY_BOOK ? "aozora" : "import",
    rawContent,
    charOffset: 0,
    totalChars: TEXT.length,
    fontSize: 10,
    ...row,
  };
  const saves: Parameters<ReaderBookSource["saveProgress"]>[0][] = [];
  const loads: { held?: Promise<void> } = {};
  const recounts: { held?: Promise<void> } = {};
  const bookSource: ReaderBookSource = {
    loadBook: async () => {
      const row = { ...book };
      await loads.held;
      return row;
    },
    saveProgress: async (progress) => {
      saves.push(progress);
      for (const [key, value] of Object.entries(progress)) {
        if (value !== undefined && key !== "bookId") Object.assign(book, { [key]: value });
      }
      if (progress.isDerived) await recounts.held;
    },
  };
  const readerBookmarkHighlights = !!backend.bookmarks;
  let props = {
    settings: { ...SETTINGS, pageAnimations, readerBookmarkHighlights },
    source: bookSource,
  };
  const hook = renderHook(
    ({ settings, source }: typeof props) =>
      useJapaneseReader({
        bookId: "b1",
        bookSource: source,
        backend,
        settings,
        settingsActions: SETTINGS_ACTIONS,
        isDark: true,
      }),
    { initialProps: props },
  );
  const toPage: string[] = [];
  const toHook: string[] = [];
  const frames: (() => void)[] = [];
  vi.stubGlobal("requestAnimationFrame", (frame: () => void) => frames.push(frame));
  vi.stubGlobal("ReactNativeWebView", { postMessage: (raw: string) => toHook.push(raw) });
  hook.result.current.readerViewRef.current = {
    postMessage: (raw: string) => toPage.push(raw),
    focus: () => {},
  };

  /** Let the hook do what it can without hearing from the page. */
  const think = () =>
    act(async () => {
      for (let i = 0; i < 50; i++) await Promise.resolve();
    });
  const pageHears = () => {
    for (const data of toPage.splice(0))
      window.dispatchEvent(new MessageEvent("message", { data }));
  };
  const hookHears = async () => {
    for (const raw of toHook.splice(0)) {
      await act(async () => void hook.result.current.readerViewProps!.onMessage(raw));
    }
    await think();
  };
  const hold = (what: { held?: Promise<void> }) => {
    let release = () => {};
    what.held = new Promise((resolve) => (release = resolve));
    return release;
  };
  const readAgain = () => {
    props = { ...props, source: { ...bookSource } };
    hook.rerender(props);
  };
  const frame = () => {
    for (const callback of frames.splice(0)) callback();
  };
  const settle = async () => {
    await think();
    while (toPage.length + frames.length + toHook.length > 0) {
      pageHears();
      frame();
      await hookHears();
    }
  };
  /** The document the hook made starts, up to its first frame. */
  const boot = async () => {
    for (const listener of undo.splice(0)) listener();
    toPage.length = toHook.length = frames.length = 0;
    vi.resetModules();
    const html = hook.result.current.html!;
    document.body.innerHTML = new DOMParser().parseFromString(html, "text/html").body.innerHTML;
    const content = document.getElementById("content")!;
    Object.assign(content.style, { fontSize: "10px", lineHeight: "20px" });
    await import("../../reader-webview/src/index");
  };

  await think();
  await boot();
  await settle();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const key = (name: string) => document.dispatchEvent(new KeyboardEvent("keydown", { key: name }));
  return {
    book,
    saves,
    hook,
    think,
    pageHears,
    hookHears,
    frame,
    settle,
    boot,
    next: () => key("ArrowLeft"),
    back: () => key("ArrowRight"),
    animate: (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms)),
    /** Something the page's readings depend on changes, so the hook sends it again. */
    repaint: () => {
      const { settings } = props;
      const readerNameFurigana = !settings.readerNameFurigana;
      props = { ...props, settings: { ...settings, readerNameFurigana } };
      hook.rerender(props);
    },
    /** A sync has ended, having brought `row`. */
    sync: async (row: Partial<ReaderBookRecord> = {}) => {
      Object.assign(book, row);
      const before = hook.result.current.html;
      readAgain();
      await think();
      if (hook.result.current.html !== before) await boot();
      await settle();
    },
    readAgain,
    /** The book is read as it is, but arrives only once the result is called. */
    holdLoads: () => hold(loads),
    /** Keeps a book whose place is counted anew from opening. */
    holdRecounts: () => hold(recounts),
    /** What the phone, or the browser with a tab, tells the app. */
    goTo: (state: "inactive" | "background" | "active") => act(() => app._simulateChange(state)),
    setFontSize: (fontSize: number) =>
      act(() =>
        hook.result.current.applySettingsDraft({
          ...hook.result.current.createSettingsDraft(),
          fontSize,
        }),
      ),
    resize: () => window.dispatchEvent(new Event("resize")),
    terminate: () => act(() => hook.result.current.readerViewProps!.onContentProcessTerminated!()),
    jump: (percent: number) => act(() => hook.result.current.jumpToPercent(percent)),
    /** What the page said reaches the hook, and before it has answered the slider is moved. */
    hearsWhileJumping: (percent: number) =>
      act(async () => {
        const { readerViewProps, jumpToPercent } = hook.result.current;
        for (const raw of toHook.splice(0)) readerViewProps!.onMessage(raw);
        await jumpToPercent(percent);
      }),
    close: async () => {
      hook.unmount();
      for (let i = 0; i < 10; i++) await Promise.resolve();
      return book;
    },
  };
}

beforeEach(() => {
  installLayout();
  for (const target of [window, document]) {
    const add = target.addEventListener.bind(target);
    vi.spyOn(target, "addEventListener").mockImplementation(((...args: [string, never]) => {
      add(...args);
      undo.push(() => target.removeEventListener(...args));
    }) as never);
  }
});
afterEach(() => {
  cleanup();
  app._reset();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const BOOKS = [
  ["with a text model", MODEL_BOOK],
  ["with readings of its own", RUBY_BOOK],
] as const;

describe.each(BOOKS)("a book %s", (_kind, rawContent) => {
  test("control: opens at its place, and turns pages both ways", async () => {
    const reader = await open({ rawContent, charOffset: 700 });
    expect(placeOf(firstLine())).toBe(700);
    reader.next();
    await reader.settle();
    expect(placeOf(firstLine())).toBe(735);
    reader.back();
    reader.back();
    await reader.settle();
    expect(placeOf(firstLine())).toBe(665);
    expect((await reader.close()).charOffset).toBe(665);
  });

  test.each([0, 0.5, 0.95])("is on the page in pieces (at %f)", async (share) => {
    const reader = await open({ rawContent, charOffset: Math.round(TEXT.length * share) });
    const loaded = () => document.getElementById("page")!.textContent!.length;
    expect(loaded()).toBeLessThan(TEXT.length / 2);
    await reader.jump(20);
    await reader.settle();
    expect(loaded()).toBeLessThan(TEXT.length / 2);
    expect(placeOf(firstLine())).toBe(TEXT.length / 5);
    await reader.close();
  });

  test.each([0, 1, 2, 3, 4])(
    "opened %i lines off the pages of what is loaded, turns whole pages there and back",
    async (line) => {
      const opened = 700 + LINE * line;
      const reader = await open({ rawContent, charOffset: opened });
      const shown = [opened];
      // Past the end of what was loaded, more than once, and then past its start.
      for (let turned = 1; turned <= 9; turned++) {
        reader.next();
        await reader.settle();
        shown.push(placeOf(firstLine()));
      }
      expect(shown).toEqual(shown.map((_, turned) => opened + turned * PAGE));
      for (let turned = 8; turned >= -14; turned--) {
        reader.back();
        await reader.settle();
        expect(placeOf(firstLine())).toBe(opened + turned * PAGE);
      }
    },
  );

  test("the first page is the first one, however it was reached", async () => {
    const reader = await open({ rawContent, charOffset: 0 });
    reader.back();
    await reader.settle();
    expect(placeOf(firstLine())).toBe(0);
    reader.next();
    await reader.settle();
    expect(placeOf(firstLine())).toBe(PAGE);
    expect((await reader.close()).charOffset).toBe(PAGE);
  });

  test("1: is finished from the page that shows its end, and no sooner", async () => {
    for (let place = TEXT.length - PAGE * 3; place < TEXT.length; place += LINE) {
      const reader = await open({ rawContent, charOffset: place });
      const atEnd = shownText().includes(TEXT.at(-1)!);
      expect(atEnd).toBe(place >= TEXT.length - PAGE);
      const { readComplete = false } = await reader.close();
      expect({ place, readComplete }).toEqual({ place, readComplete: atEnd });
      vi.useRealTimers();
    }
  });

  test.each([0, 1, 2, 3, 4])(
    "1: is finished by turning pages to its end, from line %i",
    async (line) => {
      const reader = await open({ rawContent, charOffset: TEXT.length - PAGE * 4 + LINE * line });
      for (
        let i = 0;
        i < 4 && !document.querySelector<HTMLButtonElement>("#btn-next")!.disabled;
        i++
      ) {
        document.getElementById("btn-next")!.click();
        await reader.settle();
      }
      expect(shownText()).toContain(TEXT.at(-1));
      expect((await reader.close()).readComplete).toBe(true);
    },
  );

  test("2: finished elsewhere, does not write over a newer place on leaving", async () => {
    const reader = await open({ rawContent, charOffset: 1200, readComplete: true });
    Object.assign(reader.book, { charOffset: 300, readComplete: false });
    expect(await reader.close()).toMatchObject({ charOffset: 300, readComplete: false });
    expect(reader.saves.filter((save) => save.charOffset !== undefined)).toEqual([]);
  });

  test("2: a finished book whose place is converted is saved once, on opening", async () => {
    const reader = await open({ rawContent, charOffset: 1300, totalChars: 1, readComplete: true });
    expect(reader.saves).toEqual([expect.objectContaining({ isDerived: true })]);
    Object.assign(reader.book, { charOffset: 300 });
    expect(await reader.close()).toMatchObject({ charOffset: 300, readComplete: true });
  });

  test("2: is no longer finished once a page is turned back", async () => {
    const reader = await open({ rawContent, charOffset: TEXT.length - PAGE, readComplete: true });
    reader.back();
    await reader.settle();
    expect((await reader.close()).readComplete).toBe(false);
  });

  test("3: left at its very start after turning back is saved there", async () => {
    const reader = await open({ rawContent, charOffset: PAGE * 2 + LINE });
    for (let i = 0; i < 4; i++) {
      reader.back();
      await reader.settle();
    }
    expect(placeOf(shownText())).toBe(0);
    expect((await reader.close()).charOffset).toBe(0);
  });

  test("4: a repaint during a page turn goes to the page turned to", async () => {
    const reader = await open({ rawContent, charOffset: 700 }, { pageAnimations: true });
    reader.next();
    await reader.animate(60);
    reader.repaint();
    await reader.settle();
    await reader.animate(400);
    await reader.settle();
    expect(placeOf(firstLine())).toBe(735);
    expect((await reader.close()).charOffset).toBe(735);
  });

  test("5: a font change during a page turn goes to the page turned to", async () => {
    const reader = await open({ rawContent, charOffset: 700 }, { pageAnimations: true });
    reader.next();
    await reader.animate(60);
    reader.setFontSize(20);
    await reader.settle();
    await reader.animate(400);
    await reader.settle();
    expect(placeOf(firstLine())).toBe(735);
    expect((await reader.close()).charOffset).toBe(735);
  });

  test("5: a resize during a page turn goes to the page turned to", async () => {
    const reader = await open({ rawContent, charOffset: 700 }, { pageAnimations: true });
    reader.next();
    await reader.animate(60);
    reader.resize();
    await reader.settle();
    await reader.animate(400);
    await reader.settle();
    expect((await reader.close()).charOffset).toBe(735);
  });

  test("a repaint while the page is not displayed keeps the place", async () => {
    const reader = await open({ rawContent, charOffset: 700 });
    reader.back();
    await reader.settle();
    layout.hidden = true;
    reader.repaint();
    await reader.settle();
    layout.hidden = false;
    reader.resize();
    await reader.settle();
    expect(placeOf(firstLine())).toBe(665);
    expect((await reader.close()).charOffset).toBe(665);
  });

  test("a resize while the page is not displayed keeps the place", async () => {
    const reader = await open({ rawContent, charOffset: 700 });
    reader.next();
    await reader.settle();
    layout.hidden = true;
    reader.resize();
    layout.hidden = false;
    reader.resize();
    await reader.settle();
    expect(placeOf(firstLine())).toBe(735);
    expect((await reader.close()).charOffset).toBe(735);
  });

  test("a page turn that ends while the page is not displayed saves no other place", async () => {
    const reader = await open({ rawContent, charOffset: 700 }, { pageAnimations: true });
    reader.next();
    await reader.animate(60);
    layout.hidden = true;
    await reader.animate(400);
    await reader.settle();
    const { charOffset, readComplete } = await reader.close();
    expect({ charOffset, readComplete: !!readComplete }).toEqual({
      charOffset: 700,
      readComplete: false,
    });
  });

  test("the next page button is off at the end after turning back past the start", async () => {
    const short = rawContent.slice(0, rawContent.indexOf(TEXT[LINE * 12 - 1]) + 1);
    const reader = await open({
      rawContent: short,
      source: rawContent === RUBY_BOOK ? "aozora" : "import",
      totalChars: LINE * 12,
      charOffset: LINE * 2,
    });
    reader.back();
    for (let i = 0; i < 4; i++) reader.next();
    await reader.settle();
    expect(shownText()).toContain(TEXT[LINE * 12 - 1]);
    expect(document.querySelector<HTMLButtonElement>("#btn-next")!.disabled).toBe(true);
  });

  test("7: a page turned before a reload is laid out turns from where it goes", async () => {
    const reader = await open({ rawContent, charOffset: 700 });
    await reader.jump(50);
    reader.pageHears();
    const jumpedTo = TEXT.length / 2;
    reader.next();
    await reader.settle();
    expect(placeOf(firstLine())).toBe(jumpedTo + PAGE);
    expect((await reader.close()).charOffset).toBe(jumpedTo + PAGE);
  });

  test("7: nor is the book finished by it, from the last page loaded", async () => {
    const reader = await open({ rawContent });
    for (let i = 0; i < 3; i++) reader.next();
    await reader.jump(93);
    reader.pageHears();
    reader.next();
    await reader.settle();
    expect(shownText()).not.toContain(TEXT.at(-1));
    await reader.close();
    expect(reader.saves.some((save) => save.readComplete)).toBe(false);
  });

  describe("whose page was ended by the phone and starts again", () => {
    type Reader = Awaited<ReturnType<typeof open>>;
    const MOMENTS: [string, (reader: Reader) => unknown][] = [
      ["before its first frame", () => {}],
      ["once it is laid out", (reader) => reader.frame()],
      ["once it has said it is ready", (reader) => reader.hookHears()],
    ];
    const restarted = async (options?: Parameters<typeof open>[1]) => {
      const reader = await open({ rawContent, charOffset: 700 }, options);
      for (let i = 0; i < 2; i++) reader.next();
      await reader.animate(1000);
      await reader.settle();
      await reader.terminate();
      await reader.boot();
      return reader;
    };
    const LEFT_AT = 700 + 2 * PAGE;

    test.each(MOMENTS)("makes the turns made %s from the reader's place", async (_when, until) => {
      for (const [turns, pages] of [
        [["next"], 1],
        [["back"], -1],
        [["next", "next"], 2],
        [["next", "back"], 0],
      ] as const) {
        const reader = await restarted();
        await until(reader);
        for (const turn of turns) reader[turn]();
        await reader.settle();
        expect(placeOf(firstLine())).toBe(LEFT_AT + pages * PAGE);
        reader.next();
        await reader.settle();
        expect(placeOf(firstLine())).toBe(LEFT_AT + (pages + 1) * PAGE);
        expect((await reader.close()).charOffset).toBe(LEFT_AT + (pages + 1) * PAGE);
      }
    });

    test("makes a turn that was still moving from the reader's place", async () => {
      const reader = await restarted({ pageAnimations: true });
      reader.frame();
      reader.next();
      await reader.animate(50);
      await reader.settle();
      await reader.animate(1000);
      await reader.settle();
      expect(placeOf(firstLine())).toBe(LEFT_AT + PAGE);
      expect((await reader.close()).charOffset).toBe(LEFT_AT + PAGE);
    });

    test("goes where the slider was moved to, not a page on from there", async () => {
      const reader = await restarted();
      reader.next();
      await reader.hookHears();
      await reader.jump(50);
      await reader.settle();
      expect(placeOf(firstLine())).toBe(TEXT.length / 2);
    });

    test("nor if it was moved while the reader's place was still being rendered", async () => {
      const reader = await restarted();
      reader.next();
      await reader.hearsWhileJumping(50);
      await reader.settle();
      expect(placeOf(firstLine())).toBe(TEXT.length / 2);
    });

    test("stands on the page before a turn it was ended in, and turns whole pages", async () => {
      const reader = await open({ rawContent, charOffset: 700 }, { pageAnimations: true });
      reader.next();
      await reader.animate(100);
      await reader.terminate();
      await reader.boot();
      await reader.settle();
      expect(placeOf(firstLine())).toBe(700);
      reader.next();
      await reader.animate(1000);
      await reader.settle();
      expect(placeOf(firstLine())).toBe(700 + PAGE);
    });
  });

  test("is saved within a second of each page turn, however fast they follow", async () => {
    const reader = await open({ rawContent, charOffset: 700 });
    for (let turned = 1; turned <= 4; turned++) {
      reader.next();
      await reader.settle();
      await reader.animate(500);
    }
    expect(placeOf(firstLine())).toBeGreaterThan(700 + PAGE * 3);
    // No goodbye: a tab that is closed does not wait for what is saved then.
    expect(reader.book.charOffset).toBe(placeOf(firstLine()));
  });

  test("pages turned at one go are one save", async () => {
    const reader = await open({ rawContent, charOffset: 700 });
    for (let i = 0; i < 6; i++) {
      reader.next();
      await reader.settle();
    }
    expect(reader.saves).toEqual([]);
    await reader.animate(1000);
    expect(reader.saves.map((save) => save.charOffset)).toEqual([placeOf(firstLine())]);
  });

  test.each(["inactive", "background"] as const)(
    "is saved as the app becomes %s, without waiting",
    async (state) => {
      const reader = await open({ rawContent, charOffset: 700 });
      reader.next();
      await reader.settle();
      expect(reader.book.charOffset).toBe(700);
      reader.goTo(state);
      expect(reader.book.charOffset).toBe(700 + PAGE);
    },
  );

  test("is not saved in the background, on coming back or on leaving if no page was turned", async () => {
    const reader = await open({ rawContent, charOffset: 703 });
    Object.assign(reader.book, { charOffset: 1000 });
    reader.goTo("background");
    reader.goTo("active");
    await reader.settle();
    expect((await reader.close()).charOffset).toBe(1000);
    expect(reader.saves).toEqual([]);
  });

  test("goes to what a sync brought from another device", async () => {
    const reader = await open({ rawContent, charOffset: 700 });
    await reader.sync({ charOffset: 1050 });
    expect(placeOf(firstLine())).toBe(1050);
    reader.next();
    await reader.settle();
    expect((await reader.close()).charOffset).toBe(1050 + PAGE);
  });

  test("does not go anywhere if a page was turned here, or if the sync brought nothing", async () => {
    const reader = await open({ rawContent, charOffset: 700 });
    const opened = reader.hook.result.current.html;
    await reader.sync();
    reader.next();
    await reader.settle();
    await reader.sync({ charOffset: 1050 });
    expect(placeOf(firstLine())).toBe(700 + PAGE);
    expect(reader.hook.result.current.html).toBe(opened);
    expect(reader.book.charOffset).toBe(700 + PAGE);
  });

  test("shows its end on opening, which finishes it but is no edit", async () => {
    const reader = await open({ rawContent, charOffset: TEXT.length - PAGE });
    reader.goTo("background");
    await reader.settle();
    expect(reader.saves).toEqual([
      expect.objectContaining({ readComplete: true, isDerived: true }),
    ]);
    reader.back();
    await reader.settle();
    await reader.close();
    expect(reader.saves).toHaveLength(2);
    expect(reader.saves[1].isDerived).toBeUndefined();
  });

  test("a font size chosen while another place is opened stays", async () => {
    const reader = await open({ rawContent, charOffset: 700 });
    const release = reader.holdRecounts();
    Object.assign(reader.book, { charOffset: 1050, totalChars: 1 });
    reader.readAgain();
    await reader.think();
    reader.setFontSize(20);
    release();
    await reader.think();
    expect(reader.hook.result.current).toMatchObject({ fontSize: 20 });
    expect(reader.hook.result.current.html).toContain("font-size: 20px");
  });

  test("stays with a page turned while what a sync brought is being opened", async () => {
    const reader = await open({ rawContent, charOffset: 700 });
    const release = reader.holdRecounts();
    Object.assign(reader.book, { charOffset: 1050, totalChars: 1 });
    reader.readAgain();
    await reader.think();
    reader.next();
    await reader.settle();
    await reader.animate(1000);
    expect(reader.book.charOffset).toBe(700 + PAGE);
    const opened = reader.hook.result.current.html;
    release();
    await reader.settle();
    expect(reader.hook.result.current.html).toBe(opened);
    expect((await reader.close()).charOffset).toBe(700 + PAGE);
  });

  test.each(["before", "after"])(
    "does not go back to a place read %s a page turn",
    async (when) => {
      const reader = await open({ rawContent, charOffset: 700 });
      const release = reader.holdLoads();
      // Before the turn is saved in either case.
      if (when === "before") reader.readAgain();
      reader.next();
      await reader.settle();
      if (when === "after") reader.readAgain();
      await reader.animate(1000);
      expect(reader.book.charOffset).toBe(700 + PAGE);
      release();
      await reader.settle();
      expect(placeOf(firstLine())).toBe(700 + PAGE);
    },
  );
});

test("a download that ends in blank lines ends on the page with its last text", async () => {
  // As it was stored: the line breaks after the text are counted.
  const book = {
    source: "aozora",
    rawContent: RUBY_BOOK + "<br />\r\n".repeat(12),
    totalChars: TEXT.length + 12,
  } as const;
  for (let line = 0; line < 5; line++) {
    const reader = await open({
      ...book,
      charOffset: TEXT.length - PAGE * 2 - LINE * line,
    });
    const next = document.querySelector<HTMLButtonElement>("#btn-next")!;
    for (let i = 0; i < 9 && !next.disabled; i++) {
      expect(shownText()).not.toContain(TEXT.at(-1));
      next.click();
      await reader.settle();
    }
    expect(shownText()).toContain(TEXT.at(-1));
    expect(await reader.close()).toMatchObject({
      readComplete: true,
      totalChars: TEXT.length + 12,
    });
    vi.useRealTimers();
  }
  // A place that was saved on the empty page there was.
  await open({ ...book, charOffset: TEXT.length + 3 });
  expect(shownText()).toContain(TEXT.at(-1));
});

describe("a book source that is still to come", () => {
  const openWith = (source: ReaderBookSource | null) =>
    renderHook(
      ({ bookSource }) =>
        useJapaneseReader({
          bookId: "b1",
          bookSource,
          backend: BACKEND,
          settings: SETTINGS,
          settingsActions: SETTINGS_ACTIONS,
          isDark: true,
        }),
      { initialProps: { bookSource: source } },
    );
  const think = () =>
    act(async () => {
      for (let i = 0; i < 50; i++) await Promise.resolve();
    });
  test("a book's font size is known as soon as the book is", async () => {
    const list = () => new Promise<Map<string, string>>(() => {});
    const furiganaPins = { list, set: vi.fn(), clear: vi.fn(), clearAll: vi.fn() };
    const backend = { ...BACKEND, furiganaPins };
    const bookSource = holding({ ...BOOK, fontSize: 30 });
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
    await think();
    expect(hook.result.current.html).toBeNull();
    expect(hook.result.current.createSettingsDraft().fontSize).toBe(30);
  });
  const holding = (book: ReaderBookRecord | null): ReaderBookSource => ({
    loadBook: async () => book,
    saveProgress: async () => {},
  });
  const BOOK: ReaderBookRecord = {
    id: "b1",
    title: "t",
    source: "import",
    rawContent: MODEL_BOOK,
    charOffset: 700,
    totalChars: TEXT.length,
    fontSize: 10,
  };

  test("is waited for, and the book then opens at its place", async () => {
    const hook = openWith(null);
    await think();
    expect(hook.result.current).toMatchObject({ missingBook: false, html: null });
    expect(hook.result.current.loadingState.visible).toBe(true);
    hook.rerender({ bookSource: holding({ ...BOOK }) });
    await think();
    expect(hook.result.current).toMatchObject({ missingBook: false, book: { charOffset: 700 } });
    expect(hook.result.current.html).not.toBeNull();
  });

  test("can turn out not to have the book", async () => {
    const hook = openWith(null);
    hook.rerender({ bookSource: holding(null) });
    await think();
    expect(hook.result.current.missingBook).toBe(true);
  });

  test("decides, not the one it took the place of", async () => {
    let answer = (_: ReaderBookRecord | null) => {};
    const closed = { ...holding(null), loadBook: () => new Promise<any>((r) => (answer = r)) };
    const hook = openWith(closed);
    hook.rerender({ bookSource: null });
    answer(null);
    await think();
    expect(hook.result.current.missingBook).toBe(false);
  });

  test("a book still being opened is not saved in the background", async () => {
    const saves: unknown[] = [];
    const list = () => new Promise<Map<string, string>>(() => {});
    const furiganaPins = { list, set: vi.fn(), clear: vi.fn(), clearAll: vi.fn() };
    const backend = { ...BACKEND, furiganaPins };
    const bookSource = {
      ...holding({ ...BOOK }),
      saveProgress: async (p: unknown) => void saves.push(p),
    };
    renderHook(() =>
      useJapaneseReader({
        bookId: "b1",
        bookSource,
        backend,
        settings: SETTINGS,
        settingsActions: SETTINGS_ACTIONS,
        isDark: true,
      }),
    );
    await think();
    app._simulateChange("background");
    await think();
    expect(saves).toEqual([]);
  });
});

test("a resize during the turn to the last page loaded still loads the next", async () => {
  const reader = await open({}, { pageAnimations: true });
  reader.next();
  reader.next();
  reader.next();
  await reader.animate(60);
  reader.resize();
  await reader.settle();
  await reader.animate(400);
  await reader.settle();
  const lastShown = shownText().at(-1)!;
  reader.next();
  await reader.animate(400);
  await reader.settle();
  expect(placeOf(firstLine())).toBe(TEXT.indexOf(lastShown) + 1);
});

test("the end arriving while the page is not displayed does not finish the book", async () => {
  const reader = await open({ charOffset: TEXT.length - PAGE * 6 });
  for (let i = 0; i < 3; i++) reader.next();
  await reader.think();
  await reader.hookHears();
  layout.hidden = true;
  await reader.settle();
  expect((await reader.close()).readComplete ?? false).toBe(false);
});

test("a repaint while a highlight at the edge is brought into view keeps the place", async () => {
  Range.prototype.getClientRects = () => [] as never;
  Element.prototype.scrollTo = function (this: Element, to?: unknown) {
    this.scrollLeft = (to as ScrollToOptions).left!;
  } as never;
  const reader = await open({ rawContent: RUBY_BOOK, charOffset: 700 });
  reader.next();
  await reader.settle();
  const highlight = { type: "highlight", placementId: 1, start: 765, length: 10 };
  window.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(highlight) }));
  expect(placeOf(firstLine())).toBe(742);
  reader.repaint();
  await reader.settle();
  expect((await reader.close()).charOffset).toBe(735);
});

describe("9: earlier pages arriving", () => {
  /** Turned back until the hook has sent what comes before, which is yet to be handled. */
  async function openWithEarlierComing({ pageAnimations = false } = {}) {
    const reader = await open({ charOffset: 1050 }, { pageAnimations });
    const turnBack = async () => {
      reader.back();
      await reader.animate(400);
    };
    for (let i = 0; i < 9; i++) {
      await turnBack();
      await reader.hookHears();
    }
    return { reader, place: placeOf(firstLine()) };
  }

  test("before a font change is laid out does not move the page", async () => {
    const { reader, place } = await openWithEarlierComing();
    window.dispatchEvent(
      new MessageEvent("message", {
        data: JSON.stringify({ type: "setFontSize", size: 10, lineHeight: "20px" }),
      }),
    );
    await reader.settle();
    expect(placeOf(firstLine())).toBe(place);
    expect((await reader.close()).charOffset).toBe(place);
  });

  test("during a page turn does not move it", async () => {
    const { reader, place } = await openWithEarlierComing({ pageAnimations: true });
    reader.next();
    await reader.animate(60);
    await reader.settle();
    await reader.animate(400);
    await reader.settle();
    expect(placeOf(firstLine())).toBe(place + PAGE);
    expect((await reader.close()).charOffset).toBe(place + PAGE);
  });

  test("on a page partly blank before them is the place from then on", async () => {
    const reader = await open({ charOffset: 1050 - LINE * 2 });
    const opened = placeOf(firstLine());
    // To the start of what is loaded before the hook has heard of any turn.
    for (let i = 0; i < 12; i++) reader.back();
    expect(firstLine()).toBe("");
    const lastShown = shownText().at(-1);
    await reader.settle();
    const place = placeOf(firstLine());
    expect((opened - place) % PAGE).toBe(0);
    expect(shownText().at(-1)).toBe(lastShown);
    reader.resize();
    await reader.settle();
    expect(placeOf(firstLine())).toBe(place);
    expect((await reader.close()).charOffset).toBe(place);
  });

  test("does not move a page that starts off the grid", async () => {
    const reader = await open({ charOffset: 1050 - LINE * 2 });
    // To the start of what is loaded, which is padded to line up, and on by one.
    for (let i = 0; i < 12; i++) reader.back();
    reader.next();
    const shown = shownText();
    await reader.settle();
    expect(shownText()).toBe(shown);
  });
});

describe("a novel in pieces, with readings of its own", () => {
  const WORD = "山犬";
  /** As Aozora has one: readings, indents, headings, blank lines. But for WORD no kanji is there twice. */
  const NOVEL = (() => {
    let code = 0x4e00;
    const kanji = (length: number) => {
      let text = "";
      for (; text.length < length; code++)
        if (!WORD.includes(String.fromCharCode(code))) text += String.fromCharCode(code);
      return text;
    };
    const ruby = () => `<ruby><rb>${kanji(2)}</rb><rp>（</rp><rt>よみ</rt><rp>）</rp></ruby>`;
    const line = (text: string) => `${text}<br />\n`;
    return Array.from({ length: 200 }, (_, i) => {
      if (i % 40 === 7)
        return line(`<div class="jisage_3"><h3 class="o-midashi">${kanji(4)}</h3></div>\n`);
      if (i % 40 === 12)
        return `<div class="jisage_2">\n${[9, 15, 30].map((n) => line(kanji(n))).join("")}</div>\n`;
      if (i % 5 === 4) return line(`　${kanji(i % 13)}で${WORD}が${ruby()}いた。`);
      if (i % 17 === 3) return line("") + line(`　${kanji(60 + (i % 5) * 20)}${ruby()}`);
      return line(`　${kanji(3 + (i % 23))}${ruby()}${kanji(i % 6)}`);
    }).join("");
  })();
  const { totalChars } = parseStoredBook("aozora", NOVEL);
  /** What a place counts. */
  const COUNTED = NOVEL.replace(/<rt>.*?<\/rt>|<[^>]*>/g, "");
  const isThereOnce = (char: string) => /\p{Script=Han}/u.test(char) && !WORD.includes(char);
  const kanjiOf = (text: string) => [...text].filter(isThereOnce).join("");
  const ALL = kanjiOf(COUNTED);

  const openNovel = (backend?: JapaneseReaderBackend) =>
    open({ rawContent: NOVEL, source: "aozora", totalChars }, { backend });
  const isOff = (button: string) => {
    const { disabled, ariaDisabled } = document.querySelector<HTMLButtonElement>(button)!;
    return disabled || ariaDisabled === "true";
  };
  const loaded = () => document.getElementById("page")!.textContent!.length;

  /** A dictionary with WORD alone, which is saved. */
  function withWordSaved(): JapaneseReaderBackend {
    const db = new Database(":memory:");
    db.exec(`
      CREATE TABLE entries (id INTEGER PRIMARY KEY, common INTEGER, jlpt_level INTEGER);
      CREATE TABLE kanji (id INTEGER PRIMARY KEY, entry_id INTEGER, text TEXT, common INTEGER, tags TEXT);
      CREATE TABLE kana (id INTEGER PRIMARY KEY, entry_id INTEGER, text TEXT);
      CREATE TABLE senses (id INTEGER PRIMARY KEY, entry_id INTEGER, part_of_speech TEXT, misc TEXT);
      CREATE TABLE kanji_characters (literal TEXT, readings_on TEXT, readings_kun TEXT, nanori TEXT);
      INSERT INTO entries VALUES (1, 1, 3);
      INSERT INTO kanji VALUES (1, 1, '${WORD}', 1, NULL);
      INSERT INTO kana VALUES (1, 1, 'やまいぬ');
      INSERT INTO senses VALUES (1, 1, '["n"]', NULL);
    `);
    const dictDb: ReaderSqlDb = {
      getAllAsync: async <T,>(sql: string, params: unknown[] = []) =>
        db.prepare(sql).all(...params) as T[],
      getFirstAsync: async <T,>(sql: string, params: unknown[] = []) =>
        (db.prepare(sql).get(...params) as T) ?? null,
    };
    return { dictDb, bookmarks: { version: "1", hasEntryId: (id) => id === 1 } };
  }
  /** That WORD is marked wherever it is on the page, and nothing else. */
  function expectMarksOnWord() {
    const page = document.getElementById("page")!;
    const marked = [...page.querySelectorAll(".bookmarked-word")].map((each) => each.textContent);
    expect(marked.length).toBeGreaterThan(3);
    expect(marked).toEqual(Array(page.textContent!.split(WORD).length - 1).fill(WORD));
  }

  test.each([7, 10, 16])(
    "has each line once, read to its end and back at size %i",
    async (size) => {
      const reader = await openNovel();
      await reader.setFontSize(size);
      await reader.settle();
      const there = [kanjiOf(shownText())];
      while (!isOff("#btn-next")) {
        reader.next();
        await reader.settle();
        there.push(kanjiOf(shownText()));
      }
      expect(there.join("")).toBe(ALL);
      expect(there.length).toBeGreaterThan(40);
      const back = there.slice(-1);
      while (!isOff("#btn-prev")) {
        reader.back();
        await reader.settle();
        back.unshift(kanjiOf(shownText()));
      }
      expect(back.join("")).toBe(ALL);
      await reader.close();
    },
  );

  test("goes on in both directions after a jump to 95 percent", async () => {
    const reader = await openNovel();
    await reader.jump(95);
    await reader.settle();
    const landed = kanjiOf(shownText());
    const atFirst = loaded();
    let read = landed;
    while (!isOff("#btn-next")) {
      reader.next();
      await reader.settle();
      read += kanjiOf(shownText());
    }
    expect(ALL.endsWith(read)).toBe(true);

    await reader.jump(95);
    await reader.settle();
    expect(kanjiOf(shownText())).toBe(landed);
    read = landed;
    for (let turned = 0; turned < 45; turned++) {
      reader.back();
      await reader.settle();
      read = kanjiOf(shownText()) + read;
    }
    expect(loaded()).toBeGreaterThan(atFirst * 2);
    expect(ALL).toContain(read);
    await reader.close();
  });

  test("a tap, a drag and a mark are on the right characters, pieces further on", async () => {
    const reader = await openNovel(withWordSaved());
    const first = loaded();
    for (let pieces = 1, before = first; pieces < 5; before = loaded()) {
      reader.next();
      await reader.settle();
      if (loaded() > before) pieces++;
    }

    const page = document.getElementById("page")!;
    const sent: { type: string; text: string; tapOffset: number; place: number }[] = [];
    vi.stubGlobal("ReactNativeWebView", {
      postMessage: (raw: string) => sent.push(JSON.parse(raw)),
    });
    const said = (type: string) => sent.splice(0).find((message) => message.type === type)!;
    document.caretRangeFromPoint = caretFromPoint;
    document.elementFromPoint = () => page;
    Range.prototype.getClientRects = function () {
      return [this.getBoundingClientRect()] as unknown as DOMRectList;
    };
    const mouse = (type: string, { x, y }: { x: number; y: number }) =>
      document
        .getElementById("content")!
        .dispatchEvent(new MouseEvent(type, { bubbles: true, buttons: 1, clientX: x, clientY: y }));
    const shown = [...layOut().lines]
      .flatMap(([node, lines]) =>
        lines.map((line, i) => ({ char: node.textContent![i], node, i, line })),
      )
      .filter(({ line }) => line >= 0)
      .map((each) => ({ ...each, point: pointOn(each.node, each.i, 0.25) }))
      .filter(({ point }) => point.x > 0 && point.x < page.getBoundingClientRect().width);
    const tried = { taps: 0, drags: 0 };
    for (const [i, { char, line, point }] of shown.entries()) {
      if (!isThereOnce(char)) continue;
      const place = COUNTED.indexOf(char);
      expect(place).toBeGreaterThan(first);
      mouse("click", point);
      const tap = said("tap");
      expect([tap.text[tap.tapOffset], tap.place]).toEqual([char, place]);
      tried.taps++;
      const end = shown[i + 3];
      if (end?.line !== line) continue;
      for (const [type, at] of [
        ["mousedown", point],
        ["mousemove", end.point],
        ["mouseup", end.point],
      ] as const)
        mouse(type, at);
      await reader.animate(60);
      const drag = said("selection");
      const dragged = shown.slice(i, i + 3).map((each) => each.char);
      expect([drag.text, drag.place]).toEqual([dragged.join(""), place]);
      tried.drags++;
    }
    expect(Math.min(tried.taps, tried.drags)).toBeGreaterThan(2);

    expectMarksOnWord();
    await reader.close();
  });

  describe("lets go of pages that were read long ago", () => {
    /** Turns `count` pages, and gives what each showed. What is let go of goes after the turn. */
    async function read(
      reader: Awaited<ReturnType<typeof open>>,
      turn: "next" | "back",
      count = 1,
    ) {
      const pages = [];
      for (let turned = 0; turned < count; turned++) {
        reader[turn]();
        await reader.settle();
        const shown = shownText();
        pages.push(kanjiOf(shown));
        await reader.animate(1);
        await reader.settle();
        expect(shownText()).toBe(shown);
      }
      return pages;
    }
    const BOOKS_TO_READ = [
      ["with readings of its own", NOVEL, "aozora"],
      ["without", COUNTED.replace(/（）/g, "").replace(/\n+/g, "\n"), "import"],
      // Such a paragraph is cut between its sentences, and each part has lines of its own.
      [
        "with long paragraphs",
        [...kanjiOf(COUNTED)]
          .map(
            (char, i) => char + (i % 29 === 9 || i % 31 === 0 ? "。" : "") + (i % 2200 ? "" : "\n"),
          )
          .join(""),
        "import",
      ],
    ] as const;

    test.each(BOOKS_TO_READ)(
      "and has them again as one turns back: a book %s",
      async (_, rawContent, source) => {
        const reader = await open({ rawContent, source, totalChars: 0 });
        const first = kanjiOf(shownText());
        let most = 0;
        const there = [first];
        for (let turned = 0; turned < 90; turned++) {
          there.push(...(await read(reader, "next")));
          most = Math.max(most, loaded());
        }
        expect(there.join("")).toBe(
          kanjiOf(rawContent.replace(/<rt>.*?<\/rt>|<[^>]*>/g, "")).slice(0, there.join("").length),
        );
        // 40 pages of up to 35 characters, and what is loaded ahead.
        expect(most).toBeLessThan(40 * 35 + 400);
        const back = await read(reader, "back", 90);
        expect(back.reverse()).toEqual(there.slice(0, -1));
        expect((await reader.close()).charOffset).toBe(0);
      },
    );

    test("but not of the last twenty, which are there without being sent again", async () => {
      const reader = await openNovel();
      const { state } = await import("../../reader-webview/src/state");
      const behind = [];
      for (let turned = 0; turned < 80; turned++) {
        await read(reader, "next");
        behind.push(-state.pageEl!.scrollLeft / state.columnWidth);
      }
      expect(Math.max(...behind)).toBeLessThan(41);
      expect(Math.min(...behind.slice(20))).toBeGreaterThanOrEqual(20);
      const before = loaded();
      await read(reader, "back", 17);
      expect(loaded()).toBe(before);
      await reader.close();
    });

    test("and marks the words on those that come again, where a tap finds its place", async () => {
      const reader = await openNovel(withWordSaved());
      await read(reader, "next", 70);
      expectMarksOnWord();
      await read(reader, "back", 60);
      expectMarksOnWord();
      const { placeOfChar } = await import("../../reader-webview/src/text");
      const page = document.getElementById("page")!.cloneNode(true) as HTMLElement;
      page.querySelectorAll("rt, rp").forEach((each) => each.remove());
      for (const [i, char] of [...page.textContent!].entries())
        if (isThereOnce(char)) expect(placeOfChar(i)).toBe(COUNTED.indexOf(char));
      await reader.close();
    });

    test("and not during a drag", async () => {
      const reader = await openNovel();
      await read(reader, "next", 39);
      const { state } = await import("../../reader-webview/src/state");
      const at = loaded();
      reader.next();
      await reader.settle();
      state.dragMode = "selecting";
      await reader.animate(1);
      expect(loaded()).toBeGreaterThanOrEqual(at);
      state.dragMode = "idle";
      await read(reader, "next");
      expect(loaded()).toBeLessThan(at);
      await reader.close();
    });

    test("and not while a word is highlighted", async () => {
      const reader = await openNovel();
      await read(reader, "next", 39);
      const { applyHighlight, clearHighlight } = await import("../../reader-webview/src/highlight");
      const { state } = await import("../../reader-webview/src/state");
      const at = loaded();
      state.lastTapCharOffset = state.sliceCharOffset + 5;
      applyHighlight(0, 2);
      await read(reader, "next", 5);
      expect(loaded()).toBeGreaterThanOrEqual(at);
      expect(document.querySelector(".highlight")).not.toBeNull();
      clearHighlight();
      await read(reader, "next");
      expect(loaded()).toBeLessThan(at);
      await reader.close();
    });
  });
});
