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
// The timers here stand still, and the clock does not: it would pause and never go on.
vi.mock("./give-way", () => ({ givingWay: () => () => undefined }));
vi.mock("react-native", async () => ({
  ...(await vi.importActual<object>("../../../test/__mocks__/react-native")),
  Dimensions: { get: () => ({ width: 132, height: 152 }) },
}));

import { parseStoredBook } from "@tradersamwise/jiten-reader-core";
import {
  caretFromPoint,
  firstLine,
  installLayout,
  layOut,
  layout,
  pointOn,
  shownText,
} from "../../../test/vertical-layout";
import type { JapaneseReaderBackend, ReaderBookSource, ReaderSqlDb } from "./backend";
import type { ReaderBookRecord } from "./types";
import {
  useJapaneseReader,
  type JapaneseReaderSettings,
  type UseJapaneseReaderOptions,
} from "./use-japanese-reader";

const rendering = vi.hoisted(() => ({ fails: false }));
vi.mock("@tradersamwise/jiten-reader-core", async (importActual) => {
  const core = await importActual<typeof import("@tradersamwise/jiten-reader-core")>();
  const bookTextToHtml: typeof core.bookTextToHtml = (...args) => {
    if (rendering.fails) throw new Error("no room");
    return core.bookTextToHtml(...args);
  };
  return { ...core, bookTextToHtml };
});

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
    onPartFailed,
  }: {
    pageAnimations?: boolean;
    backend?: JapaneseReaderBackend;
    onPartFailed?: UseJapaneseReaderOptions["onPartFailed"];
  } = {},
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
        onPartFailed,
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
    const parsed = new DOMParser().parseFromString(html, "text/html");
    document.body.innerHTML = parsed.body.innerHTML;
    // jsdom keeps every element that has an id, until it is taken out of its document.
    parsed.documentElement.remove();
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

/** At the end of the book it can be pressed, and says so. */
const isNextOff = () =>
  document.querySelector("#btn-next")!.matches(":disabled, [aria-disabled=true]");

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

  test("tells of each try to turn past the last page, and of no turn before it", async () => {
    const reader = await open({ rawContent, charOffset: TEXT.length - PAGE * 2 - LINE });
    const times = () => reader.hook.result.current.timesPastEnd;
    for (let i = 0; i < 9 && !isNextOff(); i++) {
      reader.next();
      await reader.settle();
      expect(times()).toBe(0);
    }
    expect(shownText()).toContain(TEXT.at(-1));
    reader.next();
    await reader.settle();
    expect(times()).toBe(1);
    await act(async () => document.getElementById("btn-next")!.click());
    await reader.settle();
    expect(times()).toBe(2);
    expect(shownText()).toContain(TEXT.at(-1));
  });

  test("measures by one range, as a browser has each to keep up to date at the next jump", async () => {
    const reader = await open({ rawContent, charOffset: TEXT.length - PAGE });
    const make = vi.spyOn(document, "createRange");
    // With its end still in another text, a WebKit before June 2026 goes through all behind both.
    const { setStart } = Range.prototype;
    let across = 0;
    vi.spyOn(Range.prototype, "setStart").mockImplementation(function (this: Range, node, at) {
      if (this.endContainer !== node && this.endContainer !== document) across++;
      setStart.call(this, node, at);
    });
    for (const percent of [1, 100, 50]) {
      await reader.jump(percent);
      await reader.settle();
      reader.back();
      await reader.settle();
    }
    expect(make.mock.calls.length).toBeLessThan(10);
    expect(across).toBeLessThan(10);
    await reader.close();
  });

  test("offers the way back from a jump until three pages were turned since", async () => {
    const reader = await open({ rawContent, charOffset: 700 });
    const { result } = reader.hook;
    const jump = async (percent: number) => {
      await act(() => result.current.jumpToPercent(percent));
      await reader.settle();
    };
    expect(result.current.wayBack).toBeNull();
    await jump(30);
    const percent = ((700 / TEXT.length) * 100).toFixed(1);
    expect(result.current.wayBack).toBe(percent);
    await jump(60);
    reader.next();
    await reader.settle();
    reader.back();
    await reader.settle();
    expect(result.current.wayBack).toBe(percent);
    await act(() => result.current.goWayBack());
    await reader.settle();
    expect(placeOf(firstLine())).toBe(700);
    expect(result.current.wayBack).toBeNull();

    await jump(30);
    for (let turned = 1; turned <= 3; turned++) {
      reader.next();
      await reader.settle();
      expect(result.current.wayBack).toBe(turned < 3 ? percent : null);
    }
    await reader.close();
  });

  test("the word at the end goes as soon as the page is another", async () => {
    const reader = await open({ rawContent, charOffset: TEXT.length - PAGE });
    const { result } = reader.hook;
    reader.next();
    await reader.settle();
    expect(result.current.timesPastEnd).toBeGreaterThan(0);
    expect(new Set(reader.saves.map((save) => save.charOffset))).toEqual(
      new Set([TEXT.length - PAGE]),
    );
    reader.back();
    await reader.settle();
    expect(result.current.timesPastEnd).toBe(0);
  });

  test("a try to go on finishes a book that was opened at its end", async () => {
    const reader = await open({ rawContent, charOffset: TEXT.length - PAGE, readComplete: false });
    reader.next();
    await reader.settle();
    expect(reader.saves.at(-1)).toMatchObject({ readComplete: true });
  });

  test("a finished book is finished again on the way back from a jump", async () => {
    // Finished on a larger screen, where the end was on this page.
    const charOffset = TEXT.length - PAGE * 2;
    const reader = await open({ rawContent, charOffset, readComplete: true });
    for (const percent of [100, 30]) {
      await act(() => reader.hook.result.current.jumpToPercent(percent));
      await reader.settle();
    }
    await act(() => reader.hook.result.current.goWayBack());
    await reader.settle();
    expect(await reader.close()).toMatchObject({ charOffset, readComplete: true });
  });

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
      for (let i = 0; i < 4 && !isNextOff(); i++) {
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
    expect(isNextOff()).toBe(true);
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

test.each([0, 700, TEXT.length - PAGE])(
  "a book with pictures has the words for each once, opened at %i and read both ways",
  async (charOffset) => {
    const note = (i: number) => `［＃${i}番の図（fig.png）入る］`;
    // On lines of their own, before the text of a line and after it.
    const rawContent = LINES.map((line, i) =>
      i % 3 ? line : [`${line}\n${note(i)}`, `${note(i)}${line}`, `${line}${note(i)}`][(i / 3) % 3],
    ).join("\n");
    const all = LINES.flatMap((_, i) => (i % 3 ? [] : [`[picture: ${i}番の図]`]));
    const reader = await open({ rawContent, charOffset });
    const check = () => {
      const shown = [...document.querySelectorAll<HTMLElement>("#page .picture")].map(
        ({ dataset }) => dataset.words!,
      );
      const from = all.indexOf(shown[0]);
      expect(shown.length).toBeGreaterThan(0);
      expect(shown).toEqual(all.slice(from, from + shown.length));
    };
    check();
    for (const turn of [reader.next, reader.back]) {
      for (let turned = 0; turned < 12; turned++) {
        const before = placeOf(firstLine());
        turn();
        await reader.settle();
        check();
        expect(Math.abs(placeOf(firstLine()) - before) % LINE).toBe(0);
      }
    }
    await reader.close();
  },
);
test("a book that ends in a picture is finished and tells of its end", async () => {
  const rawContent = `${MODEL_BOOK}\n［＃挿絵（fig.png）入る］`;
  const reader = await open({ rawContent, charOffset: TEXT.length - PAGE * 3 });
  for (let i = 0; i < 9 && !isNextOff(); i++) {
    reader.next();
    await reader.settle();
  }
  reader.next();
  await reader.settle();
  expect(document.querySelectorAll("#page .picture")).toHaveLength(1);
  expect(reader.hook.result.current.timesPastEnd).toBeGreaterThan(0);
  expect(await reader.close()).toMatchObject({ readComplete: true, totalChars: TEXT.length });
});

test("the button for the next page tells of the end wherever the book was opened", async () => {
  const button = () => document.querySelector<HTMLButtonElement>("#btn-next")!;
  for (let before = PAGE; before <= PAGE * 10; before += LINE) {
    const reader = await open({ charOffset: TEXT.length - before });
    for (let i = 0; i < 12 && !isNextOff(); i++) {
      button().click();
      await reader.settle();
    }
    expect(shownText()).toContain(TEXT.at(-1));
    expect({ before, isOff: button().disabled }).toEqual({ before, isOff: false });
    button().click();
    await reader.settle();
    expect(reader.hook.result.current.timesPastEnd).toBeGreaterThan(0);
    await reader.close();
  }
});

test("a way back that is overtaken by a jump that fails is still there", async () => {
  const reader = await open({ charOffset: 700 });
  const { result } = reader.hook;
  await act(() => result.current.jumpToPercent(20));
  await reader.settle();
  await act(async () => {
    const back = result.current.goWayBack();
    rendering.fails = true;
    await Promise.allSettled([back, result.current.jumpToPercent(60)]);
    rendering.fails = false;
  });
  await reader.settle();
  expect(placeOf(firstLine())).toBe(280);
  expect(result.current.wayBack).toBe("50.0");
  await reader.close();
});

test("a way back that a repaint overtakes is gone once the page is there", async () => {
  /** The questions to the dictionary that wait, in their order, or null while none has to. */
  let waiting: (() => void)[] | null = null;
  const ask = async <T,>(answer: T) => {
    const queue = waiting;
    if (queue) await new Promise<void>((resolve) => queue.push(resolve));
    return answer;
  };
  const db = { getAllAsync: () => ask([]), getFirstAsync: () => ask(null) };
  const backend = { dictDb: db, extendedDb: db } as unknown as JapaneseReaderBackend;
  const reader = await open({ charOffset: 700 }, { backend });
  const { result } = reader.hook;
  await act(() => result.current.jumpToPercent(20));
  await reader.settle();
  const queue: (() => void)[] = (waiting = []);
  let back: Promise<void> | undefined;
  // Still being rendered as the readings change, which takes longer.
  act(() => void (back = result.current.goWayBack()));
  reader.repaint();
  await reader.think();
  expect(queue.length).toBeGreaterThan(0);
  while (queue.length > 0) {
    queue.shift()!();
    await reader.think();
  }
  waiting = null;
  await act(() => back!);
  await reader.settle();
  expect(placeOf(firstLine())).toBe(700);
  expect(result.current.wayBack).toBeNull();
  await reader.close();
});

test("a way back that fails is gone if the jump before it never landed", async () => {
  const reader = await open({ charOffset: 700 });
  const { result } = reader.hook;
  // To a place that is rendered anew.
  for (let turned = 0; turned < 2; turned++) {
    reader.next();
    await reader.settle();
  }
  let jump: Promise<void> | undefined;
  act(() => void (jump = result.current.jumpToPercent(5)));
  rendering.fails = true;
  await act(async () => {
    await expect(result.current.goWayBack()).rejects.toThrow("no room");
    await jump;
  });
  rendering.fails = false;
  await reader.settle();
  expect(placeOf(firstLine())).toBe(770);
  expect(result.current.wayBack).toBeNull();
  await reader.close();
});

test("of two jumps at once, the second fails: the page has not moved, and there is no way back", async () => {
  const reader = await open({ charOffset: 700 });
  const { result } = reader.hook;
  await act(async () => {
    const first = result.current.jumpToPercent(20);
    rendering.fails = true;
    const second = expect(result.current.jumpToPercent(60)).rejects.toThrow("no room");
    await Promise.allSettled([first, second]);
    rendering.fails = false;
  });
  await reader.settle();
  expect(placeOf(firstLine())).toBe(700);
  expect(result.current.wayBack).toBeNull();
  await reader.close();
});

test("back and on again at the end, before the page has moved, is at the end", async () => {
  const charOffset = TEXT.length - PAGE;
  const reader = await open({ charOffset }, { pageAnimations: true });
  reader.back();
  reader.next();
  await reader.settle();
  await reader.animate(600);
  await reader.settle();
  expect(placeOf(firstLine())).toBe(charOffset);
  expect(await reader.close()).toMatchObject({ charOffset, readComplete: true });
});

test("a jump that fails changes nothing about the way back", async () => {
  const reader = await open({ charOffset: 700 });
  const { result } = reader.hook;
  const turn = async () => {
    reader.next();
    await reader.settle();
  };
  const go = async (jump: () => Promise<void>, fails = false) => {
    rendering.fails = fails;
    await act(() => (fails ? expect(jump()).rejects.toThrow("no room") : jump()));
    rendering.fails = false;
    await reader.settle();
  };
  await go(() => result.current.jumpToPercent(20), true);
  expect(result.current.wayBack).toBeNull();
  await turn();
  await turn();
  await go(() => result.current.jumpToPercent(20));
  const wayBack = result.current.wayBack;
  expect(wayBack).toBe(((770 / TEXT.length) * 100).toFixed(1));
  await go(() => result.current.goWayBack(), true);
  expect(result.current.wayBack).toBe(wayBack);
  await go(() => result.current.goWayBack());
  expect(placeOf(firstLine())).toBe(770);
  expect(result.current.wayBack).toBeNull();
  await reader.close();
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
    for (let i = 0; i < 9 && !isNextOff(); i++) {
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

describe("a download that begins with a blank line, as Aozora's do", () => {
  const book = { rawContent: `<br />\n${RUBY_BOOK}`, source: "aozora" as const, totalChars: 0 };
  const isBackOff = () => document.querySelector<HTMLButtonElement>("#btn-prev")!.disabled;
  const turn = async (reader: Awaited<ReturnType<typeof open>>, way: "next" | "back") => {
    reader[way]();
    await reader.settle();
  };

  test("has no empty page before its first, opened again after a page on and back", async () => {
    const reader = await open(book);
    await turn(reader, "next");
    await turn(reader, "back");
    const { charOffset, totalChars } = await reader.close();
    // The line break has a place too. People have this one saved.
    expect(charOffset).toBe(1);
    cleanup();
    vi.useRealTimers();
    const again = await open({ ...book, charOffset, totalChars });
    const first = shownText();
    expect(first[0]).toBe(TEXT[0]);
    expect(isBackOff()).toBe(true);
    await turn(again, "back");
    expect(shownText()).toBe(first);
    await turn(again, "next");
    expect(shownText()[0]).toBe(TEXT[first.length]);
    expect(isBackOff()).toBe(false);
    await turn(again, "back");
    expect(shownText()).toBe(first);
    await again.close();
  });

  test.each([1, 2, 3, 4, 5])("nor for who leafs back to it from line %i on", async (line) => {
    const reader = await open({ ...book, charOffset: PAGE * 20 + LINE * line });
    let pages = "";
    for (let turned = 0; turned < 40 && !isBackOff(); turned++) {
      await turn(reader, "back");
      expect(shownText()).not.toBe("");
      pages = shownText() + pages;
    }
    expect(isBackOff()).toBe(true);
    expect(pages.startsWith(TEXT.slice(0, PAGE))).toBe(true);
    await reader.close();
  });

  test("but has the page with a picture that stands before its text", async () => {
    const img = '<img class="illustration" src="fig.png" alt="表紙" />';
    const reader = await open({
      ...book,
      rawContent: `<br />\n${img}${book.rawContent}`,
      charOffset: 2,
    });
    const { state } = await import("../../reader-webview/src/state");
    const shown = shownText();
    // Its words begin on the first line of what is loaded, and go on over the page.
    const wordsOn = (lines: number) =>
      new DOMRect(layout.contentWidth - state.pageEl!.scrollLeft - 20 * lines, 0, 20 * lines, 70);
    const picture = state.pageEl!.querySelector(".picture")!;
    picture.getClientRects = () => [wordsOn(1)] as unknown as DOMRectList;
    picture.getBoundingClientRect = () => wordsOn(20);
    reader.resize();
    await reader.settle();
    expect(isBackOff()).toBe(false);
    await turn(reader, "back");
    expect(shownText()).not.toBe(shown);
    expect(isBackOff()).toBe(true);
    await reader.close();
  });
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
    while (firstLine() !== "") reader.back();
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

describe("a selection that text arrives in front of meanwhile", () => {
  const pointer = {
    mouse: (type: "down" | "move" | "up", { x, y }: { x: number; y: number }) =>
      new MouseEvent(`mouse${type}`, { clientX: x, clientY: y, buttons: type === "up" ? 0 : 1 }),
    finger: (type: "down" | "move" | "up", { x, y }: { x: number; y: number }) => {
      const event = new Event({ down: "touchstart", move: "touchmove", up: "touchend" }[type]);
      const touches = [{ clientX: x, clientY: y }];
      return Object.assign(event, {
        touches: type === "up" ? [] : touches,
        changedTouches: touches,
      });
    },
  };

  test.each(["mouse", "finger"] as const)("is what was selected, by %s", async (by) => {
    document.caretRangeFromPoint = caretFromPoint;
    document.elementFromPoint = () => document.getElementById("page");
    Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
    const reader = await open({ charOffset: PAGE * 32 });
    const { state } = await import("../../reader-webview/src/state");
    while (state.currentPage > 6) {
      reader.back();
      await reader.settle();
    }
    const start = state.sliceCharOffset;
    // The page has told of this turn, and the hook has yet to hear it.
    reader.back();
    const shown = shownText();
    const from = TEXT.indexOf(shown[8]);
    const send = (type: "down" | "move" | "up", place: number) => {
      for (const [node, lines] of layOut().lines)
        for (const i of lines.keys())
          if (node.textContent![i] === TEXT[place])
            state.contentEl!.dispatchEvent(pointer[by](type, pointOn(node, i, 0.2)));
    };
    const said: Record<string, unknown>[] = [];
    const { ReactNativeWebView: hears } = window as unknown as {
      ReactNativeWebView: { postMessage: (raw: string) => void };
    };
    const { postMessage } = hears;
    hears.postMessage = (raw) => {
      said.push(JSON.parse(raw));
      postMessage(raw);
    };
    send("down", from);
    send("move", from + 3);
    await reader.settle();
    expect(state.sliceCharOffset).toBeLessThan(start);
    expect(shownText()).toBe(shown);
    send("move", from + 5);
    send("up", from + 5);
    expect(said.find(({ type }) => type === "selection")).toMatchObject({
      text: TEXT.slice(from, from + 5),
      place: from,
    });
    await reader.close();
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
    /** In lines of their own, before the text of a line and after it, also where a piece begins. */
    const withPicture = (text: string, i: number) => {
      const img = `<img class="illustration" src="fig${i}.png" alt="${i}番の図" />`;
      return [line(img) + line(text), line(img + text), line(text + img), line(text)][i % 4];
    };
    return Array.from({ length: 200 }, (_, i) => {
      if (i % 40 === 7)
        return line(`<div class="jisage_3"><h3 class="o-midashi">${kanji(4)}</h3></div>\n`);
      if (i % 40 === 12)
        return `<div class="jisage_2">\n${[9, 15, 30].map((n) => line(kanji(n))).join("")}</div>\n`;
      if (i % 5 === 4) return line(`　${kanji(i % 13)}で${WORD}が${ruby()}いた。`);
      if (i % 17 === 3) return line("") + line(`　${kanji(60 + (i % 5) * 20)}${ruby()}`);
      return withPicture(`　${kanji(3 + (i % 23))}${ruby()}${kanji(i % 6)}`, i);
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
  const isBackOff = () => document.querySelector("#btn-prev")!.matches(":disabled");
  const PICTURES = Array.from(NOVEL.matchAll(/alt="(.*?)"/g), ([, words]) => `[picture: ${words}]`);
  /** That what is loaded has the words of each picture in it once, in order. */
  function expectPicturesOnce() {
    const shown = [...document.querySelectorAll<HTMLElement>("#page .picture")];
    const words = shown.map(({ dataset }) => dataset.words!);
    const from = PICTURES.indexOf(words[0]);
    expect(words.length).toBeGreaterThan(0);
    expect(words).toEqual(PICTURES.slice(from, from + words.length));
  }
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
      while (!isNextOff()) {
        reader.next();
        await reader.settle();
        there.push(kanjiOf(shownText()));
        expectPicturesOnce();
      }
      expect(there.join("")).toBe(ALL);
      expect(document.querySelectorAll("#page .picture")).toHaveLength(PICTURES.length);
      expect(there.length).toBeGreaterThan(40);
      const back = there.slice(-1);
      while (!isBackOff()) {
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
    while (!isNextOff()) {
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
      expectPicturesOnce();
    }
    expect(loaded()).toBeGreaterThan(atFirst * 2);
    expect(ALL).toContain(read);
    await reader.close();
  });

  test.each([20, 62, 95])("has the way back to the line it left at %i percent", async (percent) => {
    const reader = await openNovel();
    const { result } = reader.hook;
    await reader.jump(percent);
    await reader.settle();
    for (let turned = 0; turned < 7; turned++) {
      reader.next();
      await reader.settle();
    }
    // The book is read from here, as the way back of the first jump is gone.
    expect(result.current.wayBack).toBeNull();
    // A line without text, such as a picture, can come before it: a place is of a character.
    const firstKanji = () => kanjiOf(shownText())[0];
    const left = firstKanji();
    await reader.jump(percent === 20 ? 90 : 5);
    await reader.settle();
    reader.next();
    await reader.settle();
    expect(firstKanji()).not.toBe(left);
    await act(() => result.current.goWayBack());
    await reader.settle();
    expect(firstKanji()).toBe(left);
    expectPicturesOnce();
    for (const turn of [reader.back, reader.back, reader.next, reader.next]) {
      turn();
      await reader.settle();
    }
    expect(firstKanji()).toBe(left);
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

  test("asks for few boxes at a turn, however long a paragraph is", async () => {
    const rawContent = kanjiOf(COUNTED).slice(0, 2900);
    const reader = await open({ rawContent, source: "import", totalChars: 0 });
    const asked = vi.spyOn(Range.prototype, "getBoundingClientRect");
    for (let turned = 0; turned < 50; turned++) {
      reader.next();
      await reader.settle();
    }
    // About 7,000 each if it went from letter to letter.
    expect(asked.mock.calls.length / 50).toBeLessThan(100);
    await reader.close();
  });

  test("is sent each piece once, though pages are turned faster than it is rendered", async () => {
    let wait = 0;
    const answer = async () => {
      if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
      return [];
    };
    const dictDb: ReaderSqlDb = { getAllAsync: answer, getFirstAsync: async () => null };
    const rawContent = COUNTED.replace(/（）/g, "").replace(/\n+/g, "\n");
    const reader = await open(
      { rawContent, source: "import", totalChars: 0 },
      { backend: { dictDb } },
    );
    // With readings, which the dictionary is asked for.
    await act(async () => reader.repaint());
    await reader.settle();
    wait = 500;
    const view = reader.hook.result.current.readerViewRef.current!;
    const { postMessage } = view;
    const starts: number[] = [];
    view.postMessage = (raw: string) => {
      const { type, replaceFromChar } = JSON.parse(raw);
      // A late second one would cut off the pieces that came after the first.
      if (type === "setNextContent") starts.push(replaceFromChar);
      postMessage(raw);
    };
    for (let turned = 0; turned < 60; turned++) {
      reader.next();
      await reader.settle();
      await reader.animate(300);
      await reader.settle();
    }
    expect(starts.length).toBeGreaterThan(5);
    expect(starts).toEqual([...new Set(starts)].sort((a, b) => a - b));
    expect(kanjiOf(rawContent)).toContain(kanjiOf(document.getElementById("page")!.textContent!));
    await reader.close();
  });

  test("fills the page, though smaller letters were chosen as the next piece was rendered", async () => {
    let held = Promise.resolve();
    const answer = async () => {
      await held;
      return [];
    };
    const dictDb: ReaderSqlDb = { getAllAsync: answer, getFirstAsync: async () => null };
    const rawContent = COUNTED.replace(/（）/g, "").replace(/\n+/g, "\n");
    const reader = await open(
      { rawContent, source: "import", totalChars: 0 },
      { backend: { dictDb } },
    );
    await act(async () => reader.repaint());
    await reader.settle();
    await reader.setFontSize(23);
    await reader.settle();
    const { state } = await import("../../reader-webview/src/state");
    let arrive = () => {};
    held = new Promise((resolve) => (arrive = resolve));
    // Up to the last page that is loaded.
    for (let last = ""; last !== shownText(); ) {
      last = shownText();
      reader.next();
      await reader.settle();
    }
    await reader.setFontSize(6);
    await reader.settle();
    arrive();
    await reader.settle();
    const filled = shownText();
    reader.next();
    await reader.settle();
    expect(shownText()).not.toBe(filled);
    await reader.close();
  });

  describe("pressed on as the text behind the page is still to come", () => {
    const FULL = LINE * 5;
    /** Opens in the middle, and holds what is asked of the dictionary from then on. */
    async function openAndHold(paragraph = FULL, pageAnimations = false, line = 0) {
      let held: Promise<void> | undefined;
      const answer = async () => {
        await held;
        return [];
      };
      const dictDb: ReaderSqlDb = { getAllAsync: answer, getFirstAsync: async () => null };
      const rawContent = ALL.replace(new RegExp(`.{${paragraph}}`, "g"), "$&\n");
      const reader = await open(
        {
          rawContent,
          source: "import",
          charOffset: FULL * 60 + LINE * line,
          totalChars: ALL.length,
        },
        { backend: { dictDb }, pageAnimations },
      );
      await act(async () => reader.repaint());
      await reader.settle();
      const { state } = await import("../../reader-webview/src/state");
      let arrive = () => {};
      held = new Promise((resolve) => (arrive = resolve));
      const press = async (way: "next" | "back", times = 1) => {
        for (let pressed = 0; pressed < times; pressed++) {
          reader[way]();
          await reader.settle();
        }
      };
      /** To the last page that is loaded, or to the first. */
      const toEdge = async (way: "next" | "back") => {
        for (let last = ""; last !== shownText(); ) {
          last = shownText();
          await press(way);
        }
        state.turnAwaited = null;
      };
      const comes = async () => {
        arrive();
        held = undefined;
        await reader.settle();
      };
      return { reader, state, press, toEdge, comes };
    }
    test.each([
      ["back", 1],
      ["back", 4],
      ["next", 1],
      ["next", 4],
    ] as const)("turns one page once that is there: %s, %i presses", async (way, presses) => {
      const { reader, press, toEdge, comes } = await openAndHold();
      await toEdge(way);
      const edge = kanjiOf(shownText());
      expect(edge).toHaveLength(FULL);
      await press(way, presses);
      expect(kanjiOf(shownText())).toBe(edge);
      await comes();
      const turned = kanjiOf(shownText());
      expect(turned).toHaveLength(FULL);
      expect(ALL).toContain(way === "next" ? edge + turned : turned + edge);
      await reader.close();
    });

    test("turns once, as the part comes a second after the press, and pages move", async () => {
      const { reader, state, press, comes } = await openAndHold(300, true);
      // The last of these comes as the page is still on its way to the last one that is loaded.
      while (state.currentPage < state.totalPages) await press("next");
      await press("next");
      await reader.animate(1000);
      await reader.settle();
      const edge = kanjiOf(shownText());
      await comes();
      await reader.animate(1000);
      await reader.settle();
      const turned = kanjiOf(shownText());
      expect(ALL).toContain(edge + turned);
      await reader.animate(3000);
      expect(kanjiOf(shownText())).toBe(turned);
      await reader.close();
    });

    test("asks for more five pages before the edge, and goes on until they are there", async () => {
      const reader = await openNovel();
      const { state } = await import("../../reader-webview/src/state");
      for (let turned = 0; turned < 30; turned++) {
        expect(state.totalPages - state.currentPage).toBeGreaterThanOrEqual(5);
        reader.next();
        await reader.settle();
      }
      await reader.close();
    });

    test("does not turn by itself where nobody pressed", async () => {
      const { reader, toEdge, comes } = await openAndHold();
      await toEdge("back");
      const first = shownText();
      await comes();
      expect(shownText()).toBe(first);
      await reader.close();
    });

    test.each(["next", "back"] as const)(
      "turns from a page that is not full to the text beside what it showed: %s",
      async (way) => {
        const { reader, press, toEdge, comes } = await openAndHold(300, false, 2);
        await toEdge(way);
        const edge = kanjiOf(shownText());
        expect(edge.length).toBeLessThan(FULL - LINE);
        await press(way, 3);
        await comes();
        const turned = kanjiOf(shownText());
        expect(turned.length).toBeGreaterThan(FULL - LINE);
        expect(ALL).toContain(way === "next" ? edge + turned : turned + edge);
        // And the pages go on from there.
        await press(way);
        const further = kanjiOf(shownText());
        expect(ALL).toContain(way === "next" ? turned + further : further + turned);
        await reader.close();
      },
    );

    test("turns no further as more comes later", async () => {
      const { reader, press, toEdge, comes } = await openAndHold(300);
      await toEdge("next");
      await press("next");
      await comes();
      // Read on to the next edge, where more comes without a press.
      for (let turned = 0; turned < 12; turned++) {
        const before = kanjiOf(shownText());
        await press("next");
        const after = kanjiOf(shownText());
        expect(ALL.indexOf(after) - ALL.indexOf(before)).toBeLessThanOrEqual(FULL);
      }
      await reader.close();
    });

    test.each([
      ["turned back", ({ press }) => press("back")],
      [
        "looked at a word",
        async ({ state }) => {
          const { applyHighlight, clearHighlight } =
            await import("../../reader-webview/src/highlight");
          state.lastTapCharOffset = state.sliceCharOffset + 5;
          applyHighlight(0, 2);
          clearHighlight();
        },
      ],
      ["begun to swipe", async ({ state }) => void (state.dragMode = "swiping")],
      [
        "changed the size of the window",
        async ({ reader }) => {
          reader.resize();
          await reader.settle();
        },
      ],
    ] as [string, (it: Awaited<ReturnType<typeof openAndHold>>) => Promise<void>][])(
      "turns no page for somebody who has %s meanwhile",
      async (_, act) => {
        const it = await openAndHold();
        await it.toEdge("next");
        await it.press("next");
        await act(it);
        const shown = shownText();
        await it.comes();
        expect(shownText()).toBe(shown);
        await it.reader.close();
      },
    );

    test("passes nothing over as the page gets wider before the text comes", async () => {
      const { reader, press, toEdge, comes } = await openAndHold();
      await toEdge("next");
      await press("next");
      const edge = kanjiOf(shownText());
      layout.contentWidth *= 2;
      reader.resize();
      await comes();
      expect(kanjiOf(shownText()).startsWith(edge)).toBe(true);
      await reader.close();
    });
  });

  describe("whose dictionary fails as a part of it is rendered", () => {
    async function openWithReadings() {
      const fault = { error: null as Error | null, held: undefined as Promise<void> | undefined };
      const answer = async () => {
        await fault.held;
        if (fault.error) throw fault.error;
        return [];
      };
      const dictDb: ReaderSqlDb = { getAllAsync: answer, getFirstAsync: async () => null };
      const rawContent = COUNTED.replace(/（）/g, "").replace(/\n+/g, "\n");
      const onPartFailed = vi.fn<NonNullable<UseJapaneseReaderOptions["onPartFailed"]>>();
      vi.spyOn(console, "error").mockImplementation(() => {});
      const reader = await open(
        { rawContent, source: "import", totalChars: 0 },
        { backend: { dictDb }, onPartFailed },
      );
      await act(async () => reader.repaint());
      await reader.settle();
      await reader.jump(50);
      await reader.settle();
      const { state } = await import("../../reader-webview/src/state");
      const press = async (button: "btnNext" | "btnPrev", times = 1) => {
        for (let pressed = 0; pressed < times; pressed++) {
          state[button]!.click();
          await reader.settle();
        }
      };
      const isWhole = () =>
        kanjiOf(rawContent).includes(kanjiOf(document.getElementById("page")!.textContent!));
      const text = kanjiOf(rawContent);
      return { reader, state, fault, onPartFailed, press, isWhole, text };
    }

    test("tells so once, and the next press brings what is after the page", async () => {
      const { reader, state, fault, onPartFailed, press, isWhole, text } = await openWithReadings();
      const end = state.loadedEndChar;
      const error = (fault.error = new Error("disk I/O error"));
      // Nothing is said as long as each press turns a page.
      for (let last = ""; last !== shownText(); ) {
        expect(onPartFailed).not.toHaveBeenCalled();
        last = shownText();
        await press("btnNext");
      }
      await press("btnNext", 3);
      expect(state.loadedEndChar).toBe(end);
      expect(onPartFailed.mock.calls).toEqual([["next", error]]);
      const last = shownText();
      fault.error = null;
      await press("btnNext");
      expect(state.loadedEndChar).toBeGreaterThan(end);
      // The press turns, and passes nothing over.
      expect(text).toContain(kanjiOf(last) + kanjiOf(shownText()));
      expect(isWhole()).toBe(true);

      fault.error = new Error("another");
      await press("btnNext", 12);
      expect(onPartFailed.mock.calls.slice(1)).toEqual([["next", fault.error]]);
      await reader.close();
    });

    test("tells so once at the first page that is loaded, and the next press brings what is before", async () => {
      const { reader, state, fault, onPartFailed, press, isWhole } = await openWithReadings();
      const start = state.sliceCharOffset;
      fault.error = new Error("disk I/O error");
      // It has been asked for on the pages before too.
      while (state.currentPage > 2) await press("btnPrev");
      expect(onPartFailed).not.toHaveBeenCalled();
      await press("btnPrev", 5);
      expect(onPartFailed.mock.calls).toEqual([["previous", fault.error]]);
      const first = shownText();
      fault.error = null;
      await press("btnPrev", 2);
      expect(state.sliceCharOffset).toBeLessThan(start);
      expect(shownText()).not.toBe(first);
      expect(isWhole()).toBe(true);
      await reader.close();
    });

    test("tells so, if it fails only after the press", async () => {
      const { reader, state, fault, onPartFailed, press } = await openWithReadings();
      let answer = () => {};
      fault.held = new Promise((resolve) => (answer = resolve));
      fault.error = new Error("disk I/O error");
      // Asked for on the way to the first page that is loaded.
      while (state.currentPage > 1) await press("btnPrev");
      await press("btnPrev", 2);
      expect(onPartFailed).not.toHaveBeenCalled();
      answer();
      await reader.settle();
      expect(onPartFailed.mock.calls).toEqual([["previous", fault.error]]);
      await reader.close();
    });

    test("tells nobody who has gone elsewhere meanwhile", async () => {
      const { reader, fault, onPartFailed, press } = await openWithReadings();
      let answer = () => {};
      fault.held = new Promise((resolve) => (answer = resolve));
      await press("btnNext", 12);
      fault.held = undefined;
      await reader.jump(20);
      await reader.settle();
      fault.error = new Error("disk I/O error");
      answer();
      await reader.settle();
      expect(onPartFailed).not.toHaveBeenCalled();
      await reader.close();
    });

    test("tells nobody who has closed the book", async () => {
      const { reader, fault, onPartFailed, press } = await openWithReadings();
      let answer = () => {};
      fault.held = new Promise((resolve) => (answer = resolve));
      fault.error = new Error("disk I/O error");
      await press("btnNext", 12);
      await reader.close();
      answer();
      await reader.think();
      expect(onPartFailed).not.toHaveBeenCalled();
    });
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
      // One of 3,900 characters is cut between two sentences, and each part has lines of its own.
      [
        "with a long paragraph",
        [...kanjiOf(COUNTED)]
          .map(
            (char, i) =>
              char +
              (i % 29 === 9 || i % 31 === 0 ? "。" : "") +
              (i === 300 || i === 4200 ? "\n" : ""),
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
        // 40 pages of up to 35 characters, what is loaded ahead, and a paragraph that stays whole.
        const longest = rawContent.includes("\n") && !rawContent.includes("<") ? 3000 : 0;
        expect(most).toBeLessThan(40 * 35 + 400 + longest);
        const back = await read(reader, "back", 90);
        expect(back.reverse()).toEqual(there.slice(0, -1));
        // A line break can come before the first character that shows.
        expect((await reader.close()).charOffset).toBeLessThan(2);
      },
    );

    test.each(BOOKS_TO_READ)(
      "and has the way back to a place behind which they went: a book %s",
      async (_, rawContent, source) => {
        const reader = await open({ rawContent, source, totalChars: 0 });
        const { result } = reader.hook;
        const all = kanjiOf(rawContent.replace(/<rt>.*?<\/rt>|<[^>]*>/g, ""));
        let there = kanjiOf(shownText());
        for (const page of await read(reader, "next", 60)) there += page;
        expect(all.startsWith(there)).toBe(true);
        const left = kanjiOf(shownText())[0];
        expect(document.getElementById("page")!.textContent).not.toContain(all[0]);

        await reader.jump(95);
        await reader.settle();
        await read(reader, "next");
        await act(() => result.current.goWayBack());
        await reader.settle();
        expect(kanjiOf(firstLine())[0]).toBe(left);
        const here = kanjiOf(shownText());

        // And all that went is there again, in both directions.
        const back = await read(reader, "back", 50);
        const text = back.reverse().join("");
        expect(text.length).toBeGreaterThan(600);
        expect(all).toContain(text + here);
        const on = (await read(reader, "next", 55)).join("");
        expect(all).toContain(on);
        expect(on).toContain(left);
        await reader.close();
      },
    );

    test("and has them in time as one leafs back fast, and it takes them a while", async () => {
      const reader = await openNovel();
      const there = [kanjiOf(shownText()), ...(await read(reader, "next", 90))];
      const view = reader.hook.result.current.readerViewRef.current!;
      const { postMessage } = view;
      view.postMessage = (raw: string) => {
        if (raw.includes("setPrevContent")) setTimeout(() => postMessage(raw), 900);
        else postMessage(raw);
      };
      const back = [];
      for (let turned = 0; turned < 90; turned++) {
        back.push(...(await read(reader, "back")));
        await reader.animate(299);
        await reader.settle();
      }
      expect(back.reverse()).toEqual(there.slice(0, -1));
      await reader.close();
    });

    /** How many nodes the page goes through after each of `count` turns, to see what can go. */
    async function nodesSeen(reader: Awaited<ReturnType<typeof open>>, count: number) {
      const walk = vi.spyOn(TreeWalker.prototype, "nextNode");
      const seen = [];
      for (let turned = 0; turned < count; turned++) {
        reader.next();
        await reader.settle();
        walk.mockClear();
        await reader.animate(1);
        // The layout that stands in for a browser's goes through all there is.
        const own = (walk.mock.contexts as TreeWalker[]).filter(
          ({ whatToShow }) => whatToShow !== NodeFilter.SHOW_ALL,
        );
        seen.push(own.length);
      }
      walk.mockRestore();
      return seen;
    }

    test("and keeps them where the page has other characters than were counted, and counts once", async () => {
      const reader = await openNovel();
      const { state } = await import("../../reader-webview/src/state");
      await read(reader, "next", 10);
      state.pageEl!.querySelector("br")!.after("犬");
      const at = state.sliceCharOffset;
      const seen = await nodesSeen(reader, 60);
      expect(state.sliceCharOffset).toBe(at);
      expect(seen.filter((nodes) => nodes > 0)).toHaveLength(1);
      // What is sent anew is counted anew.
      await act(async () => reader.repaint());
      await reader.settle();
      await read(reader, "next", 50);
      expect(state.sliceCharOffset).toBeGreaterThan(at);
      await reader.close();
    });

    test("and of those before a paragraph that is longer than all that stays, which costs no more", async () => {
      const lines = NOVEL.split("<br />\n");
      const long = lines
        .slice(40)
        .join("")
        .replace(/<(?!\/?r)[^>]*>/g, "");
      const rawContent = [...lines.slice(0, 40), long].join("<br />\n");
      const reader = await open({ rawContent, source: "aozora", totalChars: 0 });
      await read(reader, "next", 80);
      const page = document.getElementById("page")!;
      const shownIn = (html: string) => kanjiOf(html.replace(/<rt>.*?<\/rt>|<[^>]*>/g, ""));
      const shown = shownIn(page.innerHTML);
      expect(shown.endsWith(shownIn(long))).toBe(true);
      // Its own piece begins up to three pages before it.
      expect(shown.length - shownIn(long).length).toBeLessThan(3 * 36);
      expect(Math.max(...(await nodesSeen(reader, 10)))).toBeLessThan(10);
      await reader.close();
    });

    test("and sends what is before them, though that was on its way as they went", async () => {
      let held: Promise<void> | undefined;
      const answer = async () => {
        const wait = held;
        held = undefined;
        await wait;
        return [];
      };
      const dictDb: ReaderSqlDb = { getAllAsync: answer, getFirstAsync: async () => null };
      const [, rawContent, source] = BOOKS_TO_READ[1];
      const reader = await open({ rawContent, source, totalChars: 0 }, { backend: { dictDb } });
      await reader.jump(50);
      // With readings, which the dictionary is asked for.
      await act(async () => reader.repaint());
      await reader.settle();
      const { state } = await import("../../reader-webview/src/state");
      const at = state.sliceCharOffset;
      let arrive = () => {};
      held = new Promise((resolve) => (arrive = resolve));
      while (held) await read(reader, "back");
      while (state.sliceCharOffset === at) await read(reader, "next");
      arrive();
      await reader.settle();
      while (!state.btnPrev!.disabled) await read(reader, "back");
      expect(state.sliceCharOffset).toBe(0);
      await reader.close();
    });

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

    test("and reads text for marks once, though pages are turned meanwhile", async () => {
      const backend = withWordSaved();
      const ask = backend.dictDb!.getAllAsync;
      let goOn = () => {};
      const isSlow = new Promise<void>((resolve) => (goOn = resolve));
      const asked: string[] = [];
      backend.dictDb!.getAllAsync = async (sql, params) => {
        if (/^SELECT text, entry_id FROM kanji/.test(sql.trim()))
          asked.push(...(params as string[]));
        await isSlow;
        return ask(sql, params);
      };
      const reader = await openNovel(backend);
      const atFirst = asked.length;
      expect(atFirst).toBeGreaterThan(0);
      await read(reader, "next", 30);
      // No second reading beside the first one, of which it would know nothing.
      expect(asked).toHaveLength(atFirst);
      goOn();
      const marks = () => document.querySelectorAll("#page .bookmarked-word").length;
      for (let i = 0; i < 20 && marks() === 0; i++) await reader.settle();
      expectMarksOnWord();
      // The next one asked only about the text that was new.
      expect(asked.length).toBeGreaterThan(atFirst);
      expect(asked.length - new Set(asked).size).toBeLessThan(asked.length / 10);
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

    test("and not as the next page is being turned already", async () => {
      const reader = await open(
        { rawContent: NOVEL, source: "aozora", totalChars: 0 },
        { pageAnimations: true },
      );
      const turn = async () => {
        reader.next();
        await reader.settle();
        await reader.animate(300);
        await reader.settle();
      };
      for (let turned = 0; turned < 39; turned++) await turn();
      const { state } = await import("../../reader-webview/src/state");
      // Nothing goes yet, up to a page with two more behind it.
      state.dragMode = "selecting";
      while (state.currentPage + 1 >= state.totalPages) await turn();
      state.dragMode = "idle";
      const at = state.sliceCharOffset;
      const { ReactNativeWebView: hears } = window as unknown as {
        ReactNativeWebView: { postMessage: (raw: string) => void };
      };
      const { postMessage } = hears;
      let isTurned = false;
      hears.postMessage = (raw) => {
        postMessage(raw);
        if (isTurned || !raw.includes("pageRendered")) return;
        isTurned = true;
        reader.next();
      };
      reader.next();
      await reader.settle();
      // The first turn has ended, and the second has not.
      await reader.animate(240);
      expect(isTurned).toBe(true);
      expect(state.sliceCharOffset).toBe(at);
      await reader.settle();
      await reader.animate(300);
      expect(state.sliceCharOffset).toBeGreaterThan(at);
      await reader.close();
    });

    test("and not while a selection has shifted the page", async () => {
      const reader = await openNovel();
      await read(reader, "next", 39);
      const { state } = await import("../../reader-webview/src/state");
      const { expandPageForHighlight } = await import("../../reader-webview/src/pagination");
      const at = state.sliceCharOffset;
      reader.next();
      await reader.settle();
      state.pageEl!.scrollTo = (({ left }: ScrollToOptions) =>
        (state.pageEl!.scrollLeft = left!)) as Element["scrollTo"];
      expandPageForHighlight();
      expect(state.shiftOffset).not.toBe(0);
      await reader.animate(0);
      expect(state.sliceCharOffset).toBe(at);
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
