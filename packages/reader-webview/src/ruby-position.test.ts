/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyFuriganaPinsToSourceRuby, stripRubyTags } from "../../japanese-reader/src/furigana";

/**
 * A book that ships its own ruby is given to the page whole, in Aozora's
 * markup. The place saved for it is the one the page reported, so booting at
 * a reported place has to show the same characters again.
 */

type Report = { type: string; [field: string]: unknown };
type Scroll = { charOffset: number; isLastPage: boolean; loadedEndChar: number };

const LINE_WIDTH = 20;
const PAGE_WIDTH = LINE_WIDTH * 5;
let charsPerLine = 7;
let contentWidth = PAGE_WIDTH;

const ruby = (base: string, reading: string) =>
  `<ruby><rb>${base}</rb><rp>（</rp><rt>${reading}</rt><rp>）</rp></ruby>`;

/** Aozora's line endings, brackets and breaks, with ruby falling anywhere in a line. */
const BOOK = Array.from(
  { length: 60 },
  (_, i) =>
    `　${"あ".repeat(i % 9)}${ruby("親譲", "おやゆず")}りの${ruby("無鉄砲", "むてっぽう")}で${"い".repeat(i % 5)}<br />\r\n`,
).join("");

const isShown = (node: Node) => !/^(RT|RP|SCRIPT)$/.test(node.parentElement!.tagName);

let laidOut: { lines: Map<Node, number[]>; count: number } | null = null;

/** Which line each shown character is on, as vertical text of `charsPerLine` would lay it out. */
function layOut(): NonNullable<typeof laidOut> {
  // Good until the content is replaced, which takes every node of it out of the document.
  if (laidOut?.lines.keys().next().value?.isConnected) return laidOut;
  const lines = new Map<Node, number[]>();
  let line = 0;
  let column = 0;
  const walker = document.createTreeWalker(document.getElementById("page")!, NodeFilter.SHOW_ALL);
  while (walker.nextNode()) {
    const node = walker.currentNode;
    if (node.nodeName === "BR") {
      line++;
      column = 0;
    }
    if (node.nodeType !== Node.TEXT_NODE) continue;
    lines.set(
      node,
      [...node.textContent!].map((char) => {
        if (!isShown(node) || /\s/.test(char.replace("　", "字"))) return -1;
        if (column === charsPerLine) {
          line++;
          column = 0;
        }
        column++;
        return line;
      }),
    );
  }
  return (laidOut = { lines, count: line + 1 });
}

function rectOfLines(first: number, last: number, height: number): DOMRect {
  const right = PAGE_WIDTH - first * LINE_WIDTH - document.getElementById("page")!.scrollLeft;
  const width = (last - first + 1) * LINE_WIDTH;
  return new DOMRect(right - width, 0, width, height);
}

function rangeRect(this: Range): DOMRect {
  const node = this.startContainer;
  const lines = layOut().lines.get(node) ?? [];
  if (this.collapsed) {
    // A caret, drawn after the character before it.
    const before = lines[this.startOffset - 1] ?? -1;
    return before < 0 ? new DOMRect() : rectOfLines(before, before, 0);
  }
  const shown = lines.slice(this.startOffset, this.endOffset).filter((line) => line >= 0);
  return shown.length === 0 ? new DOMRect() : rectOfLines(shown[0], shown.at(-1)!, 10);
}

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

/** The text of the line at the right edge, where a page starts. */
function firstLine(): string {
  let text = "";
  for (const [node, lines] of layOut().lines) {
    lines.forEach((line, i) => {
      if (line >= 0 && rectOfLines(line, line, 10).right === PAGE_WIDTH) {
        text += node.textContent![i];
      }
    });
  }
  return text;
}

let undoListeners: (() => void)[] = [];

/** Boot the reader page on a document holding the whole book. */
async function boot(targetLocalChar = 0, html = BOOK) {
  for (const undo of undoListeners) undo();
  undoListeners = [];
  vi.resetModules();
  post.mockClear();
  document.body.innerHTML =
    `<div id="raw">${html}</div>` +
    `<div id="content" style="font-size:10px;line-height:${LINE_WIDTH}px"><div id="page"></div></div>` +
    `<button id="btn-next"></button><span id="page-num"></span><button id="btn-prev"></button>`;
  Object.assign(window, {
    __READER_CONFIG__: { targetLocalChar, sliceId: 1, totalChars: 0, pageAnimations: false },
  });
  await import("./index");
}

describe("a book given to the page whole, with its own ruby", () => {
  beforeEach(() => {
    charsPerLine = 7;
    contentWidth = PAGE_WIDTH;
    vi.stubGlobal("requestAnimationFrame", (callback: () => void) => callback());
    vi.stubGlobal("ReactNativeWebView", { postMessage: post });
    for (const target of [window, document]) {
      const add = target.addEventListener.bind(target);
      vi.spyOn(target, "addEventListener").mockImplementation(((...args: [string, never]) => {
        add(...args);
        undoListeners.push(() => target.removeEventListener(...args));
      }) as never);
    }
    Range.prototype.getBoundingClientRect = rangeRect;
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
      () => new DOMRect(0, 0, PAGE_WIDTH, 100),
    );
    vi.spyOn(Element.prototype, "clientWidth", "get").mockImplementation(function (this: Element) {
      return this.id === "content" ? contentWidth : 0;
    });
    vi.spyOn(Element.prototype, "scrollWidth", "get").mockImplementation(
      () => layOut().count * LINE_WIDTH,
    );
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
    charsPerLine = 4;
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
  });

  it("is sent again at a place and a font size, and measures what it was sent", async () => {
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
      loadedEndChar: 0,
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
      loadedEndChar: 0,
      targetLocalChar: 420,
    });
    for (const frame of frames) frame();
    expect(scrolls().map((scroll) => scroll.charOffset)).toEqual([420]);
  });

  it.each([
    ["a font change", { type: "setFontSize", size: 12 }, true],
    ["a font change after it", { type: "setFontSize", size: 12 }, false],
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
    if (otherFirst) receive(other);
    receive({
      type: "reloadContent",
      html: BOOK,
      sliceId: 2,
      sliceCharOffset: 5000,
      loadedEndChar: 9000,
      targetLocalChar: 420,
    });
    if (!otherFirst) receive(other);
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
      loadedEndChar: 0,
      targetLocalChar: 420,
    });
    receive({ type: "setFontSize", size: 12 });
    expect(lastScroll().charOffset).toBe(420);
  });

  it("does not call a page with no width the last one", async () => {
    contentWidth = 0;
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
    /** Tap a character of the `nth` text node holding `text`, where a browser puts the caret. */
    function tap(text: string, offset: number, nth = 0) {
      const node = [...layOut().lines.keys()].filter((n) => n.textContent!.includes(text))[nth];
      const range = document.createRange();
      range.setStart(node, node.textContent!.indexOf(text) + offset);
      Object.assign(document, { caretRangeFromPoint: () => range, elementFromPoint: () => null });
      document
        .getElementById("content")!
        .dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: 50 }));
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

    it("on the far half of a word's last character is on the one after it", async () => {
      await boot(0, stripRubyTags(BOOK));
      const sent = tap("親譲", 2);
      expect(sent.text.slice(sent.tapOffset)).toMatch(/^りの無鉄砲で/);
    });
  });
});
