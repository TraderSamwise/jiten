/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  caretFromPoint,
  firstLine,
  installLayout,
  layout,
  layOut,
  LINE_WIDTH,
  pointOn,
  rangeRect,
} from "../../../test/vertical-layout";
import { applyFuriganaPinsToSourceRuby, stripRubyTags } from "../../japanese-reader/src/furigana";

/**
 * A book that ships its own ruby is given to the page whole, in Aozora's
 * markup. The place saved for it is the one the page reported, so booting at
 * a reported place has to show the same characters again.
 */

type Report = { type: string; [field: string]: unknown };
type Scroll = { charOffset: number; isLastPage: boolean; loadedEndChar: number };

const ruby = (base: string, reading: string) =>
  `<ruby><rb>${base}</rb><rp>（</rp><rt>${reading}</rt><rp>）</rp></ruby>`;

/** Aozora's line endings, brackets and breaks, with ruby falling anywhere in a line. */
const BOOK = Array.from(
  { length: 60 },
  (_, i) =>
    `　${"あ".repeat(i % 9)}${ruby("親譲", "おやゆず")}りの${ruby("無鉄砲", "むてっぽう")}で${"い".repeat(i % 5)}<br />\r\n`,
).join("");

const post = vi.fn<(message: string) => void>();
const scrolls = () =>
  post.mock.calls
    .map(([raw]) => JSON.parse(raw) as Report)
    .filter((sent) => sent.type === "scroll") as unknown as Scroll[];
const lastScroll = () => scrolls().at(-1)!;

const press = (key: string) => document.dispatchEvent(new KeyboardEvent("keydown", { key }));
const receive = (message: object) =>
  window.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(message) }));
const label = () => document.getElementById("page-num")!.textContent;

let undoListeners: (() => void)[] = [];

/** As the book's text model counts it: all but the readings, and a line ending as one. */
const placesIn = (html: string) =>
  html.replace(/\r\n/g, "\n").replace(/<rt>.*?<\/rt>|<[^>]*>/g, "").length;

/** Boot the reader page on a document holding the whole of a short book. */
async function boot(targetLocalChar = 0, html = BOOK) {
  for (const undo of undoListeners) undo();
  undoListeners = [];
  vi.resetModules();
  post.mockClear();
  const length = placesIn(html);
  const config = {
    ...{ targetLocalChar, sliceId: 1, pageAnimations: false },
    ...{ totalChars: length, loadedEndChar: length },
  };
  document.body.innerHTML =
    `<script type="application/json" id="reader-config">${JSON.stringify(config)}</script>` +
    `<div id="raw">${html}</div>` +
    `<div id="content" style="font-size:10px;line-height:${LINE_WIDTH}px"><div id="page"></div></div>` +
    `<button id="btn-next"></button><span id="page-num"></span><button id="btn-prev"></button>`;
  await import("./index");
}

describe("a book with its own ruby", () => {
  beforeEach(() => {
    installLayout();
    layout.charsPerLine = 7;
    vi.stubGlobal("requestAnimationFrame", (callback: () => void) => callback());
    vi.stubGlobal("ReactNativeWebView", { postMessage: post });
    for (const target of [window, document]) {
      const add = target.addEventListener.bind(target);
      vi.spyOn(target, "addEventListener").mockImplementation(((...args: [string, never]) => {
        add(...args);
        undoListeners.push(() => target.removeEventListener(...args));
      }) as never);
    }
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("shows the same page again when booted at any place it reported", async () => {
    await boot();
    const pages: { charOffset: number; line: string }[] = [];
    while (!lastScroll().isLastPage) {
      press("ArrowLeft");
      pages.push({ charOffset: lastScroll().charOffset, line: firstLine() });
    }
    expect(pages.length).toBeGreaterThan(20);
    for (const page of pages) {
      await boot(page.charOffset);
      expect({ charOffset: lastScroll().charOffset, line: firstLine() }).toEqual(page);
    }
  });

  it("reopens at the end of the text when left on a blank last page", async () => {
    const html = BOOK + "<br />\r\n".repeat(12);
    await boot(0, html);
    while (!lastScroll().isLastPage) press("ArrowLeft");
    expect(firstLine()).toBe("");
    await boot(lastScroll().charOffset, html);
    expect("無鉄砲でいいいい").toContain(firstLine());
    expect(firstLine()).not.toBe("");
  });

  it("starts on the line holding the place when lines have become shorter", async () => {
    await boot();
    for (let i = 0; i < 9; i++) press("ArrowLeft");
    const { charOffset } = lastScroll();
    const start = firstLine()[0];
    layout.charsPerLine = 4;
    await boot(charOffset);
    expect(lastScroll().charOffset).toBe(charOffset);
    expect(firstLine()).toContain(start);
  });

  it("reports where the book ends in the characters it reports positions in", async () => {
    await boot();
    const wholeBook = lastScroll().loadedEndChar;
    while (!lastScroll().isLastPage) press("ArrowLeft");
    const { charOffset, loadedEndChar } = lastScroll();
    expect(loadedEndChar).toBe(wholeBook);
    expect(charOffset).toBeLessThan(loadedEndChar);
    // What is left is the last page, and what it holds but does not show.
    expect(charOffset / loadedEndChar).toBeGreaterThan(0.9);
    expect(label()).toBe(`${((charOffset / loadedEndChar) * 100).toFixed(1)}%`);
    const name = document.getElementById("page-num")!.getAttribute("aria-label");
    expect(name).toBe(`${label()}, go to another place`);
  });

  it("is sent again at a place and a font size", async () => {
    await boot();
    for (let i = 0; i < 6; i++) press("ArrowLeft");
    const { charOffset, loadedEndChar } = lastScroll();
    const line = firstLine();
    await boot();
    receive({
      type: "reloadContent",
      html: BOOK + "終",
      sliceId: 2,
      sliceCharOffset: 0,
      loadedEndChar: loadedEndChar + 1,
      targetLocalChar: charOffset,
      fontSize: 30,
      lineHeight: `${LINE_WIDTH}px`,
    });
    expect(lastScroll()).toMatchObject({ charOffset, loadedEndChar: loadedEndChar + 1 });
    expect(firstLine()).toBe(line);
    expect(document.getElementById("content")!.style.fontSize).toBe("30px");
  });

  /** The hook compares what it hears with what is stored, and saves a difference. */
  it.each([
    ["the start, before blank lines", 0],
    ["a line ending", 1],
    ["the end, after the last text", -1],
  ])("reports the place it was given while no page is turned: %s", async (_where, place) => {
    const html = "<br />\r\n".repeat(2) + BOOK + "<br />\r\n".repeat(3);
    await boot(0, html);
    const target = place < 0 ? lastScroll().loadedEndChar + place : place;
    await boot(target, html);
    expect(scrolls().map((scroll) => scroll.charOffset)).toEqual([target]);
  });

  it("says nothing of where it booted once it has been sent the book again", async () => {
    const frames: (() => void)[] = [];
    vi.stubGlobal("requestAnimationFrame", (callback: () => void) => frames.push(callback));
    await boot(40);
    receive({
      type: "reloadContent",
      html: BOOK,
      sliceId: 2,
      sliceCharOffset: 0,
      loadedEndChar: placesIn(BOOK),
      targetLocalChar: 420,
    });
    for (const frame of frames) frame();
    expect(scrolls().map((scroll) => scroll.charOffset)).toEqual([420]);
  });

  it.each([
    ["a font change", { type: "setFontSize", size: 12 }, true],
    ["a font change after it", { type: "setFontSize", size: 12 }, false],
    ["a resize", "resize", true],
    ["a resize after it", "resize", false],
    [
      "an earlier reload",
      { type: "reloadContent", html: BOOK, sliceId: 3, sliceCharOffset: 100, targetLocalChar: 40 },
      true,
    ],
  ])("goes only where the latest content goes: %s", async (_what, other, otherFirst) => {
    await boot(40);
    post.mockClear();
    const frames: (() => void)[] = [];
    vi.stubGlobal("requestAnimationFrame", (callback: () => void) => frames.push(callback));
    const change = () =>
      typeof other === "string" ? window.dispatchEvent(new Event(other)) : receive(other);
    if (otherFirst) change();
    receive({
      type: "reloadContent",
      html: BOOK,
      sliceId: 2,
      sliceCharOffset: 5000,
      loadedEndChar: 9000,
      targetLocalChar: 420,
    });
    if (!otherFirst) change();
    for (const frame of frames) frame();
    expect(new Set(scrolls().map((scroll) => scroll.charOffset))).toEqual(new Set([5420]));
  });

  it("goes to the end when the text has become shorter than the place", async () => {
    await boot(100_000);
    expect(lastScroll().charOffset).toBe(lastScroll().loadedEndChar - 1);
    expect(firstLine()).not.toBe("");
  });

  it("keeps the place when it is sent the book while nothing is laid out", async () => {
    await boot(420);
    Range.prototype.getBoundingClientRect = () => new DOMRect();
    receive({
      type: "reloadContent",
      html: BOOK,
      sliceId: 2,
      sliceCharOffset: 0,
      loadedEndChar: placesIn(BOOK),
      targetLocalChar: 420,
    });
    receive({ type: "setFontSize", size: 12 });
    expect(lastScroll().charOffset).toBe(420);
  });

  it("does not call a page with no width the last one", async () => {
    layout.contentWidth = 0;
    vi.spyOn(window, "getComputedStyle").mockImplementation(
      () =>
        ({ paddingLeft: "2px", paddingRight: "8px", fontSize: "10", lineHeight: "20" }) as never,
    );
    await boot(40);
    expect(lastScroll().isLastPage).toBe(false);
  });

  it.each([
    ["furigana turned off", stripRubyTags(BOOK)],
    ["a reading pinned", applyFuriganaPinsToSourceRuby(BOOK, new Map([["親譲", "しんじょう"]]))],
    ["a reading hidden", applyFuriganaPinsToSourceRuby(BOOK, new Map([["親譲", ""]]))],
  ])(
    "opens a place at the same text with %s, and the other way round",
    async (_what, html) => {
      expect(html).not.toBe(BOOK);
      for (const [saved, reopened] of [
        [BOOK, html],
        [html, BOOK],
      ]) {
        await boot(0, saved);
        const pages: (Scroll & { line: string })[] = [];
        while (!lastScroll().isLastPage) {
          press("ArrowLeft");
          pages.push({ ...lastScroll(), line: firstLine() });
        }
        expect(pages.length).toBeGreaterThan(20);
        for (const page of pages.filter((_, i) => i % 8 === 7)) {
          await boot(page.charOffset, reopened);
          expect({ ...lastScroll(), line: firstLine() }).toEqual(page);
        }
      }
    },
    20_000,
  );

  describe("a tap", () => {
    /** Tap a part of the way down a character of the `nth` text node holding `text`. */
    const tap = (text: string, offset: number, nth = 0) => tapAt(pointIn(text, offset, 0.25, nth));
    function pointIn(text: string, offset: number, part: number, nth = 0) {
      const node = [...layOut().lines.keys()].filter((n) => n.textContent!.includes(text))[nth];
      return pointOn(node, node.textContent!.indexOf(text) + offset, part);
    }
    function tapAt({ x, y }: { x: number; y: number }) {
      Object.assign(document, {
        caretRangeFromPoint: caretFromPoint,
        elementFromPoint: () => null,
      });
      document
        .getElementById("content")!
        .dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: x, clientY: y }));
      return post.mock.calls.map(([raw]) => JSON.parse(raw)).findLast((m) => m.type === "tap");
    }
    const highlighted = () =>
      Array.from(document.querySelectorAll("ruby.highlight, span.highlight"), (el) =>
        [...el.childNodes]
          .filter((child) => !/^(RT|RP)$/.test(child.nodeName))
          .map((child) => child.textContent)
          .join(""),
      ).join("");

    it.each([
      ["with ruby", BOOK],
      ["with furigana turned off", stripRubyTags(BOOK)],
    ])("looks up what the reader sees, and highlights it: %s", async (_what, html) => {
      await boot(0, html);
      const sent = tap("無鉄砲", 0);
      expect(sent.text.slice(sent.tapOffset)).toMatch(/^無鉄砲で\s+あ親譲りの/);
      expect(sent.text.slice(0, sent.tapOffset)).toBe("　親譲りの");
      expect(sent).toMatchObject({ run: "親譲りの無鉄砲で", runOffset: 4 });
      receive({ type: "highlight", placementId: 1, start: -4, length: 8 });
      expect(highlighted()).toBe("親譲りの無鉄砲で");
    });

    it.each([
      ["with ruby", BOOK],
      ["with furigana turned off", stripRubyTags(BOOK)],
    ])("keeps the page still when the word before it is on the last one: %s", async (_w, html) => {
      const scrollTo = vi.fn();
      Element.prototype.scrollTo = scrollTo;
      Range.prototype.getClientRects = function () {
        return [rangeRect.call(this)] as unknown as DOMRectList;
      };
      await boot(0, html);
      const before = [...layOut().lines.keys()].filter((n) => n.textContent!.endsWith("親譲"));
      const starts = [...layOut().lines].filter(([n]) => n.textContent!.startsWith("りの"));
      const nth = starts.findIndex(
        ([, lines], i) => lines[0] % 5 === 0 && layOut().lines.get(before[i])!.at(-1)! < lines[0],
      );
      expect(nth).toBeGreaterThanOrEqual(0);
      for (let turned = 0; turned < starts[nth][1][0] / 5; turned++) press("ArrowLeft");
      expect(tap("りの", 0, nth).tapOffset).toBeGreaterThan(0);
      receive({ type: "highlight", placementId: 7, start: 0, length: 2 });
      expect(scrollTo).not.toHaveBeenCalled();
      const bounds = post.mock.calls.map(([raw]) => JSON.parse(raw)).at(-1);
      expect(bounds).toMatchObject({ type: "highlightBounds", placementId: 7, selectionTop: 0 });
    });

    it.each([
      ["with ruby", BOOK],
      ["with furigana turned off", stripRubyTags(BOOK)],
    ])("is on the character under it, at any part of it: %s", async (_what, html) => {
      await boot(0, html);
      const line = "　親譲りの無鉄砲で";
      // Found first, since the highlight of a tap divides the text nodes.
      const points = ["親譲", "りの", "無鉄砲", "で"].flatMap((text) =>
        [...text].flatMap((_, i) =>
          [0.05, 0.25, 0.5, 0.75, 0.95].map((part) => ({
            at: line.indexOf(text) + i,
            point: pointIn(text, i, part),
          })),
        ),
      );
      for (const { at, point } of points) {
        post.mockClear();
        const sent = tapAt(point);
        expect(sent.text.slice(0, sent.tapOffset)).toBe(line.slice(0, at));
        expect(sent.text[sent.tapOffset]).toBe(line[at]);
      }
    });

    it("sends no half of a kanji that is two code units, from the middle of one or at its edges", async () => {
      // Kana between them, so that the 15 before a tap and the 20 from it both end in one.
      const line = `あ${"𠮟る".repeat(4)}い${"𠮟る".repeat(8)}。`;
      await boot(0, `<p>${line}</p>`);
      const node = [...layOut().lines.keys()].find((n) => n.textContent === line)!;
      const page = (at: number) => pointOn(node, at, 0.25);
      const places = [0, 1, 3, 4, 13, 14, 16, 17, 19, 20, 22, 23];
      expect(places.some((at) => at > 15 && !line.slice(at - 15).isWellFormed())).toBe(true);
      expect(places.some((at) => !line.slice(at, at + 20).isWellFormed())).toBe(true);
      const points = places.map((at) => ({ at, point: page(at) }));
      for (const { at, point } of points) {
        post.mockClear();
        const sent = tapAt(point);
        expect(sent.text.isWellFormed(), `${at}: ${sent.text}`).toBe(true);
        expect(sent.text.slice(sent.tapOffset)).toBe(
          line.slice(at, at + 20 - (line.slice(at, at + 20).isWellFormed() ? 0 : 1)),
        );
        expect(sent).toMatchObject({ run: line.slice(0, -1), runOffset: at });
      }
    });
  });
});
