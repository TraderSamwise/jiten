import { isJapanese } from "./japanese";
import { state } from "./state";

const READINGS = ["RT"];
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
  // Case 1: text node inside <rt> — map to the base text in parent <ruby>
  if (node.nodeType === Node.TEXT_NODE && isInside(node, READINGS)) {
    let ruby: Node | null = node.parentNode;
    while (ruby && (ruby as Element).tagName !== "RUBY") ruby = ruby.parentNode;
    if (ruby) return rubyBaseText(ruby as Element);
  }
  // Case 2: element node (e.g. <ruby> or <rt> element itself)
  if (node.nodeType === Node.ELEMENT_NODE) {
    const tag = (node as Element).tagName;
    let ruby: Element | null = null;
    if (tag === "RUBY") ruby = node as Element;
    else if (tag === "RT") {
      ruby = node.parentElement;
      while (ruby && ruby.tagName !== "RUBY") ruby = ruby.parentElement;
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
        if (ruby) return rubyBaseText(ruby);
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
    if (ruby) return rubyBaseText(ruby);
  }
  return null;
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

/** The text the reader sees: what is looked up, selected and highlighted. */
export function textWalker(root: Node): TreeWalker {
  return walkerSkipping(root, NOT_TEXT);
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

// Extract text between absolute offsets
export function getAbsText(absStart: number, absEnd: number): string {
  const walker = textWalker(state.pageEl!);
  let result = "";
  let pos = 0;
  while (walker.nextNode()) {
    const t = walker.currentNode.textContent!;
    const nodeEnd = pos + t.length;
    if (nodeEnd > absStart && pos < absEnd) {
      const s = Math.max(0, absStart - pos);
      const e = Math.min(t.length, absEnd - pos);
      result += t.slice(s, e);
    }
    pos = nodeEnd;
    if (pos >= absEnd) break;
  }
  return withoutHalves(result);
}

/** A cut by length can leave half of a kanji such as 𠮟, which would show as a broken character. */
function withoutHalves(text: string): string {
  return text.replace(/^[\udc00-\udfff]|[\ud800-\udbff]$/g, "");
}

// Extract text from position forward, walking through text nodes
export function getTextFromPosition(
  startNode: Node,
  startOffset: number,
  maxChars: number,
): string {
  let text = "";
  const walker = textWalker(state.pageEl!);
  walker.currentNode = startNode;
  text += startNode.textContent!.slice(startOffset);
  while (text.length < maxChars && walker.nextNode()) {
    text += walker.currentNode.textContent;
  }
  return withoutHalves(text.slice(0, maxChars));
}

// Extract text backward from position, walking through preceding text nodes
export function getTextBeforePosition(
  startNode: Node,
  startOffset: number,
  maxChars: number,
): string {
  let text = startNode.textContent!.slice(0, startOffset);
  const walker = textWalker(state.pageEl!);
  walker.currentNode = startNode;
  while (text.length < maxChars && walker.previousNode()) {
    text = walker.currentNode.textContent + text;
  }
  if (text.length > maxChars) {
    text = withoutHalves(text.slice(text.length - maxChars));
  }
  return text;
}
