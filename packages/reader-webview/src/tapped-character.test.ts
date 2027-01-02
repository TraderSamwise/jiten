/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  caretFromPoint,
  installLayout,
  layout,
  layOut,
  pointOn,
} from "../../../test/vertical-layout";
import { pressedRunAt } from "./furigana-pin";
import { state } from "./state";
import { beginDrag, dragTo, reportDragged } from "./drag";
import {
  getSelectedText,
  isOnJapaneseBefore,
  placeOfChar,
  resolveCaretAt,
  resolveCharacterAt,
} from "./text";
import { setupTouchHandlers } from "./touch";

/** Lay out a page, and find a point on a character of it by its place in the text. */
function show(html: string) {
  document.body.innerHTML = `<div id="content"><div id="page">${html}</div></div>`;
  state.pageEl = document.getElementById("page");
  state.contentEl = document.getElementById("content");
  const shown = [...layOut().lines].flatMap(([node, lines]) =>
    lines.flatMap((line, offset) => (line < 0 ? [] : [{ node, offset }])),
  );
  document.elementFromPoint = (x, y) => {
    const on = shown.find(({ node, offset }) => {
      const point = pointOn(node, offset, 0);
      return Math.abs(point.x - x) < 10 && y >= point.y && y < point.y + 10;
    });
    return on?.node.parentElement ?? state.pageEl;
  };
  return (index: number, part: number) => {
    const { node, offset } = shown[index];
    return pointOn(node, offset, part);
  };
}

const characterAt = ({ x, y }: { x: number; y: number }) => {
  const found = resolveCharacterAt(x, y);
  return found && found.node.textContent!.slice(found.offset, found.offset + 1);
};

const RUBY = "<ruby><rb>杏子</rb><rp>（</rp><rt>きょうこ</rt><rp>）</rp></ruby>";

beforeEach(() => {
  installLayout();
  layout.charsPerLine = 5;
  document.caretRangeFromPoint = caretFromPoint;
  Range.prototype.getClientRects = function () {
    return [this.getBoundingClientRect()] as unknown as DOMRectList;
  };
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it("tells the place of a character with the brackets that do not show, as the book counts", () => {
  show(`<p>それで${RUBY}は</p>`);
  state.sliceCharOffset = 100;
  expect([2, 3, 4, 5].map(placeOfChar)).toEqual([102, 103, 104, 107]);
  state.sliceCharOffset = 0;
});

describe("the character under a point", () => {
  it.each([
    ["plain text", "<p>それで杏子は帰った。</p>"],
    ["a word with a reading", `<p>それで${RUBY}は帰った。</p>`],
    ["a word whose reading was taken away", "<p>それで杏子<rp>（</rp><rp>）</rp>は帰った。</p>"],
    ["a bookmarked word", `<p>それで<span class="bookmarked-word">杏子</span>は帰った。</p>`],
    ["lines that are paragraphs", "<p>それで杏</p>\n<p>子は帰った。</p>"],
  ])("is the one the point is on, at any part of it: %s", (_what, html) => {
    const at = show(html);
    [..."それで杏子は帰った"].forEach((character, i) => {
      for (const part of [0.05, 0.25, 0.5, 0.75, 0.95]) {
        expect(characterAt(at(i, part)), `${character} at ${part}`).toBe(character);
      }
    });
  });

  it.each(["。", "（", "　", "―", "A"])("is the one behind the far half of %s", (sign) => {
    const at = show(`<p>それ${sign}杏子</p>`);
    expect(characterAt(at(2, 0.25))).toBe(sign);
    expect(characterAt(at(2, 0.75))).toBe("杏");
    expect(characterAt(at(1, 0.75))).toBe("れ");
  });

  it("is on the line of the point where the line before it is as short, with wide boxes", () => {
    const at = show("<p>は</p><p>杏子</p>");
    const narrow = Range.prototype.getBoundingClientRect;
    vi.spyOn(Range.prototype, "getBoundingClientRect").mockImplementation(function (this: Range) {
      const { x, y, width, height } = narrow.call(this);
      return new DOMRect(x - width / 2, y, width * 2, height);
    });
    const start = document.querySelectorAll("p")[1].firstChild!;
    const { x, y } = at(1, 0.25);
    const caret = document.caretRangeFromPoint(x, y)!;
    expect(caret).toMatchObject({ startContainer: start, startOffset: 0 });
    expect(characterAt({ x: x + 8, y })).toBe("杏");
    expect(characterAt(at(0, 0.75))).toBe("は");
  });

  it("may end the node before the one that the gap is in", () => {
    const at = show('<p>それ<span class="bookmarked-word">杏子</span>は</p>');
    const range = document.createRange();
    range.setStart(document.querySelector("p")!.lastChild!, 0);
    document.caretRangeFromPoint = () => range;
    expect(characterAt(at(3, 0.75))).toBe("子");
  });

  it("is that of the word whose reading hangs over the one before it", () => {
    const at = show("<p>で<ruby>志<rt>こころざし</rt></ruby>は</p>");
    document.elementFromPoint = () => document.querySelector("rt");
    expect(characterAt(at(0, 0.75))).toBe("志");
  });

  /** Chromium's box for the base of a ruby takes in the room its reading needs. */
  it("is the nearer of two whose boxes overlap, on either side of a long reading", () => {
    const at = show("<p>日<ruby>私<rt>わたし</rt></ruby>は</p>");
    const ruby = document.querySelector("ruby")!;
    const base = ruby.firstChild;
    document.elementFromPoint = (_x, y) => (y >= 7 && y < 23 ? ruby : ruby.parentElement);
    const plain = Range.prototype.getBoundingClientRect;
    vi.spyOn(Range.prototype, "getBoundingClientRect").mockImplementation(function (this: Range) {
      const { x, y, width, height } = plain.call(this);
      return this.startContainer === base
        ? new DOMRect(x, y - 3, width, height + 6)
        : new DOMRect(x, y, width, height);
    });
    expect(characterAt(at(0, 0.8))).toBe("日");
    expect(characterAt(at(1, 0.2))).toBe("私");
    expect(characterAt(at(1, 0.8))).toBe("私");
    expect(characterAt(at(2, 0.2))).toBe("は");
  });

  it("is not one of the page before, which is laid out beside this one", () => {
    show(`<p>は</p><p>杏子</p>${"<p>それ</p>".repeat(9)}`);
    state.pageEl!.scrollLeft = -20;
    const range = document.createRange();
    range.setStart(document.querySelectorAll("p")[1].firstChild!, 0);
    document.caretRangeFromPoint = () => range;
    expect(characterAt({ x: 105, y: 2 })).toBe("杏");
  });

  it("is the first of the word for a point on its reading", () => {
    const at = show("<p><ruby>杏子<rt>きょうこ</rt></ruby>は</p>");
    const range = document.createRange();
    range.setStart(document.querySelector("rt")!.firstChild!, 3);
    document.caretRangeFromPoint = () => range;
    const { x, y } = at(1, 0.75);
    const plain = Range.prototype.getBoundingClientRect;
    vi.spyOn(Range.prototype, "getBoundingClientRect").mockImplementation(function (this: Range) {
      const isReading = this.startContainer === range.startContainer;
      return isReading ? new DOMRect(x - 5, y - 5, 10, 10) : plain.call(this);
    });
    expect(characterAt({ x, y })).toBe("杏");
  });

  /** お金 is the word, though only 金 has a reading over it. A saved word cuts the text in front. */
  it.each([
    ["text", "<p>このお<ruby data-front='お'>金<rt>かね</rt></ruby>は</p>"],
    [
      "a saved word",
      "<p>この<span class='bookmarked-word'>お</span><ruby data-front='お'>金<rt>かね</rt></ruby>は</p>",
    ],
  ])("is the first of the word for a point on a reading with kana in front: %s", (_what, html) => {
    const at = show(html);
    const range = document.createRange();
    range.setStart(document.querySelector("rt")!.firstChild!, 1);
    const caretOfPoint = document.caretRangeFromPoint;
    document.caretRangeFromPoint = () => range;
    expect(characterAt(at(3, 0.5))).toBe("お");
    // A browser may give the ruby itself.
    const { x, y } = at(3, 0.5);
    range.setStart(document.querySelector("ruby")!, 1);
    document.elementFromPoint = () => document.querySelector("rt");
    expect(resolveCaretAt(x, y)?.node.textContent).toMatch(/お$/);
    document.elementFromPoint = () => document.querySelector("ruby");
    expect(resolveCaretAt(x, y)?.node.textContent).toBe("金");
    document.caretRangeFromPoint = caretOfPoint;
    expect(characterAt(at(3, 0.25))).toBe("金");
    expect(characterAt(at(2, 0.75))).toBe("お");
  });

  it.each(["か\u309a", "ﾊﾟ"])("starts at the base of a character with a mark: %s", (marked) => {
    const at = show(`<p>${marked}は</p>`);
    vi.spyOn(document, "caretRangeFromPoint").mockImplementation(() => {
      const range = document.createRange();
      range.setStart(document.querySelector("p")!.firstChild!, 2);
      return range;
    });
    const { x, y } = at(0, 0.75);
    expect(resolveCharacterAt(x, y)).toMatchObject({ offset: 0 });
  });

  it("is what the gap gives where the point is level with no character", () => {
    show("<p>それ</p>");
    const node = document.querySelector("p")!.firstChild!;
    vi.spyOn(document, "caretRangeFromPoint").mockImplementation(() => {
      const range = document.createRange();
      range.setStart(node, 2);
      return range;
    });
    for (const [x, y] of [
      [90, 45],
      [20, 15],
    ]) {
      expect(resolveCharacterAt(x, y)).toEqual(resolveCaretAt(x, y));
    }
  });
});

it("leaves the gap behind a word whose reading was taken away before the next character", () => {
  const { x, y } = show("<p>杏子<rp>（</rp><rp>）</rp>は</p>")(1, 0.75);
  expect(resolveCaretAt(x, y)).toMatchObject({ node: { data: "は" }, offset: 0 });
});

describe("a press on the far half of a word's last kanji", () => {
  it("is on that word, with a right click", () => {
    const { x, y } = show("<p>それで杏子は帰った。</p>")(4, 0.75);
    expect(pressedRunAt(x, y)).toMatchObject({ run: "杏子", absStart: 3, absEnd: 5 });
  });

  it("is on that word when held, while a drag from there starts at the gap behind it", () => {
    vi.useFakeTimers();
    const at = show("<p>それで杏子は帰った。</p>");
    const post = vi.fn();
    vi.stubGlobal("ReactNativeWebView", { postMessage: post });
    state.dragMode = "idle";
    setupTouchHandlers();
    const touch = (type: string, { x, y }: { x: number; y: number }) => {
      const points = [{ clientX: x, clientY: y }];
      const event = Object.assign(new Event(type), { touches: points, changedTouches: points });
      state.contentEl!.dispatchEvent(event);
    };
    const sent = () => post.mock.calls.map(([raw]) => JSON.parse(raw)).at(-1);

    // Found first, since the highlight divides the text nodes.
    const [start, end] = [at(1, 0.75), at(3, 0.75)];
    touch("touchstart", at(4, 0.75));
    vi.advanceTimersByTime(500);
    expect(sent()).toMatchObject({ type: "furiganaPin", run: "杏子" });
    touch("touchend", start);
    vi.advanceTimersByTime(100);

    touch("touchstart", start);
    touch("touchmove", end);
    touch("touchend", end);
    expect(sent()).toMatchObject({ type: "selection", text: "で杏" });
    vi.unstubAllGlobals();
  });
});

it("a drag of a finger tells its place with the brackets that do not show", () => {
  const post = vi.fn<(message: string) => void>();
  vi.stubGlobal("ReactNativeWebView", { postMessage: post });
  layout.charsPerLine = 9;
  const at = show(`<p>それ${RUBY}は帰った。</p>`);
  setupTouchHandlers();
  const points = [at(5, 0.25), at(7, 0.25)];
  for (const [type, i] of [
    ["touchstart", 0],
    ["touchmove", 1],
    ["touchend", 1],
  ] as const) {
    const touches = [{ clientX: points[i].x, clientY: points[i].y }];
    const event = Object.assign(new Event(type), { touches, changedTouches: touches });
    state.contentEl!.dispatchEvent(event);
  }
  const sent = post.mock.calls.map(([raw]) => JSON.parse(raw));
  expect(sent.at(-1)).toMatchObject({ type: "selection", text: "帰っ", place: 7 });
  vi.unstubAllGlobals();
});

/** A drag sends its text and ten code units on either side of it. */
it("cuts no kanji in half in the text around a drag", () => {
  const text = `あ${"𠮟る".repeat(9)}。`;
  show(`<p>${text}</p>`);
  const cuts = Array.from(text.slice(10), (_, at) => [at, at + 10]);
  expect(cuts.some(([from, to]) => !text.slice(from, to).isWellFormed())).toBe(true);
  for (const [from, to] of cuts)
    for (const part of Object.values(getSelectedText(from, to)))
      expect(part.isWellFormed(), `${from}`).toBe(true);
});

describe("a selection beside a word with a reading", () => {
  type Point = [index: number, part: number, right?: number];
  /** What is selected from one point to another, in text that has none yet. */
  const select = (from: Point, to: Point, { before = "それで", on = "reading" } = {}) => {
    const at = show(`<p>${before}${RUBY}は</p>`);
    const [start, end] = [from, to].map(([index, part, right = 0]) => {
      const { x, y } = at(index, part);
      return { x: x + right, y };
    });
    const reading = state.pageEl!.querySelector("rt")!;
    if (to[2] && on === "reading") document.elementFromPoint = () => reading;
    const inReading = document.createRange();
    // What a browser names for the blank below a line.
    const behindFirst = document.createRange();
    behindFirst.selectNodeContents(document.createTreeWalker(state.pageEl!, 4).nextNode()!);
    behindFirst.collapse();
    inReading.setStart(reading, 1);
    document.caretRangeFromPoint = (x, y) =>
      on === "white" && x === end.x ? inReading : (caretFromPoint(x, y) ?? behindFirst);
    const said = vi.fn<(message: string) => void>();
    vi.stubGlobal("ReactNativeWebView", { postMessage: said });
    beginDrag(start.x, start.y);
    dragTo(end.x, end.y);
    reportDragged(start.x, start.y);
    return said.mock.calls.map(([raw]) => JSON.parse(raw).text).join();
  };

  it("has the word if it ends behind its last character", () => {
    expect(select([0, 0.2], [3, 0.2])).toBe("それで");
    expect(select([0, 0.2], [3, 0.8])).toBe("それで杏");
    expect(select([0, 0.2], [4, 0.8])).toBe("それで杏子");
  });

  it("has as much of the word as is beside the point on its reading", () => {
    expect(select([0, 0.2], [3, 0.8, 15])).toBe("それで杏");
    expect(select([0, 0.2], [4, 0.8, 15])).toBe("それで杏子");
  });

  it("has it as well in the white beside that, where the browser names a gap in the reading", () => {
    expect(select([0, 0.2], [4, 0.8, 15], { on: "white" })).toBe("それで杏子");
  });

  it("has it as well where the word goes over two lines", () => {
    expect(select([0, 0.2], [4, 0.8, 8], { before: "それでは" })).toBe("それでは杏");
    expect(select([0, 0.2], [5, 0.8, 8], { before: "それでは" })).toBe("それでは杏子");
  });

  it("begins at the character before the word, over both its halves", () => {
    expect(select([2, 0.2], [4, 0.8])).toBe("で杏子");
    expect(select([2, 0.8], [4, 0.8])).toBe("杏子");
    expect(select([2, 0.8], [0, 0.2])).toBe("それで");
  });

  it("begins over both halves of a 。 that ends a text, and not in the blank below it", () => {
    expect(select([0, 0.2], [4, 0.8], { before: "た。" })).toBe("た。杏子は");
    expect(select([1, 0.8], [3, 0.8], { before: "た。" })).toBe("杏子");
    expect(select([1, 0.8], [0, 0.2], { before: "た。" })).toBe("た。");
    expect(select([1, 1.8], [0, 0.2], { before: "た。</p><p>" })).toBe("");
  });

  it.each(["か\u309a", "ﾊﾟ", "葛\u{e0100}"])("begins on a character with a mark: %s", (marked) => {
    const { x, y } = show(`<p>${marked}${RUBY}</p>`)(0, 0.8);
    const node = document.querySelector("p")!.firstChild!;
    expect(isOnJapaneseBefore({ node, offset: marked.length }, x, y)).toBe(true);
  });

  it("has the word if it is made backwards from its last character", () => {
    expect(select([4, 0.8], [1, 0.2])).toBe("れで杏子");
    expect(select([4, 0.8], [4, 0.2])).toBe("子");
    expect(select([4, 0.8], [5, 0.8])).toBe("杏子は");
  });
});
