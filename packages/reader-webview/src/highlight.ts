import { state } from "./state";
import { animateResetShift } from "./pagination";
import { textWalker } from "./text";

declare const CSS: { highlights?: HighlightRegistry };
declare class Highlight {
  constructor(...ranges: Range[]);
  add(range: Range): void;
  clear(): void;
}
interface HighlightRegistry {
  set(name: string, highlight: Highlight): void;
  delete(name: string): boolean;
}

// Safari supports CSS.highlights but ::highlight() doesn't paint inside <ruby>.
// We use the Highlight API everywhere it's available (including Safari), and
// supplement with a .highlight class on <ruby> elements for Safari.
const isSafari = /AppleWebKit/.test(navigator.userAgent) && !/Chrome/.test(navigator.userAgent);
const useHighlightAPI = typeof CSS !== "undefined" && CSS.highlights !== undefined;
const HIGHLIGHT_NAME = "word-highlight";

function getHighlightBg(): string {
  const cssVar = getComputedStyle(document.documentElement)
    .getPropertyValue("--reader-highlight-bg")
    .trim();
  if (cssVar) return cssVar;
  return (window as any).__READER_CONFIG__?.theme?.highlightBg || "#2e2e5f";
}

// Keep references so we can clear ranges directly
let activeHighlight: Highlight | null = null;
let activeRanges: Range[] = [];
/** Positions in the book: content before the highlight can arrive while it is up. */
let activeCharRange: { start: number; end: number } | null = null;
let suppressedRubyBookmarks: {
  span: HTMLElement;
  parent: Node;
  nextSibling: Node | null;
  children: Node[];
}[] = [];

function isInsideRuby(node: Node): Element | null {
  let parent = node.parentNode;
  while (parent && parent !== state.contentEl) {
    if ((parent as Element).tagName === "RUBY") return parent as Element;
    parent = parent.parentNode;
  }
  return null;
}

// ---------- Clear ----------

export function clearHighlight(): void {
  clearHighlightPaintOnly();

  if (state.dragMode !== "selecting") {
    animateResetShift();
  }
}

function clearHighlightPaintOnly(): void {
  restoreSuppressedRubyBookmarks();

  if (useHighlightAPI) {
    // Safari vertical-rl: highlight removal computes wrong repaint rects,
    // leaving stale painted pixels. Adding a full-content range before
    // deletion forces WebKit to repaint the entire content area.
    if (isSafari && activeHighlight && state.pageEl) {
      try {
        const fullRange = document.createRange();
        fullRange.selectNodeContents(state.pageEl);
        activeHighlight.add(fullRange);
      } catch {}
    }
    CSS.highlights!.delete(HIGHLIGHT_NAME);
    if (activeHighlight) {
      activeHighlight.clear();
      activeHighlight = null;
    }
    for (let i = 0; i < activeRanges.length; i++) {
      activeRanges[i].detach();
    }
    activeRanges = [];
  } else {
    clearHighlightSpan();
  }

  // Always clear ruby highlight classes (used as supplement on Safari)
  clearRubyHighlight();
  activeCharRange = null;
}

export const isHighlighted = () => activeCharRange !== null;

/**
 * After text was put in front or taken from there. Positions go by the start of what is loaded, which
 * moved by a count that has more in it than what shows, such as the brackets around a reading.
 */
export function moveTextPositions(by: number): void {
  state.lastTapCharOffset += by;
  if (state.dragStart !== null) {
    state.dragStart.onward += by;
    state.dragStart.backward += by;
  }
  if (state.dragEnd !== null) state.dragEnd += by;
  if (!activeCharRange) return;
  activeCharRange = { start: activeCharRange.start + by, end: activeCharRange.end + by };
}

export function withPreservedHighlight(mutator: () => void): void {
  const previousRange = activeCharRange;
  if (previousRange) clearHighlightPaintOnly();
  try {
    mutator();
  } finally {
    if (previousRange) {
      highlightAbsRange(
        previousRange.start - state.sliceCharOffset,
        previousRange.end - state.sliceCharOffset,
      );
    }
  }
}

function clearRubyHighlight(): void {
  // Query rt separately so we catch any orphaned rt.highlight even if ruby class already removed
  const rubies = state.contentEl!.querySelectorAll("ruby.highlight");
  for (let i = 0; i < rubies.length; i++) {
    rubies[i].classList.remove("highlight", "highlight-cont");
    (rubies[i] as HTMLElement).style.boxShadow = "";
  }
  const rts = state.contentEl!.querySelectorAll("rt.highlight");
  for (let i = 0; i < rts.length; i++) {
    rts[i].classList.remove("highlight", "highlight-cont");
    (rts[i] as HTMLElement).style.boxShadow = "";
  }
}

function clearHighlightSpan(): void {
  const spans = state.contentEl!.querySelectorAll("span.highlight");
  if (spans.length === 0) return;
  for (let i = 0; i < spans.length; i++) {
    const span = spans[i];
    const parent = span.parentNode!;
    while (span.firstChild) {
      parent.insertBefore(span.firstChild, span);
    }
    parent.removeChild(span);
    parent.normalize();
  }
  void state.contentEl!.offsetWidth;
}

function closestRubyBookmarkSpan(node: Node): HTMLElement | null {
  let parent = node.parentNode;
  let bookmark: HTMLElement | null = null;

  while (parent && parent !== state.contentEl) {
    if (parent.nodeType === Node.ELEMENT_NODE) {
      const element = parent as HTMLElement;
      if (element.classList.contains("bookmarked-word")) {
        bookmark = element;
      }
      if (element.tagName === "RUBY") {
        return bookmark;
      }
    }
    parent = parent.parentNode;
  }

  return null;
}

function suppressOverlappingRubyBookmarks(absStart: number, absEnd: number): void {
  restoreSuppressedRubyBookmarks();

  // iOS Safari clips ruby annotations when a selected ruby contains an inline
  // bookmark wrapper. Temporarily remove that wrapper while selection is active.
  const walker = textWalker(state.contentEl!);
  const spans = new Set<HTMLElement>();
  let pos = 0;
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    const len = node.textContent!.length;
    if (pos + len > absStart && pos < absEnd) {
      const span = closestRubyBookmarkSpan(node);
      if (span) spans.add(span);
    }
    pos += len;
    if (pos >= absEnd) break;
  }

  for (const span of spans) {
    const parent = span.parentNode;
    if (!parent) continue;
    const children = Array.from(span.childNodes);
    suppressedRubyBookmarks.push({
      span,
      parent,
      nextSibling: span.nextSibling,
      children,
    });
    while (span.firstChild) {
      parent.insertBefore(span.firstChild, span);
    }
    parent.removeChild(span);
  }
}

function restoreSuppressedRubyBookmarks(): void {
  if (suppressedRubyBookmarks.length === 0) return;

  for (let i = suppressedRubyBookmarks.length - 1; i >= 0; i--) {
    const { span, parent, nextSibling, children } = suppressedRubyBookmarks[i];
    if (!parent.isConnected) continue;
    const anchor = nextSibling && nextSibling.parentNode === parent ? nextSibling : null;
    parent.insertBefore(span, anchor);
    for (const child of children) {
      if (child.parentNode) {
        span.appendChild(child);
      }
    }
  }

  suppressedRubyBookmarks = [];
}

// ---------- Apply ----------

export function applyHighlight(startDelta: number, len: number): void {
  const start = state.lastTapCharOffset - state.sliceCharOffset + (startDelta || 0);
  highlightAbsRange(start, start + len);
}

export function highlightAbsRange(absStart: number, absEnd: number): void {
  if (absEnd <= absStart) return;
  // Whoever looks at a word waits for no turn any more.
  state.turnAwaited = null;
  activeCharRange = {
    start: state.sliceCharOffset + absStart,
    end: state.sliceCharOffset + absEnd,
  };
  if (absStart < 0) absStart = 0;
  suppressOverlappingRubyBookmarks(absStart, absEnd);

  if (useHighlightAPI) {
    highlightAbsRangeAPI(absStart, absEnd);
    // On Safari, ::highlight() doesn't paint inside <ruby>.
    // Supplement by adding .highlight class to affected ruby elements.
    if (isSafari) {
      highlightRubyElements(absStart, absEnd);
      markContinuationRubies();
    }
  } else {
    highlightAbsRangeSpan(absStart, absEnd);
    markContinuationRubies();
  }
}

// ---------- CSS Custom Highlight API path ----------

function highlightAbsRangeAPI(absStart: number, absEnd: number): void {
  const walker = textWalker(state.contentEl!);

  const ranges: Range[] = [];
  let pos = 0;
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    const len = node.textContent!.length;
    if (pos + len > absStart && pos < absEnd) {
      const sliceStart = Math.max(0, absStart - pos);
      const sliceEnd = Math.min(len, absEnd - pos);
      const range = new Range();
      range.setStart(node, sliceStart);
      range.setEnd(node, sliceEnd);
      ranges.push(range);
    }
    pos += len;
    if (pos >= absEnd) break;
  }

  if (ranges.length === 0) return;
  activeRanges = ranges;
  activeHighlight = new Highlight(...ranges);
  CSS.highlights!.set(HIGHLIGHT_NAME, activeHighlight);
}

// ---------- Ruby supplement for Safari ----------

function highlightRubyElements(absStart: number, absEnd: number): void {
  const walker = textWalker(state.contentEl!);
  const rubies = new Set<Element>();
  let pos = 0;
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    const len = node.textContent!.length;
    if (pos + len > absStart && pos < absEnd) {
      const ruby = isInsideRuby(node);
      if (ruby && !rubies.has(ruby)) {
        ruby.classList.add("highlight");
        const rts = ruby.getElementsByTagName("rt");
        for (let i = 0; i < rts.length; i++) rts[i].classList.add("highlight");
        rubies.add(ruby);
      }
    }
    pos += len;
    if (pos >= absEnd) break;
  }
}

// ---------- Mark ruby highlights in 2nd+ column of their <p> ----------

function markContinuationRubies(): void {
  const rubies = state.contentEl!.querySelectorAll("ruby.highlight");
  if (rubies.length === 0) return;
  const lineW = parseFloat(getComputedStyle(state.contentEl!).lineHeight) || 24;

  for (let i = 0; i < rubies.length; i++) {
    const ruby = rubies[i];
    // Find parent <p>
    let p: Element | null = ruby.parentElement;
    while (p && p.tagName !== "P") p = p.parentElement;
    if (!p) continue;

    const pRect = p.getBoundingClientRect();
    const rubyRect = ruby.getBoundingClientRect();
    // In vertical-rl, first column is at the right edge of the <p>.
    // If the ruby's right edge is more than one line-width from the <p>'s right,
    // it's in a continuation column.
    if (pRect.right - rubyRect.right > lineW * 0.5) {
      ruby.classList.add("highlight-cont");
      // Use full line-width as box-shadow offset — guaranteed to bridge
      // to previous column. Solid color just merges with adjacent highlight.
      const rts = ruby.getElementsByTagName("rt");
      for (let j = 0; j < rts.length; j++) {
        rts[j].classList.add("highlight-cont");
        // offset-x=5, spread=5: extends ~10px right, 5px top/bottom (fills height), 0px left
        (rts[j] as HTMLElement).style.boxShadow = "5px 0 0 5px " + getHighlightBg();
      }
    }
  }
}

// ---------- Span fallback path ----------

function highlightAbsRangeSpan(absStart: number, absEnd: number): void {
  const walker = textWalker(state.contentEl!);

  const nodes: { node: Text; start: number }[] = [];
  let pos = 0;
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    const len = node.textContent!.length;
    if (pos + len > absStart && pos < absEnd) {
      nodes.push({ node, start: pos });
    }
    pos += len;
    if (pos >= absEnd) break;
  }

  const wrappedRubies = new Set<Element>();

  for (const { node, start } of nodes) {
    const sliceStart = Math.max(0, absStart - start);
    const sliceEnd = Math.min(node.textContent!.length, absEnd - start);

    // If inside a <ruby>, add highlight class directly (no DOM restructuring)
    const ruby = isInsideRuby(node);
    if (ruby) {
      if (!wrappedRubies.has(ruby)) {
        ruby.classList.add("highlight");
        const rts = ruby.getElementsByTagName("rt");
        for (let i = 0; i < rts.length; i++) rts[i].classList.add("highlight");
        wrappedRubies.add(ruby);
      }
      continue;
    }

    let target: Text = node;
    if (sliceStart > 0) {
      target = target.splitText(sliceStart);
    }
    if (sliceEnd - sliceStart < target.textContent!.length) {
      target.splitText(sliceEnd - sliceStart);
    }
    const span = document.createElement("span");
    span.className = "highlight";
    target.parentNode!.insertBefore(span, target);
    span.appendChild(target);
  }
}
