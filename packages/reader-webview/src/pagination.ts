import { isHighlighted, moveTextPositions } from "./highlight";
import { state } from "./state";
import { boxOf, countPlaces, placeToChar, placeWalker, shownLength } from "./text";

declare const window: Window & {
  __READER_CONFIG__: {
    targetLocalChar?: number;
    sliceCharOffset?: number;
    totalChars?: number;
  };
  ReactNativeWebView: { postMessage(msg: string): void };
};

/**
 * Tell RN something about the slice the page holds. RN may have sent another
 * one since, so the report names its slice and gives positions in the book.
 */
export function postSliceReport(report: { type: string; [field: string]: unknown }): void {
  window.ReactNativeWebView.postMessage(JSON.stringify({ ...report, sliceId: state.sliceId }));
}

let layoutDue = false;

/** Lay out the page at its canonical place, once whatever else changes this frame has. */
export function layOutOnNextFrame(): void {
  layoutDue = true;
  requestAnimationFrame(layOutIfDue);
}

function layOutIfDue(): void {
  if (!layoutDue) return;
  layoutDue = false;
  updateSizing();
  paginate();
  const target = state.canonicalCharOffset - state.sliceCharOffset;
  if (target > 0) {
    alignToTargetChar(target);
    reportPageRendered();
  } else {
    goToPage(1);
  }
}

/** Before a change to what is shown or how: keep the place, or the one being turned to. */
export function holdPlace(): number {
  // Another width is another page, and no answer to the press.
  state.turnAwaited = null;
  const turned = cancelPageAnimation();
  resetPageShift();
  if (state.canonicalCharOffset < 0) {
    state.canonicalCharOffset = turned ? measurePlace() : state.reportedPlace;
  }
  return state.canonicalCharOffset;
}

/** False in a frame that is not displayed. It measures as the first page, and the last. */
function isDisplayed(): boolean {
  return state.pageEl!.getBoundingClientRect().width > 0;
}

/** The place at the start of what is shown. */
function measurePlace(): number {
  return isDisplayed() ? state.sliceCharOffset + measureFirstVisibleChar() : state.reportedPlace;
}

/** Ceil that snaps to the nearest integer when within sub-pixel tolerance. */
function ceilPages(scrollW: number, colW: number): number {
  const raw = scrollW / colW;
  return raw - Math.floor(raw) < 0.01 ? Math.round(raw) : Math.ceil(raw);
}

function getContentW(): number {
  const cs = getComputedStyle(state.contentEl!);
  return (
    state.contentEl!.clientWidth -
    (parseFloat(cs.paddingLeft) || 0) -
    (parseFloat(cs.paddingRight) || 0)
  );
}

function getLineW(): number {
  const cs = getComputedStyle(state.contentEl!);
  return parseFloat(cs.lineHeight) || Math.round(parseFloat(cs.fontSize) * 1.5);
}

// Move raw content into #page and remove #raw staging element.
export function setupContent(): void {
  const raw = document.getElementById("raw")!;
  while (raw.firstChild) {
    state.pageEl!.appendChild(raw.firstChild);
  }
  raw.remove();
}

// Responsive sizing
export function updateSizing(): void {
  const h = document.documentElement.clientHeight - state.controlsH;
  const w = document.documentElement.clientWidth;
  if (h > 0) state.contentEl!.style.height = h + "px";
  if (w > 0) state.contentEl!.style.width = w + "px";
}

// Size the page to whole lines and count the pages.
// In vertical-rl, text creates columns that overflow leftward.
export function paginate(): void {
  const cW = getContentW();
  const lineW = getLineW();
  // Snap page width to whole lines so page boundaries never cut through text
  state.columnWidth = Math.floor(cW / lineW) * lineW;
  state.pageEl!.style.width = state.columnWidth + "px";
  // Remove stale spacers before measuring (content changed)
  document.getElementById("end-spacer")?.remove();
  document.getElementById("begin-spacer")?.remove();
  fitPagesToContent();
  // Without a width every page is the last one, and the book would be saved as read.
  state.paginated = state.columnWidth > 0;
}

// ---------------------------------------------------------------------------
// Edge spacers: the one at the beginning puts the page a book is opened at on
// the page grid, and the one at the end fills the last page. So every offset a
// turn goes to is a multiple of columnWidth, and no turn is cut short.
// ---------------------------------------------------------------------------

/** The spacer after the content. It is there, if with no width, to say where that ends. */
function endSpacer(): HTMLElement {
  let spacer = document.getElementById("end-spacer");
  if (!spacer) {
    spacer = document.createElement("div");
    spacer.id = "end-spacer";
    spacer.style.minHeight = "1px";
    state.pageEl!.appendChild(spacer);
  }
  return spacer;
}

/**
 * How far the lines go: to where the padding starts. `scrollWidth` also has what
 * sticks out past the last line, as paragraphs moved to make room for furigana do,
 * and the padding lies under that instead of coming after it.
 */
function linesWidth(): number {
  const { right } = state.pageEl!.getBoundingClientRect();
  return right - endSpacer().getBoundingClientRect().right - state.pageEl!.scrollLeft;
}

/** Text past the last line, where a book gives a block less width than its lines take. */
let runOutWidth = 0;

/** How wide the content is, without the padding after it. A lone page counts as full. */
function contentWidth(): number {
  return linesWidth() + runOutWidth;
}

/** Count the pages, and pad the END (left side in vertical-rl) so the last is reachable. */
function fitPagesToContent(): void {
  const scrollLeft = state.pageEl!.scrollLeft;
  const spacer = endSpacer();
  spacer.style.width = "0px";
  state.pageEl!.appendChild(spacer); // Content may have been added after it.
  const lines = linesWidth();
  const past = state.pageEl!.scrollWidth - lines;
  // Less than a line is not text to turn to.
  runOutWidth = past >= getLineW() ? past : 0;
  state.totalPages = Math.max(1, ceilPages(contentWidth(), state.columnWidth));
  spacer.style.width = Math.max(0, state.totalPages * state.columnWidth - lines) + "px";
  // Without the padding the page may have been scrolled back. What sticks out is not scrolled to.
  const kept = Math.max(scrollLeft, -lastOffset());
  // Setting it, even to what it is, stops a smooth scroll.
  if (state.pageEl!.scrollLeft !== kept) state.pageEl!.scrollLeft = kept;
}

function beginPadding(): number {
  return parseFloat(document.getElementById("begin-spacer")?.style.width ?? "") || 0;
}

/**
 * Pad the BEGINNING (right side in vertical-rl) by the least that puts what is
 * `offset` into the content at the start of a page. Does not scroll.
 */
function padBeginToGrid(offset: number): void {
  document.getElementById("begin-spacer")?.remove();
  const cW = state.columnWidth;
  // Less than nothing when what arrived is narrower than the padding it takes the place of.
  const width = (cW - (offset % cW)) % cW;
  if (!(width > 0)) return;
  const spacer = document.createElement("div");
  spacer.id = "begin-spacer";
  spacer.style.minHeight = "1px";
  spacer.style.width = width + "px";
  state.pageEl!.insertBefore(spacer, state.pageEl!.firstChild);
}

const boxOfChar = (text: Node, offset: number) =>
  boxOf(text, offset, Math.min(offset + 1, text.textContent!.length));

// Find the nearest char to absOffset that has a non-zero bounding rect.
// Scans forward first (up to 50 chars), then backward.
function findRenderedChar(absOffset: number): number {
  const isRendered = ({ node, offset }: { node: Node; offset: number }) => {
    const box = boxOfChar(node, offset);
    return box.width > 0 || box.height > 0;
  };
  // Try forward
  for (let delta = 0; delta <= 50; delta++) {
    const pos = placeToChar(absOffset + delta);
    if (!pos) break;
    if (isRendered(pos)) return absOffset + delta;
  }
  // Try backward
  for (let delta = 1; delta <= 50; delta++) {
    if (absOffset - delta < 0) break;
    const pos = placeToChar(absOffset - delta);
    if (!pos) break;
    if (isRendered(pos)) return absOffset - delta;
  }
  return absOffset; // give up, use original
}

// Align so the column containing targetLocalChar is the rightmost visible column.
// Sets canonicalCharOffset to prevent drift on repeated layout changes.
// That line starts a page: the beginning is padded for it, and pages are turned from there.
export function alignToTargetChar(targetLocalChar: number): void {
  const alignTarget = findRenderedChar(targetLocalChar);
  const pos = placeToChar(alignTarget);
  if (!pos) {
    // The text is shorter than when the place was saved.
    const lastChar = countPlaces() - 1;
    if (lastChar >= 0) alignToTargetChar(lastChar);
    else goToPage(1);
    return;
  }

  // Reset prepend tracking
  state.totalPrependWidth = 0;
  state.prependedPages = 0;

  // Measure char position with scrollLeft reset to 0
  state.pageEl!.scrollLeft = 0;
  const charRect = boxOfChar(pos.node, pos.offset);

  // The place asked for stays the place, though it is not a character that shows.
  state.canonicalCharOffset = state.sliceCharOffset + targetLocalChar;
  if (charRect.width < 1 && charRect.height < 1) {
    goToPage(1);
    return;
  }

  const pageRect = state.pageEl!.getBoundingClientRect();
  const D = pageRect.right - charRect.right;
  const lineW = getLineW();
  const intoContent = Math.floor(D / lineW) * lineW - beginPadding();
  padBeginToGrid(intoContent);
  fitPagesToContent();
  const offset = intoContent + beginPadding();

  state.pageEl!.scrollLeft = -offset;
  state.currentPage = Math.round(offset / state.columnWidth) + 1;
  state.currentPage = Math.max(1, Math.min(state.currentPage, state.totalPages));
  updatePageInfo();
  reportScroll();
}

const isNowhere = ({ width, height }: DOMRect) => width < 1 && height < 1;
const middleOf = ({ left, right }: DOMRect) => (left + right) / 2;

/**
 * How many characters of a text come before the first that `isPast` holds for, by the middle of its
 * line. Each is at or to the left of the one before, so a few of them tell, however long the text is.
 */
function countBefore(text: Text, isPast: (middle: number) => boolean): number {
  let low = 0;
  let high = text.length;
  while (low < high) {
    const half = (low + high) >> 1;
    let at = half;
    let box = boxOf(text, at, at + 1);
    while (isNowhere(box) && ++at < high) box = boxOf(text, at, at + 1);
    if (at < high && !isPast(middleOf(box))) low = at + 1;
    else high = half;
  }
  return low;
}

// Measure the last visible character on the current page.
// Returns a 0-based char index within the WebView's current content,
// or -1 if nothing is measurable.
export function measureLastVisibleChar(): number {
  // Use pageEl (the actual visible column) not contentEl (which includes padding).
  const viewRect = state.pageEl!.getBoundingClientRect();

  const walker = placeWalker();
  let charCount = 0;
  let lastVisible = -1;

  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    const len = node.textContent!.length;
    if (len === 0) {
      charCount += len;
      continue;
    }

    // Get the bounding rect of the whole text node
    const nodeRect = boxOf(node);

    // Skip non-rendered nodes (whitespace between elements)
    // Use < 1 threshold for subpixel values that round to 0
    if (isNowhere(nodeRect)) {
      charCount += len;
      continue;
    }

    // In vertical-rl, text flows right-to-left. Nodes further in the document
    // have smaller left values. The visible area is bounded by viewRect.
    // Entirely to the left of the viewport = offscreen (past what we've read)
    if (nodeRect.right < viewRect.left) {
      charCount += len;
      // Past the visible area — all subsequent nodes are even further left
      break;
    }

    // Entirely to the right of viewport = not yet visible (before current page)
    if (nodeRect.left > viewRect.right) {
      charCount += len;
      continue;
    }

    // Node is at least partially visible. A character is if the middle of its line is.
    const last = countBefore(node, (middle) => middle < viewRect.left) - 1;
    if (last >= 0 && middleOf(boxOf(node, last, last + 1)) <= viewRect.right) {
      lastVisible = charCount + last;
    }

    charCount += len;
  }

  return lastVisible;
}

// Measure the first visible character on the current page.
// Returns a 0-based char index within the WebView's current content,
// or the one after the text before it when the page is blank, as the last page
// of a book can be.
export function measureFirstVisibleChar(): number {
  // Use pageEl (the actual visible column) not contentEl (which includes padding
  // and would pick up chars from adjacent clipped columns).
  const viewRect = state.pageEl!.getBoundingClientRect();

  const walker = placeWalker();
  let charCount = 0;
  let afterEarlierText = 0;

  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    const len = node.textContent!.length;
    if (len === 0) {
      charCount += len;
      continue;
    }

    const nodeRect = boxOf(node);

    // Skip non-rendered nodes (whitespace between elements)
    if (isNowhere(nodeRect)) {
      charCount += len;
      continue;
    }

    // In vertical-rl, text flows right-to-left.
    // Entirely to the left of the viewport = past what we've read
    if (nodeRect.right < viewRect.left) {
      charCount += len;
      break;
    }

    // Entirely to the right of viewport = not yet visible
    if (nodeRect.left > viewRect.right) {
      charCount += len;
      afterEarlierText = charCount;
      continue;
    }

    // Node is at least partially visible — find first visible char
    const earlier = countBefore(node, (middle) => middle <= viewRect.right);
    for (let i = earlier; i < len; i++) {
      const charRect = boxOf(node, i, i + 1);
      if (isNowhere(charRect)) continue; // skip non-rendered chars
      if (middleOf(charRect) >= viewRect.left) return charCount + i;
      break;
    }
    if (earlier > 0) afterEarlierText = charCount + earlier;

    charCount += len;
  }

  return afterEarlierText;
}

const BLOCK = /^(?:BLOCKQUOTE|DIV|DL|H\d|OL|P|TABLE|UL)$/;

/**
 * Starts at the character, or behind the first line that ends between it and the one before. What
 * stands there has no place, such as a picture or a blank line, and comes with the text after it.
 */
function rangeFromLineOf(char: { node: Node; offset: number }): Range {
  const range = document.createRange();
  range.setStart(char.node, char.offset);
  const walker = placeWalker();
  walker.currentNode = char.node;
  let at = char.offset === 0 ? walker.previousNode() : null;
  while (at && at.textContent === "") at = walker.previousNode();
  while (at && at !== state.pageEl) {
    const next: Node | null = at.nextSibling;
    at = next ?? at.parentNode!;
    const isBlock = BLOCK.test(at.nodeName);
    if (next && isBlock) range.setStartBefore(at);
    else if (isBlock || at.nodeName === "BR") range.setStartAfter(at);
    if (isBlock || at.nodeName === "BR" || (next && at.contains(char.node))) break;
  }
  return range;
}

// Replace content after localCharIndex with new HTML.
// localCharIndex is 0-based within the current WebView content, or null if all of that stays.
export function replaceOffscreenContent(localCharIndex: number | null, newHtml: string): void {
  // Delete everything from this character to end of #page, with what begins its line.
  const next = localCharIndex === null ? null : placeToChar(localCharIndex);
  if (next) {
    const range = rangeFromLineOf(next);
    range.setEndAfter(state.pageEl!.lastChild!);
    range.deleteContents();
  }

  // Parse new HTML and append children to #page
  const temp = document.createElement("div");
  temp.innerHTML = newHtml;
  while (temp.firstChild) {
    state.pageEl!.appendChild(temp.firstChild);
  }

  // Recalculate pagination
  fitPagesToContent();
  state.paginated = true;
  updatePageInfo();
}

function updatePageInfo(): void {
  const firstChar = measureFirstVisibleChar();
  const globalChar = state.sliceCharOffset + firstChar;
  const pct = state.totalChars > 0 ? ((globalChar / state.totalChars) * 100).toFixed(1) : "0.0";
  state.pageNumEl!.textContent = pct + "%";
  state.pageNumEl!.setAttribute("aria-label", pct + "%, go to another place");
  // At the end of the book it can be pressed, and says so. So it can where more text is to come, as a
  // press asks for that again if it failed.
  const isEnd = isAtEndOfBook();
  state.btnNext!.disabled = !state.paginated && isAtLastOffset();
  if (isEnd) state.btnNext!.setAttribute("aria-disabled", "true");
  else state.btnNext!.removeAttribute("aria-disabled");
  const offset = animTimer === null ? -state.pageEl!.scrollLeft : animTargetScroll;
  state.btnPrev!.disabled = isStartOfBook(offset);
}

/**
 * Whether nothing that shows is before the page at `offset`. Aozora's books begin with a blank line, and
 * where pages are turned from a place behind it, it would be a page of its own, and an empty one.
 */
function isStartOfBook(offset: number): boolean {
  if (offset <= 0 || state.sliceCharOffset > 0) return offset <= 0 && state.sliceCharOffset <= 0;
  const isBefore = (box: DOMRect) =>
    !isNowhere(box) &&
    state.pageEl!.getBoundingClientRect().right - middleOf(box) < offset + state.pageEl!.scrollLeft;
  const picture = state.pageEl!.querySelector(".picture");
  // By its first line, as its words can take several.
  const box = picture && (picture.getClientRects()[0] ?? picture.getBoundingClientRect());
  if (box && isBefore(box)) return false;
  const walker = placeWalker();
  while (walker.nextNode()) {
    const text = walker.currentNode;
    const at = text.textContent!.search(/\S/);
    if (at >= 0 && !isNowhere(boxOfChar(text, at))) return !isBefore(boxOfChar(text, at));
  }
  return true;
}

function lastOffset(): number {
  return (state.totalPages - 1) * state.columnWidth;
}

function isAtLastOffset(): boolean {
  return -state.pageEl!.scrollLeft >= lastOffset() - 1;
}

const isBookLoaded = () => state.loadedEndChar >= state.totalChars;
const isAtEndOfBook = () => state.paginated && isAtLastOffset() && isBookLoaded();

/** Whether nothing of the content is still to come. The padding after it is not content. */
function isEndShown(): boolean {
  if (!isDisplayed()) return false;
  const shownTo = state.columnWidth - state.pageEl!.scrollLeft;
  return isAtLastOffset() || shownTo >= contentWidth() - 1;
}

// Helper: report last visible char to RN for streaming prefetch.
function reportPageRendered(): void {
  const lastChar = measureLastVisibleChar();
  if (lastChar >= 0) {
    postSliceReport({
      type: "pageRendered",
      // Should a browser make more or fewer characters of markup than were counted, the end is where
      // it is laid out. The reader would wait for the others, or go on behind what it has sent.
      lastCharOffset: isEndShown()
        ? state.loadedEndChar - 1
        : Math.min(state.sliceCharOffset + lastChar, state.loadedEndChar - 1),
      localPage: state.currentPage,
      pagesAhead: state.totalPages - state.currentPage,
      turnAwaited: state.turnAwaited ?? undefined,
    });
  }
  setTimeout(letGoOfReadPages);
}

/** How many pages stay behind the reader, who is not to meet the edge by leafing back a little. */
const PAGES_KEPT = 20;
/** How many more there are before any go, so that it is not done at each turn. */
const PAGES_TO_GO = 20;

/**
 * Takes away what was read long ago, or each page turned would be measured against all of it. What
 * goes are whole pieces, as they begin with a line, so the lines that stay are where they were.
 * Turning back to where they begin has RN send what is before, as for any place.
 */
function letGoOfReadPages(): void {
  const isBusy =
    animTimer !== null || layoutDue || state.shiftOffset !== 0 || state.dragMode !== "idle";
  if (isBusy || isHighlighted() || !isDisplayed()) return;
  const prevBeginPad = beginPadding();
  const prevOffset = -state.pageEl!.scrollLeft - prevBeginPad;
  const cW = state.columnWidth;
  // Only by what has been measured: a page without a width has no pages behind it.
  const isMuchBehind = cW > 0 && prevOffset >= (PAGES_KEPT + PAGES_TO_GO) * cW;
  if (!isMuchBehind || state.miscountedSliceId === state.sliceId) return;

  const pageRight = state.pageEl!.getBoundingClientRect().right;
  const isFarBehind = (start: number) => {
    const char = placeToChar(findRenderedChar(start - state.sliceCharOffset));
    if (!char) return false;
    const { right } = boxOf(char.node, char.offset, char.offset + 1);
    return right - pageRight >= PAGES_KEPT * cW;
  };
  let start = state.sliceCharOffset;
  for (const each of state.pieceStarts) {
    if (!isFarBehind(each)) break;
    start = each;
  }
  if (start === state.sliceCharOffset) return;
  // Where a browser counts the text otherwise, some of it would be lost at the cut.
  if (countPlaces() !== state.loadedEndChar - state.sliceCharOffset) {
    state.miscountedSliceId = state.sliceId;
    return;
  }
  const first = placeToChar(start - state.sliceCharOffset)!;

  const prevWidth = linesWidth() - prevBeginPad;
  document.getElementById("begin-spacer")?.remove();
  const range = rangeFromLineOf(first);
  range.setEnd(range.startContainer, range.startOffset);
  range.setStart(state.pageEl!, 0);
  const gone = range.extractContents();
  const offset = prevOffset - (prevWidth - linesWidth());
  padBeginToGrid(offset);
  state.pageEl!.scrollLeft = -(offset + beginPadding());

  moveTextPositions(start - state.sliceCharOffset - shownLength(gone));
  state.sliceCharOffset = start;
  state.pieceStarts = state.pieceStarts.filter((each) => each >= start);
  fitPagesToContent();
  state.currentPage = Math.round(-state.pageEl!.scrollLeft / cW) + 1;
  updatePageInfo();
  postSliceReport({ type: "frontLetGo", startChar: start });
}

// Navigate to an explicit page number. Used for percent-jump and initial load.
// Sets scrollLeft from page number (page-grid aligned).
export function goToPage(page: number): void {
  page = Math.max(1, Math.min(page, state.totalPages));
  state.pageEl!.scrollLeft = -((page - 1) * state.columnWidth);
  state.currentPage = page;
  updatePageInfo();
  reportScroll();
  reportPageRendered();
}

let animTargetScroll = 0;
let animTimer: ReturnType<typeof setTimeout> | null = null;
const isSafari = /AppleWebKit/.test(navigator.userAgent) && !/Chrome/.test(navigator.userAgent);

// Scroll to an absolute offset (positive distance from right edge).
// Handles animated vs instant, derives currentPage, reports to RN.
function scrollToOffset(offset: number): void {
  const cW = state.columnWidth;
  const maxScroll = (state.totalPages - 1) * cW;
  offset = Math.max(0, Math.min(offset, maxScroll));
  animTargetScroll = offset;

  state.currentPage = Math.round(offset / cW) + 1;
  state.currentPage = Math.max(1, Math.min(state.currentPage, state.totalPages));

  if (state.pageAnimations) {
    // JS animation for all browsers — Safari's scrollend doesn't fire on
    // overflow:hidden elements, so native smooth scroll breaks prefetch.
    const startScroll = -state.pageEl!.scrollLeft;
    const distance = offset - startScroll;
    const steps = isSafari ? 14 : 12;
    let step = 0;
    function tick() {
      step++;
      const t = step / steps;
      const ease = 1 - (1 - t) * (1 - t);
      state.pageEl!.scrollLeft = -(startScroll + distance * ease);
      if (step < steps) {
        animTimer = setTimeout(tick, 16);
      } else {
        animTimer = null;
        state.pageEl!.scrollLeft = -offset;
        updatePageInfo();
        reportScroll();
        reportPageRendered();
      }
    }
    animTimer = setTimeout(tick, 16);
    updatePageInfo();
  } else {
    state.pageEl!.scrollLeft = -offset;
    updatePageInfo();
    reportScroll();
    reportPageRendered();
  }
}

// Page turns: scroll-relative (+-columnWidth from current scrollLeft).
// Clears canonicalCharOffset — after a page turn, MFVC becomes the new anchor.
// Says whether there was a turn to finish, which has then yet to be reported.
export function cancelPageAnimation(): boolean {
  if (animTimer === null) return false;
  clearTimeout(animTimer);
  animTimer = null;
  state.pageEl!.scrollLeft = -animTargetScroll;
  return true;
}

export function nextPage(): void {
  layOutIfDue();
  // No turn, so the place stays the one that is saved. A page that is moving has yet to get there.
  const isStill = animTimer === null && state.shiftOffset === 0;
  const goal = animTimer === null ? -state.pageEl!.scrollLeft : animTargetScroll;
  const isAtEdge =
    state.paginated && state.shiftOffset === 0 && goal >= lastOffset() - 1 && !isBookLoaded();
  if (isStill && isAtEndOfBook()) postSliceReport({ type: "pastEnd" });
  else if (isAtEdge) awaitTurn("next");
  else turnForward();
}

/** The report has RN send the text behind the page, also if that failed before. */
function awaitTurn(way: "next" | "previous"): void {
  state.turnAwaited = way;
  // At its end a turn that is under way reports.
  if (animTimer === null) reportPageRendered();
}

/**
 * Adds text that a press may have waited for. Then the page turns, once for any number of presses. Where
 * it was not full it turns less far, to the text that is new, or some of that would be passed over unread.
 */
export function addBehindPage(way: "next" | "previous", add: () => void): void {
  // A swipe that is under way turns the page itself.
  const turns = state.turnAwaited === way && state.dragMode === "idle";
  if (state.turnAwaited === way) state.turnAwaited = null;
  if (turns) cancelPageAnimation();
  const cW = state.columnWidth;
  const textWidth = () => linesWidth() - beginPadding();
  const pageStart = () => -state.pageEl!.scrollLeft - beginPadding();
  const width = textWidth();
  const blank = way === "next" ? pageStart() + cW - width : -pageStart();
  const unused = blank < getLineW() ? 0 : blank;
  add();
  if (!turns) return;
  const from = pageStart();
  const to = Math.max(0, way === "next" ? from + cW - unused : from + unused - cW);
  state.turnsSinceStart += way === "next" ? 1 : -1;
  state.canonicalCharOffset = -1;
  padBeginToGrid(to);
  state.pageEl!.scrollLeft = -(from + beginPadding());
  fitPagesToContent();
  scrollToOffset(to + beginPadding());
}

function turnForward(): void {
  state.turnsSinceStart++;
  state.turnAwaited = null;
  layOutIfDue();
  cancelPageAnimation();
  resetPageShift();
  state.canonicalCharOffset = -1;
  const cW = state.columnWidth;
  const maxScroll = (state.totalPages - 1) * cW;
  const target = Math.min(-state.pageEl!.scrollLeft + cW, maxScroll);
  scrollToOffset(target);
}

export function prevPage(): void {
  layOutIfDue();
  if (state.shiftOffset === 0 && state.currentPage <= 1 && state.sliceCharOffset > 0) {
    awaitTurn("previous");
    return;
  }
  state.turnsSinceStart--;
  state.turnAwaited = null;
  cancelPageAnimation();
  resetPageShift();
  state.canonicalCharOffset = -1;
  const offset = -state.pageEl!.scrollLeft;
  scrollToOffset(isStartOfBook(offset) ? offset : offset - state.columnWidth);
}

/** Turn as many pages as were turned since the document started, from the place it has now. */
export function repeatTurns(): void {
  const turns = state.turnsSinceStart;
  for (let i = 0; i < Math.abs(turns); i++) {
    if (turns > 0) turnForward();
    else prevPage();
  }
  state.turnsSinceStart = 0;
}

// During drag-select near left edge: scroll forward to reveal next column.
// Uses actual scrollLeft as base, stores pre-shift position.
export function expandPageForHighlight(): boolean {
  const lineW = getLineW();
  const cW = state.columnWidth;
  const maxScroll = (state.totalPages - 1) * cW;
  // The page is on its way, so where it is now is no place to go back to.
  if (animTimer !== null) return false;
  if (Date.now() - state.lastShiftTime < 200) return false;
  if (state.shiftOffset >= cW) return false;
  if (state.shiftOffset === 0) {
    state.preShiftScroll = -state.pageEl!.scrollLeft;
  }
  const currentOffset = -state.pageEl!.scrollLeft;
  const newOffset = Math.min(currentOffset + lineW, maxScroll);
  if (newOffset === currentOffset) return false;
  state.shiftOffset += newOffset - currentOffset;
  state.lastShiftTime = Date.now();
  state.pageEl!.scrollTo({ left: -newOffset, behavior: "smooth" });
  return true;
}

// During drag-select near right edge: scroll backward to reveal previous column.
export function contractPageForHighlight(): boolean {
  const lineW = getLineW();
  const cW = state.columnWidth;
  // The page is on its way, so where it is now is no place to go back to.
  if (animTimer !== null) return false;
  if (Date.now() - state.lastShiftTime < 200) return false;
  if (state.shiftOffset <= -cW) return false;
  if (state.shiftOffset === 0) {
    state.preShiftScroll = -state.pageEl!.scrollLeft;
  }
  const currentOffset = -state.pageEl!.scrollLeft;
  const newOffset = Math.max(currentOffset - lineW, 0);
  if (newOffset === currentOffset) return false;
  state.shiftOffset -= currentOffset - newOffset;
  state.lastShiftTime = Date.now();
  state.pageEl!.scrollTo({ left: -newOffset, behavior: "smooth" });
  return true;
}

// Animate back to pre-shift position after selection ends.
export function animateResetShift(): void {
  if (state.shiftOffset === 0) return;
  const target = state.preShiftScroll;
  const current = -state.pageEl!.scrollLeft;
  const distance = current - target;
  const steps = 8;
  let step = 0;
  function tick() {
    // Reset at once meanwhile, by a touch, a page turn or text put before the page.
    if (state.shiftOffset === 0) return;
    step++;
    const t = step / steps;
    const ease = 1 - (1 - t) * (1 - t);
    state.pageEl!.scrollLeft = -(current - distance * ease);
    if (step < steps) {
      setTimeout(tick, 16);
    } else {
      resetPageShift();
    }
  }
  setTimeout(tick, 16);
}

// Immediately reset shift (safety net for new gestures).
export function resetPageShift(): void {
  if (state.shiftOffset === 0) return;
  state.pageEl!.scrollLeft = -state.preShiftScroll;
  state.shiftOffset = 0;
  state.preShiftScroll = 0;
}

export function reportScroll(): void {
  // Use canonical global offset (from DB) until user navigates to a new page.
  // This prevents drift from spacer/prepend shifting column boundaries.
  state.reportedPlace = state.canonicalCharOffset >= 0 ? state.canonicalCharOffset : measurePlace();
  postSliceReport({
    type: "scroll",
    charOffset: state.reportedPlace,
    // Never claim last-page before the first measure — state defaults to 1/1.
    isLastPage: state.paginated && isEndShown(),
    // Last page of what: more may be on its way here already.
    loadedEndChar: state.loadedEndChar,
  });
}

/**
 * Text has arrived behind the page. More may be wanted, which no other turn might say, nor that the end
 * of the book is shown now. A turn to come says both itself.
 */
export function reportArrival(): void {
  if (animTimer !== null || layoutDue || !isDisplayed()) return;
  if (!isBookLoaded()) reportPageRendered();
  else if (isEndShown()) reportScroll();
}

// Prepend content for backward navigation.
// Adjusts scrollLeft by the exact prepend width to keep content stable.
// Gives how many characters it put there that show.
export function prependBackSlice(html: string, charCount?: number): number {
  // The rest of a turn would scroll to where its page was before the prepend.
  const turned = cancelPageAnimation();
  // So would letting go of a selection that has shifted the page.
  resetPageShift();
  // How far the page is into what was there. The padding at the end stays: without it the
  // last page could not be scrolled to.
  const prevBeginPad = beginPadding();
  const prevOffset = -state.pageEl!.scrollLeft - prevBeginPad;
  const prevWidth = linesWidth() - prevBeginPad;
  document.getElementById("begin-spacer")?.remove();

  // Prepend HTML to #page
  const temp = document.createElement("div");
  temp.innerHTML = html;
  const shown = shownLength(temp);
  const frag = document.createDocumentFragment();
  while (temp.firstChild) frag.appendChild(temp.firstChild);
  state.pageEl!.insertBefore(frag, state.pageEl!.firstChild);

  // Compensate for the added width, and pad so that pages start on the lines they did.
  const newContentWidth = linesWidth() - prevWidth;
  padBeginToGrid(newContentWidth - prevBeginPad);
  state.pageEl!.scrollLeft = -(newContentWidth + beginPadding() + prevOffset);

  // Update slice tracking
  if (charCount != null) state.sliceCharOffset -= charCount;
  state.totalPrependWidth += newContentWidth;

  // Recalculate pagination
  fitPagesToContent();
  state.paginated = true;
  state.currentPage = Math.round(-state.pageEl!.scrollLeft / state.columnWidth) + 1;
  state.currentPage = Math.max(1, Math.min(state.currentPage, state.totalPages));
  updatePageInfo();
  // A page that showed padding starts with what took its place.
  if (turned || prevOffset < 0) reportScroll();
  reportPageRendered();

  postSliceReport({ type: "backPrefetchDone" });
  return shown;
}
