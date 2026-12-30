import { vi } from "vitest";

/**
 * jsdom has no layout. This stands in for one: the text of `#page` as vertical
 * lines that overflow leftward, scrolled and measured as a browser would.
 */
export const LINE_WIDTH = 20;
export const PAGE_WIDTH = LINE_WIDTH * 5;
const PAGE_HEIGHT = 70;
const OVERHANG = 3;

/** Set `charsPerLine` to fix what the font size would otherwise decide. */
export const layout = {
  charsPerLine: null as number | null,
  contentWidth: PAGE_WIDTH,
  /**
   * How far what is drawn sticks out past the last line, as paragraphs moved to
   * make room for furigana do. Padding after them lies under it at first.
   */
  overhang: OVERHANG,
  /** How many of the last lines lie past the box they are in, where a book gives it a width. */
  linesRunOut: 0,
  /** Nothing has a box, as in a frame that is not displayed. */
  hidden: false,
};

const page = () => document.getElementById("page")!;
const styleOf = (id: string, property: "width" | "fontSize" | "lineHeight") =>
  parseFloat(document.getElementById(id)?.style[property] ?? "") || 0;

const isShown = (node: Node) => !/^(RT|RP|SCRIPT)$/.test(node.parentElement!.tagName);

interface Layout {
  /** Which line each shown character is on, or -1 for one that does not show. */
  lines: Map<Node, number[]>;
  charsPerLine: number | null;
  lineWidth: number;
  pageWidth: number;
  /** Where the last line ends, and what is after it starts. */
  linesEnd: number;
  endPad: number;
  /** How far before the first line the content starts. */
  beginPad: number;
}
let laidOut: Layout | null = null;
const lineOfRule = new WeakMap<Node, number>();
let changes: MutationObserver | null = null;

/** Asked for every character measured, so it is kept until the document changes. */
export function layOut(): Layout {
  if (changes!.takeRecords().length > 0) laidOut = null;
  if (laidOut && laidOut.charsPerLine === layout.charsPerLine) return laidOut;
  const charsPerLine =
    layout.charsPerLine ?? Math.floor(PAGE_HEIGHT / (styleOf("content", "fontSize") || 10));
  const nodes: Node[] = [];
  const walker = document.createTreeWalker(page(), NodeFilter.SHOW_ALL);
  while (walker.nextNode()) nodes.push(walker.currentNode);
  const lines = new Map<Node, number[]>();
  let line = 0;
  let column = 0;
  const breakLine = () => {
    line++;
    column = 0;
  };
  for (const node of nodes) {
    // A rule has a line of its own.
    if (node.nodeName === "HR") {
      if (column > 0) breakLine();
      lineOfRule.set(node, line);
      column = 1;
    }
    if (node.nodeName === "BR" || (node.nodeName === "P" && column > 0)) breakLine();
    if (node.nodeType !== Node.TEXT_NODE) continue;
    lines.set(
      node,
      [...node.textContent!].map((char) => {
        if (!isShown(node) || /\s/.test(char.replace("　", "字"))) return -1;
        if (column === charsPerLine) breakLine();
        column++;
        return line;
      }),
    );
  }
  const lineWidth = styleOf("content", "lineHeight") || LINE_WIDTH;
  const pageWidth = styleOf("page", "width") || PAGE_WIDTH;
  const beginPad = styleOf("begin-spacer", "width");
  return (laidOut = {
    lines,
    charsPerLine: layout.charsPerLine,
    lineWidth,
    pageWidth,
    linesEnd: beginPad + (line + 1 - layout.linesRunOut) * lineWidth,
    endPad: styleOf("end-spacer", "width"),
    beginPad,
  });
}

function scrollWidthOf({ pageWidth, linesEnd, endPad, lineWidth }: Layout): number {
  const drawnEnd = linesEnd + layout.linesRunOut * lineWidth + layout.overhang;
  return Math.max(pageWidth, drawnEnd, linesEnd + endPad);
}

function rectOfElement(this: Element): DOMRect {
  if (layout.hidden) return new DOMRect();
  const { pageWidth, linesEnd, endPad } = layOut();
  if (this.tagName === "HR") return rectOfLines(lineOfRule.get(this)!, lineOfRule.get(this)!, 100);
  if (this.id !== "end-spacer") return new DOMRect(0, 0, pageWidth, 100);
  return new DOMRect(pageWidth - linesEnd - page().scrollLeft - endPad, 0, endPad, 100);
}

function rectOfLines(first: number, last: number, height: number): DOMRect {
  const { lineWidth, pageWidth, beginPad } = layOut();
  const right = pageWidth - beginPad - first * lineWidth - page().scrollLeft;
  const width = (last - first + 1) * lineWidth;
  return new DOMRect(right - width, 0, width, height);
}

export function rangeRect(this: Range): DOMRect {
  if (layout.hidden) return new DOMRect();
  const lines = layOut().lines.get(this.startContainer) ?? [];
  if (this.collapsed) {
    // A caret, drawn after the character before it.
    const before = lines[this.startOffset - 1] ?? -1;
    return before < 0 ? new DOMRect() : rectOfLines(before, before, 0);
  }
  const shown = lines.slice(this.startOffset, this.endOffset).filter((line) => line >= 0);
  return shown.length === 0 ? new DOMRect() : rectOfLines(shown[0], shown.at(-1)!, 10);
}

/** The text of the lines whose right edge is within `[from, to]` of the page. */
function textBetween(from: number, to: number): string {
  let text = "";
  for (const [node, lines] of layOut().lines) {
    lines.forEach((line, i) => {
      if (line < 0) return;
      const { right } = rectOfLines(line, line, 10);
      if (right >= from && right <= to) text += node.textContent![i];
    });
  }
  return text;
}

/** The text of the line at the right edge, where a page starts. */
export const firstLine = () => textBetween(layOut().pageWidth, layOut().pageWidth);
/** All the text the page shows. */
export const shownText = () => textBetween(1, layOut().pageWidth);

/** Undone by `vi.restoreAllMocks()`, but for the method jsdom does not have. */
export function installLayout(): void {
  layout.charsPerLine = null;
  layout.contentWidth = PAGE_WIDTH;
  layout.overhang = OVERHANG;
  layout.linesRunOut = 0;
  layout.hidden = false;
  laidOut = null;
  changes?.disconnect();
  changes = new MutationObserver(() => (laidOut = null));
  changes.observe(document, {
    subtree: true,
    childList: true,
    characterData: true,
    attributeFilter: ["style"],
  });
  Range.prototype.getBoundingClientRect = rangeRect;
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(rectOfElement);
  vi.spyOn(Element.prototype, "clientWidth", "get").mockImplementation(function (this: Element) {
    return this.id === "content" && !layout.hidden ? layout.contentWidth : 0;
  });
  vi.spyOn(Element.prototype, "scrollWidth", "get").mockImplementation(() =>
    layout.hidden ? 0 : scrollWidthOf(layOut()),
  );
  const scrolled = new WeakMap<Element, number>();
  // A browser keeps this within the content, also when the content shrinks.
  const clamp = (left: number) => {
    return Math.min(0, Math.max(left, layOut().pageWidth - scrollWidthOf(layOut())));
  };
  vi.spyOn(Element.prototype, "scrollLeft", "get").mockImplementation(function (this: Element) {
    const left = clamp(scrolled.get(this) ?? 0);
    scrolled.set(this, left);
    return left;
  });
  vi.spyOn(Element.prototype, "scrollLeft", "set").mockImplementation(function (
    this: Element,
    left: number,
  ) {
    scrolled.set(this, clamp(left));
  });
}
