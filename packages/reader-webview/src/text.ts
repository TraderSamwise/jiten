import { isJapanese } from "./japanese";
import { state } from "./state";

const READINGS = ["RT"];
/** How much of the text around a drag goes with it. */
const SELECTION_CONTEXT = 10;
/** The reader looks up no longer one. */
const LONGEST_WORD = 10;
/** An `<rp>` holds the brackets a browser without ruby would show. None here does. */
const NOT_TEXT = ["RT", "RP"];

function isInside(node: Node, tags: string[]): boolean {
  let parent = node.parentNode;
  while (parent && parent !== state.pageEl) {
    if (tags.includes((parent as Element).tagName)) return true;
    parent = parent.parentNode;
  }
  return false;
}

function isBookmarkedWordElement(node: Node | null): node is Element {
  return !!(
    node &&
    node.nodeType === Node.ELEMENT_NODE &&
    (node as Element).classList.contains("bookmarked-word")
  );
}

function firstVisibleTextNode(root: Node): { node: Node; offset: number } | null {
  const w = textWalker(root);
  return w.nextNode() ? { node: w.currentNode, offset: 0 } : null;
}

/** Find the base text node inside a <ruby> element. */
function rubyBaseText(ruby: Element): { node: Node; offset: number } | null {
  return firstVisibleTextNode(ruby);
}

/** Where the word of a ruby starts: at the お of お金, which has no reading over it. */
function startOfRubyWord(ruby: Element): { node: Node; offset: number } | null {
  const base = rubyBaseText(ruby);
  let front = ruby.getAttribute("data-front")?.length ?? 0;
  if (!base || front === 0) return base;
  const walker = textWalker(state.pageEl!);
  walker.currentNode = base.node;
  while (walker.previousNode()) {
    const { length } = walker.currentNode.textContent!;
    if (length >= front) return { node: walker.currentNode, offset: length - front };
    front -= length;
  }
  return base;
}

/** What a point on a ruby is on: the start of the word on its reading, or else the kanji. */
function textOfRubyAt(ruby: Element, x: number, y: number): { node: Node; offset: number } | null {
  const isOnReading = document.elementFromPoint(x, y)?.closest("rt");
  return isOnReading ? startOfRubyWord(ruby) : rubyBaseText(ruby);
}

/** The ruby whose word this character begins, with no reading over it: that of 金 for the お of お金. */
export function rubyOfFront(node: Node, offset: number): Element | null {
  const walker = textWalker(state.pageEl!);
  walker.currentNode = node;
  let between = node.textContent!.length - offset;
  while (between <= LONGEST_WORD && walker.nextNode()) {
    const ruby = walker.currentNode.parentElement!.closest("ruby");
    if (ruby) return (ruby.getAttribute("data-front")?.length ?? 0) >= between ? ruby : null;
    between += walker.currentNode.textContent!.length;
  }
  return null;
}

/**
 * Resolve a caret position that lands on a reader-injected wrapper span
 * back to the underlying visible text node so tap/drag selection remain
 * independent from bookmark highlighting.
 */
export function resolveCaretForBookmarkWrapper(
  node: Node,
  offset: number,
): { node: Node; offset: number } | null {
  if (isBookmarkedWordElement(node)) return firstVisibleTextNode(node);
  if (node.nodeType === Node.ELEMENT_NODE) {
    const child = node.childNodes[offset] ?? node.childNodes[Math.max(0, offset - 1)] ?? null;
    if (isBookmarkedWordElement(child)) return firstVisibleTextNode(child);
  }
  let parent = node.parentNode;
  while (parent && parent !== state.pageEl) {
    if (isBookmarkedWordElement(parent)) return { node, offset };
    parent = parent.parentNode;
  }
  return null;
}

/**
 * Resolve a caret position that may be inside <rt> or on a <ruby> element
 * to the base kanji text node. Returns null if no resolution needed or possible.
 */
export function resolveCaretForRuby(
  node: Node,
  offset: number,
): { node: Node; offset: number } | null {
  // Case 1: text node inside <rt> — map to the start of the word that the reading is for
  if (node.nodeType === Node.TEXT_NODE && isInside(node, READINGS)) {
    let ruby: Node | null = node.parentNode;
    while (ruby && (ruby as Element).tagName !== "RUBY") ruby = ruby.parentNode;
    if (ruby) return startOfRubyWord(ruby as Element);
  }
  // Case 2: element node (e.g. <ruby> or <rt> element itself)
  if (node.nodeType === Node.ELEMENT_NODE) {
    const tag = (node as Element).tagName;
    let ruby: Element | null = null;
    if (tag === "RUBY") ruby = node as Element;
    else if (tag === "RT") {
      ruby = node.parentElement;
      while (ruby && ruby.tagName !== "RUBY") ruby = ruby.parentElement;
      return ruby && startOfRubyWord(ruby);
    }
    if (ruby) return rubyBaseText(ruby);
  }
  return null;
}

/**
 * A word whose ruby was taken away ends its text node, with only its hidden
 * brackets between it and the next. A caret there is before the next character.
 */
function pastHiddenBrackets(node: Node, offset: number): { node: Node; offset: number } {
  let next = node.nextSibling;
  if (offset === node.textContent!.length && next?.nodeName === "RP") {
    while (next?.nodeName === "RP") next = next.nextSibling;
    if (next?.nodeType === Node.TEXT_NODE) return { node: next, offset: 0 };
  }
  return { node, offset };
}

/**
 * Resolve a caretRangeFromPoint result, using elementFromPoint as fallback
 * when caret lands at a text node boundary (offset === length) near ruby.
 */
export function resolveCaretAt(x: number, y: number): { node: Node; offset: number } | null {
  const range = document.caretRangeFromPoint(x, y);
  if (range) {
    const node = range.startContainer;
    const offset = range.startOffset;
    const bookmarkRes = resolveCaretForBookmarkWrapper(node, offset);
    if (bookmarkRes) return bookmarkRes;
    // Try ruby resolution first
    if (node.nodeName === "RUBY") return textOfRubyAt(node as Element, x, y);
    const res = resolveCaretForRuby(node, offset);
    if (res) return res;
    // If offset is at end of text node, caret may have snapped to boundary
    // next to a ruby element — check elementFromPoint
    if (node.nodeType === Node.TEXT_NODE && offset === node.textContent!.length) {
      const el = document.elementFromPoint(x, y);
      if (el) {
        const bookmark = el.closest(".bookmarked-word");
        if (bookmark) {
          const bookmarkText = firstVisibleTextNode(bookmark);
          if (bookmarkText) return bookmarkText;
        }
        const ruby = el.closest("ruby");
        if (ruby) return textOfRubyAt(ruby, x, y);
      }
    }
    if (node.nodeType === Node.TEXT_NODE) return pastHiddenBrackets(node, offset);
  }
  // No range at all — try elementFromPoint
  const el = document.elementFromPoint(x, y);
  if (el) {
    const bookmark = el.closest(".bookmarked-word");
    if (bookmark) {
      const bookmarkText = firstVisibleTextNode(bookmark);
      if (bookmarkText) return bookmarkText;
    }
    const ruby = el.closest("ruby");
    if (ruby) return textOfRubyAt(ruby, x, y);
  }
  return null;
}

/**
 * Where a selection ends at a point: in the gap that the browser names, also behind the last character of
 * a word with a reading, where a tap would have the word. Over its reading and in the white beside that,
 * where the browser names a gap in the reading, it is the gap beside the point.
 */
export function resolveSelectionEndAt(x: number, y: number): { node: Node; offset: number } | null {
  let caret = document.caretRangeFromPoint(x, y);
  const named = caret?.startContainer;
  const on = [document.elementFromPoint(x, y), named, named?.parentElement] as (Element | null)[];
  const ruby = on.find((at) => at?.closest?.("rt"))?.closest("ruby");
  const box = ruby && nearestCharacterBox(ruby, x, y);
  if (box) caret = document.caretRangeFromPoint((box.left + box.right) / 2, y);
  const node = caret?.startContainer;
  if (node?.nodeType !== Node.TEXT_NODE || isInside(node, NOT_TEXT)) return resolveCaretAt(x, y);
  return { node, offset: caret!.startOffset };
}

/** Of a word with a reading, which a browser may break over two lines, the character nearest to a point. */
function nearestCharacterBox(ruby: Element, x: number, y: number): DOMRect | null {
  let [nearest, least]: [DOMRect | null, number] = [null, Infinity];
  const walker = textWalker(ruby);
  while (walker.nextNode()) {
    for (let i = 0; i < walker.currentNode.textContent!.length; i++) {
      const box = boxOf(walker.currentNode, i, i + 1);
      const distance = Math.hypot(x - (box.left + box.right) / 2, y - (box.top + box.bottom) / 2);
      if (distance < least) [nearest, least] = [box, distance];
    }
  }
  return nearest;
}

/**
 * Whether a rect sits on the column the reader is showing.
 *
 * Pagination keeps the neighbouring columns laid out and clipped, so a caret
 * can resolve to text that is off-screen. The tap handler refuses those for the
 * same reason: pinning a run nobody can see is pinning the wrong run.
 */
export function isOnVisiblePage(rect: DOMRect): boolean {
  const pageRect = state.pageEl!.getBoundingClientRect();
  const centre = (rect.left + rect.right) / 2;
  return centre >= pageRect.left && centre <= pageRect.right;
}

/** The letter a caret is behind, which may end another node. With its marks, as in か゚ and ﾊﾟ. */
function letterBefore(node: Node, offset: number): Range | null {
  const walker = textWalker(state.pageEl!);
  walker.currentNode = node;
  let end = offset;
  while (end === 0) {
    if (!walker.previousNode()) return null;
    end = walker.currentNode.textContent!.length;
  }
  // Only the end of it, since a text node can be a whole book.
  const from = Math.max(0, end - 16);
  const text = walker.currentNode.textContent!.slice(from, end);
  const start = text.search(/[\p{L}\p{N}][\p{M}ﾞﾟ]*$/u);
  if (!isJapanese(text, start)) return null;
  const range = document.createRange();
  range.setStart(walker.currentNode, from + start);
  range.setEnd(walker.currentNode, end);
  return range;
}

/**
 * The character under a point, for a tap or a press. A caret is the nearest gap between two,
 * so over the far half of a character it is the one behind it, which a drag wants. Punctuation
 * has no word of its own: its far half stays with the one behind it.
 */
export function resolveCharacterAt(x: number, y: number): { node: Node; offset: number } | null {
  const behind = resolveCaretAt(x, y);
  const caret = document.caretRangeFromPoint(x, y);
  const node = caret?.startContainer;
  if (node?.nodeType !== Node.TEXT_NODE || isInside(node, NOT_TEXT)) return behind;
  // A long reading hangs over the characters beside its word.
  if (document.elementFromPoint(x, y)?.closest("rt")) return behind;
  const letter = letterBefore(node, caret!.startOffset);
  if (!letter || !isOnVisiblePage(letter.getBoundingClientRect())) return behind;
  if (distanceTo(letter, x, y) >= distanceTo(characterRange(behind), x, y)) return behind;
  return { node: letter.startContainer, offset: letter.startOffset };
}

/** Whether a point is on a character of Japanese, be it a 。, that the gap it is nearest to is behind. */
export function isOnJapaneseBefore(gap: { node: Node; offset: number }, x: number, y: number) {
  const character = { node: gap.node, offset: gap.offset - 1 };
  if (gap.offset === 0 || !isJapanese(gap.node.textContent!, character.offset)) return false;
  return distanceTo(characterRange(character), x, y) < Infinity;
}

function characterRange(at: { node: Node; offset: number } | null): Range | null {
  if (!at || at.offset >= at.node.textContent!.length) return null;
  const range = document.createRange();
  range.setStart(at.node, at.offset);
  range.setEnd(at.node, at.offset + 1);
  return range;
}

/**
 * How far a point is from the middle of a character, if it is level with it and near its line.
 * Boxes can overlap: that of a word with a long reading, or of a font wider than its line.
 */
function distanceTo(character: Range | null, x: number, y: number): number {
  if (!character) return Infinity;
  const { left, right, top, bottom, width } = character.getBoundingClientRect();
  const [dx, dy] = [Math.abs(x - (left + right) / 2), Math.abs(y - (top + bottom) / 2)];
  return y >= top && y < bottom && dx <= width ? Math.hypot(dx, dy) : Infinity;
}

function walkerSkipping(root: Node, tags: string[]): TreeWalker {
  return document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node: Node) {
      return isInside(node, tags) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT;
    },
  });
}

let ruler: Range | undefined;

/**
 * Where a part of a text is laid out. By one range for all: a browser brings each one that was made
 * up to date with every node that goes or comes, until it is collected. Of a long book there were
 * tens of thousands, one for each text before the page, and a jump took a minute.
 */
export function boxOf(text: Node, start = 0, end = text.textContent!.length): DOMRect {
  ruler ??= document.createRange();
  // To the text at once. With an end still in the one before it, WebKit until June 2026 compares
  // the two by going through all that come after them.
  ruler.selectNodeContents(text);
  ruler.setStart(text, start);
  ruler.setEnd(text, end);
  return ruler.getBoundingClientRect();
}

/** The text the reader sees: what is looked up, selected and highlighted. */
export function textWalker(root: Node): TreeWalker {
  return walkerSkipping(root, NOT_TEXT);
}

/** How many characters of a part the reader sees. */
export function shownLength(part: Node): number {
  const walker = textWalker(part);
  let length = 0;
  while (walker.nextNode()) length += walker.currentNode.textContent!.length;
  return length;
}

/**
 * The characters a place in the book counts. `<rp>` is among them, because
 * every place saved so far counted it.
 */
export function placeWalker(): TreeWalker {
  return walkerSkipping(state.pageEl!, READINGS);
}

// Convert a node/offset to an absolute character offset within contentEl
export function nodeOffsetToAbsolute(targetNode: Node, targetOffset: number): number {
  const walker = textWalker(state.pageEl!);
  let abs = 0;
  while (walker.nextNode()) {
    if (walker.currentNode === targetNode) return abs + targetOffset;
    abs += walker.currentNode.textContent!.length;
  }
  return abs + targetOffset;
}

// Resolve absolute offset to node/offset pair (survives DOM changes)
export function absoluteToNodeOffset(absOffset: number): { node: Node; offset: number } | null {
  return nodeOffsetIn(textWalker(state.pageEl!), absOffset);
}

/** As above, for an offset that counts what a place does. */
export function placeToNodeOffset(place: number): { node: Node; offset: number } | null {
  return nodeOffsetIn(placeWalker(), place);
}

function nodeOffsetIn(
  walker: TreeWalker,
  absOffset: number,
): { node: Node; offset: number } | null {
  let remaining = absOffset;
  while (walker.nextNode()) {
    const len = walker.currentNode.textContent!.length;
    if (remaining <= len) return { node: walker.currentNode, offset: remaining };
    remaining -= len;
  }
  return null;
}

/** The character at this offset. The offset itself may resolve to the end of the node before. */
export function absoluteToChar(absOffset: number): { node: Node; offset: number } | null {
  return charBefore(absoluteToNodeOffset(absOffset + 1));
}

/** The character at this place. */
export function placeToChar(place: number): { node: Node; offset: number } | null {
  return charBefore(placeToNodeOffset(place + 1));
}

function charBefore(end: { node: Node; offset: number } | null) {
  return end && { node: end.node, offset: end.offset - 1 };
}

/** The place of a character that is known by where it is in the text that shows. */
export function placeOfChar(absOffset: number): number {
  const at = absoluteToChar(absOffset);
  const walker = placeWalker();
  let place = state.sliceCharOffset;
  while (at && walker.nextNode() && walker.currentNode !== at.node)
    place += walker.currentNode.textContent!.length;
  return place + (at?.offset ?? 0);
}

/** How many characters the page holds, counted as a place counts them. */
export function countPlaces(): number {
  const walker = placeWalker();
  let count = 0;
  while (walker.nextNode()) count += walker.currentNode.textContent!.length;
  return count;
}

export type AbsRangeBounds = {
  left: number;
  right: number;
  top: number;
  bottom: number;
  centerX: number;
  centerY: number;
};

// Bounds for the actual visible selection range, excluding ruby annotation text.
export function getAbsRangeBounds(absStart: number, absEnd: number): AbsRangeBounds | null {
  const start = absoluteToChar(absStart);
  const end = absoluteToNodeOffset(absEnd);
  if (!start || !end) return null;

  const range = document.createRange();
  range.setStart(start.node, start.offset);
  range.setEnd(end.node, end.offset);

  const rects = Array.from(range.getClientRects()).filter(
    (rect) => rect.width > 0 || rect.height > 0,
  );
  const fallbackRect = range.getBoundingClientRect();
  const hasFallbackRect = fallbackRect.width > 0 || fallbackRect.height > 0;
  const visibleRects = rects.length > 0 ? rects : hasFallbackRect ? [fallbackRect] : [];

  range.detach();

  if (visibleRects.length === 0) return null;

  const left = Math.min(...visibleRects.map((rect) => rect.left));
  const right = Math.max(...visibleRects.map((rect) => rect.right));
  const top = Math.min(...visibleRects.map((rect) => rect.top));
  const bottom = Math.max(...visibleRects.map((rect) => rect.bottom));

  return {
    left,
    right,
    top,
    bottom,
    centerX: (left + right) / 2,
    centerY: (top + bottom) / 2,
  };
}

/** A cut by length can leave half of a kanji such as 𠮟, which would show as a broken character. */
function withoutHalves(text: string): string {
  return text.replace(/^[\udc00-\udfff]|[\ud800-\udbff]$/g, "");
}

/** The element whose box a text is in lines of: a paragraph, or a part of one set on its own line. */
function blockOf(node: Node): Element | null {
  let element = node.parentElement;
  while (element && element !== state.pageEl) {
    if (/^(block|flow-root|list-item|flex|grid|table)/.test(getComputedStyle(element).display)) {
      return element;
    }
    element = element.parentElement;
  }
  return element;
}

/** The text nodes of `textWalker()`, and each `<br>` and `<hr>` between them. */
function lineWalker(from: Node): TreeWalker {
  const walker = document.createTreeWalker(
    state.pageEl!,
    NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT,
    {
      acceptNode({ nodeName }: Node) {
        if (NOT_TEXT.includes(nodeName)) return NodeFilter.FILTER_REJECT;
        const isWanted = nodeName === "#text" || nodeName === "BR" || nodeName === "HR";
        return isWanted ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
      },
    },
  );
  walker.currentNode = from;
  return walker;
}

/**
 * The text that comes next after a text node, or before it, and the line break that belongs between
 * the two. There is none where the text has its own, as in the books that Aozora marks up.
 */
function besideText(
  node: Node,
  way: "nextNode" | "previousNode",
): { node: Node; lineBreak: "\n" | "" } | null {
  const walker = lineWalker(node);
  let isNewLine = false;
  while (walker[way]()) {
    const other = walker.currentNode;
    if (other.nodeType !== Node.TEXT_NODE) isNewLine = true;
    else if (other.textContent) {
      const [first, second] = way === "nextNode" ? [node, other] : [other, node];
      const hasOwn = /\n\s*$/.test(first.textContent!) || /^\s*\n/.test(second.textContent!);
      isNewLine ||= blockOf(node) !== blockOf(other);
      return { node: other, lineBreak: isNewLine && !hasOwn ? "\n" : "" };
    }
  }
  return null;
}

/**
 * So many characters from a place on, with a line break where the page starts a new line, or a word
 * would reach from one paragraph into the next. Those are not counted, nor are they in the page.
 */
export function getTextFromPosition(node: Node, offset: number, maxChars: number): string {
  let text = node.textContent!.slice(offset, offset + maxChars);
  let left = maxChars - text.length;
  for (let next = besideText(node, "nextNode"); left > 0 && next; ) {
    const part = next.node.textContent!.slice(0, left);
    // Only space can stand between two blocks, and one break is enough there.
    text += (/\n\s*$/.test(text) ? "" : next.lineBreak) + part;
    left -= part.length;
    next = besideText(next.node, "nextNode");
  }
  return withoutHalves(text);
}

/** The same up to a place. It ends in the line break if the place is where a line starts. */
export function getTextBeforePosition(node: Node, offset: number, maxChars: number): string {
  let text = node.textContent!.slice(Math.max(0, offset - maxChars), offset);
  let left = maxChars - text.length;
  for (let previous = besideText(node, "previousNode"); left > 0 && previous; ) {
    const part = previous.node.textContent!.slice(-left);
    text = part + (/^\s*\n/.test(text) ? "" : previous.lineBreak) + text;
    left -= part.length;
    previous = besideText(previous.node, "previousNode");
  }
  return withoutHalves(text);
}

/**
 * What a drag selected, between two offsets, and the characters around it. One that ends over the
 * buttons or the page number has an offset past the end of the page.
 */
export function getSelectedText(
  absStart: number,
  absEnd: number,
): { text: string; prefix: string; suffix: string } {
  const first = absoluteToChar(absStart);
  const last = absoluteToChar(absEnd - 1);
  if (!first) return { text: "", prefix: "", suffix: "" };
  return {
    text: getTextFromPosition(first.node, first.offset, absEnd - absStart),
    prefix: getTextBeforePosition(first.node, first.offset, SELECTION_CONTEXT),
    suffix: last ? getTextFromPosition(last.node, last.offset + 1, SELECTION_CONTEXT) : "",
  };
}
