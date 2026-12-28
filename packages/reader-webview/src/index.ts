import { state } from "./state";
import { isJapanese } from "./japanese";
import { guessWordLength, guessWordStart } from "./japanese";
import {
  nodeOffsetToAbsolute,
  getTextFromPosition,
  getTextBeforePosition,
  resolveCaretAt,
} from "./text";
import { clearHighlight, applyHighlight } from "./highlight";
import {
  setupContent,
  updateSizing,
  paginate,
  alignToTargetChar,
  measureFirstVisibleChar,
  goToPage,
  nextPage,
  prevPage,
  postSliceReport,
} from "./pagination";
import { setupTouchHandlers } from "./touch";
import { setupMouseHandlers } from "./mouse";
import { setupMessageListener } from "./bridge";
import { tappedRun } from "./bookmarks";

declare const window: Window & {
  __READER_CONFIG__: {
    scrollPosition: number;
    targetLocalChar?: number;
    sliceId: number;
    sliceCharOffset?: number;
    loadedEndChar?: number;
    totalChars?: number;
    pageAnimations?: boolean;
  };
  ReactNativeWebView: { postMessage(msg: string): void };
};

(function () {
  // Grab DOM refs
  state.contentEl = document.getElementById("content");
  state.pageEl = document.getElementById("page");
  state.pageNumEl = document.getElementById("page-num");
  state.btnNext = document.getElementById("btn-next") as HTMLButtonElement;
  state.btnPrev = document.getElementById("btn-prev") as HTMLButtonElement;

  // Button handlers
  state.btnNext.addEventListener("click", function (e: Event) {
    e.stopPropagation();
    nextPage();
  });
  state.btnPrev.addEventListener("click", function (e: Event) {
    e.stopPropagation();
    prevPage();
  });

  // Tap page number to open jump slider
  state.pageNumEl!.addEventListener("click", function (e: Event) {
    e.stopPropagation();
    if ((window as any).ReactNativeWebView) {
      window.ReactNativeWebView.postMessage(JSON.stringify({ type: "percentTap" }));
    }
  });

  // Touch / swipe / drag-select
  setupTouchHandlers();

  // Keyboard
  document.addEventListener("keydown", function (e: KeyboardEvent) {
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      nextPage();
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      prevPage();
    }
  });

  // Prevent mouse wheel / trackpad scrolling
  state.contentEl!.addEventListener(
    "wheel",
    function (e: WheelEvent) {
      e.preventDefault();
    },
    { passive: false },
  );

  // Prevent native text selection (but caretRangeFromPoint still works)
  document.addEventListener("selectstart", function (e: Event) {
    e.preventDefault();
  });

  // Mouse drag-select (web)
  setupMouseHandlers();

  // TAP: word lookup (click on text)
  state.contentEl!.addEventListener("click", function (e: MouseEvent) {
    if (state.swipeHandled) {
      state.swipeHandled = false;
      return;
    }
    if (state.suppressClick) return;

    clearHighlight();

    const caret = resolveCaretAt(e.clientX, e.clientY);
    if (!caret) return;
    const node = caret.node;
    const offset = caret.offset;

    // Check we actually tapped on a Japanese character
    const charAtTap = node.textContent!.charAt(offset);
    if (!charAtTap || !isJapanese(charAtTap)) return;

    // Ignore taps that resolve to off-screen columns (highlight would bleed through edge)
    const tapRange = document.createRange();
    tapRange.setStart(node, offset);
    tapRange.setEnd(node, Math.min(offset + 1, node.textContent!.length));
    const charRect = tapRange.getBoundingClientRect();
    const pageRect = state.pageEl!.getBoundingClientRect();
    const charCx = (charRect.left + charRect.right) / 2;
    if (charCx < pageRect.left || charCx > pageRect.right) return;

    state.lastTapNode = node;
    state.lastTapOffset = offset;
    state.lastTapCharOffset = state.sliceCharOffset + nodeOffsetToAbsolute(node, offset);

    const before = getTextBeforePosition(node, offset, 15);
    const after = getTextFromPosition(node, offset, 20);
    if (!after || after.length === 0) return;

    const text = before + after;
    const tapOffset = before.length; // index of tapped char within combined window
    // The whole run as well: the window above clips runs at both ends and
    // fuses paragraphs, so a bookmark placement cannot be looked up in it.
    const run = tappedRun(node, offset);

    // Instant heuristic highlight
    const wordStart = guessWordStart(text, tapOffset);
    const guessLen = guessWordLength(text.slice(wordStart));
    applyHighlight(wordStart - tapOffset, guessLen);

    window.ReactNativeWebView.postMessage(
      JSON.stringify({
        type: "tap",
        text: text,
        tapOffset: tapOffset,
        run: run ? run.run : null,
        runOffset: run ? run.offset : null,
        x: e.clientX,
        y: e.clientY,
      }),
    );
  });

  // Message listener (React Native bridge)
  setupMessageListener();

  // Char-offset config
  state.sliceId = window.__READER_CONFIG__.sliceId;
  state.sliceCharOffset = window.__READER_CONFIG__.sliceCharOffset || 0;
  state.loadedEndChar = window.__READER_CONFIG__.loadedEndChar || 0;
  state.totalChars = window.__READER_CONFIG__.totalChars || 0;
  state.pageAnimations = window.__READER_CONFIG__.pageAnimations !== false;
  const targetLocalChar = window.__READER_CONFIG__.targetLocalChar || 0;

  // Set canonical global offset — preserved until user navigates to a new page.
  // This prevents drift from spacer/prepend shifting column boundaries on reload.
  if (targetLocalChar > 0 || state.sliceCharOffset > 0) {
    state.canonicalCharOffset = state.sliceCharOffset + targetLocalChar;
  }

  // Initial setup
  setupContent();
  updateSizing();
  const savedPos = window.__READER_CONFIG__.scrollPosition;
  requestAnimationFrame(function () {
    updateSizing();
    paginate();
    if (targetLocalChar > 0) {
      alignToTargetChar(targetLocalChar);
    } else if (savedPos > 0 && state.totalPages > 1) {
      state.currentPage = Math.round(savedPos * (state.totalPages - 1)) + 1;
      goToPage(state.currentPage);
    } else {
      state.currentPage = 1;
      goToPage(state.currentPage);
    }
  });

  // Resize handler: align to canonical char instead of page ratio
  window.addEventListener("resize", function () {
    const charBefore =
      state.canonicalCharOffset >= 0
        ? state.canonicalCharOffset - state.sliceCharOffset
        : measureFirstVisibleChar();
    updateSizing();
    requestAnimationFrame(function () {
      paginate();
      alignToTargetChar(charBefore);
    });
  });

  // Notify RN that the reader is ready
  postSliceReport({ type: "ready" });
})();
