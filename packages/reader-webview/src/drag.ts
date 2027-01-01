import { clearHighlight, highlightAbsRange } from "./highlight";
import { state } from "./state";
import {
  getAbsRangeBounds,
  getSelectedText,
  nodeOffsetToAbsolute,
  placeOfChar,
  resolveCaretAt,
} from "./text";
import { isJapanese } from "./japanese";

declare const window: Window & {
  ReactNativeWebView: { postMessage(msg: string): void };
};

/** The character at a point where a selection can begin, if one is there. */
export function beginDrag(x: number, y: number): void {
  const caret = resolveCaretAt(x, y);
  const begins =
    caret?.node.nodeType === Node.TEXT_NODE && isJapanese(caret.node.textContent!, caret.offset);
  state.dragStart = begins ? globalOf(caret) : null;
  state.dragEnd = null;
}

const globalOf = ({ node, offset }: { node: Node; offset: number }) =>
  state.sliceCharOffset + nodeOffsetToAbsolute(node, offset);

export function endDrag(): void {
  state.dragStart = state.dragEnd = null;
}

function draggedRange(): [number, number] | null {
  if (state.dragStart === null || state.dragEnd === null) return null;
  const ends = [state.dragStart, state.dragEnd].map((at) => at - state.sliceCharOffset);
  const [from, to] = [Math.min(...ends), Math.max(...ends)];
  return to > from ? [from, to] : null;
}

export function dragTo(x: number, y: number): void {
  const caret = resolveCaretAt(x, y);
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
