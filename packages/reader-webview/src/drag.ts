import { clearHighlight, highlightAbsRange } from "./highlight";
import { state } from "./state";
import {
  getAbsRangeBounds,
  getSelectedText,
  nodeOffsetToAbsolute,
  placeOfChar,
  resolveCaretAt,
  isOnJapaneseBefore,
  resolveSelectionEndAt,
} from "./text";
import { isJapanese } from "./japanese";

declare const window: Window & {
  ReactNativeWebView: { postMessage(msg: string): void };
};

const isOnJapanese = (at: { node: Node; offset: number } | null) =>
  at?.node.nodeType === Node.TEXT_NODE && isJapanese(at.node.textContent!, at.offset);

/** A selection begins in the gap beside the character at a point, if that is one of Japanese. */
export function beginDrag(x: number, y: number): void {
  const caret = resolveCaretAt(x, y);
  const gap = resolveSelectionEndAt(x, y);
  // Behind the last character of a text, as before a word with a reading, is none in the same node.
  const begins = isOnJapanese(caret) || (gap !== null && isOnJapaneseBefore(gap, x, y));
  state.dragStart =
    caret && gap && begins ? { onward: globalOf(caret), backward: globalOf(gap) } : null;
  state.dragEnd = null;
}

const globalOf = ({ node, offset }: { node: Node; offset: number }) =>
  state.sliceCharOffset + nodeOffsetToAbsolute(node, offset);

export function endDrag(): void {
  state.dragStart = state.dragEnd = null;
}

function draggedRange(): [number, number] | null {
  if (state.dragStart === null || state.dragEnd === null) return null;
  const { onward, backward } = state.dragStart;
  const isBackward = state.dragEnd < backward;
  const from = (isBackward ? state.dragEnd : onward) - state.sliceCharOffset;
  const to = (isBackward ? backward : state.dragEnd) - state.sliceCharOffset;
  return to > from ? [from, to] : null;
}

export function dragTo(x: number, y: number): void {
  const caret = resolveSelectionEndAt(x, y);
  if (caret?.node.nodeType !== Node.TEXT_NODE) return;
  const end = globalOf(caret);
  clearHighlight();
  state.dragEnd = end;
  const range = draggedRange();
  if (range) highlightAbsRange(...range);
}

/** Says what was selected by a drag that began at this point. */
export function reportDragged(startX: number, startY: number): void {
  const range = draggedRange();
  if (!range) return;
  const bounds = getAbsRangeBounds(...range);
  const selection = {
    type: "selection",
    ...getSelectedText(...range),
    place: placeOfChar(range[0]),
    startX,
    startY,
    selectionX: bounds?.centerX,
    selectionTop: bounds?.top,
  };
  const isTooLong = range[1] - range[0] > 1000;
  window.ReactNativeWebView.postMessage(
    JSON.stringify(isTooLong ? { type: "error", message: "Selection too long" } : selection),
  );
}
