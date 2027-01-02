import { guessWordLength, guessWordStart } from "./japanese";
import { applyHighlight } from "./highlight";
import { tappedRun } from "./bookmarks";
import {
  getTextBeforePosition,
  getTextFromPosition,
  nodeOffsetToAbsolute,
  placeOfChar,
} from "./text";
import { state } from "./state";

declare const window: Window & {
  ReactNativeWebView: { postMessage(msg: string): void };
};

/** Has the word at a character looked up, and marks roughly what it is until that is done. */
export function tapCharacter(
  { node, offset }: { node: Node; offset: number },
  { x, y }: { x: number; y: number },
): void {
  state.lastTapNode = node;
  state.lastTapOffset = offset;
  state.lastTapCharOffset = state.sliceCharOffset + nodeOffsetToAbsolute(node, offset);

  const before = getTextBeforePosition(node, offset, 15);
  const after = getTextFromPosition(node, offset, 20);
  if (!after || after.length === 0) return;

  const text = before + after;
  const tapOffset = before.length; // index of tapped char within combined window
  // The whole run as well: the window above clips runs at both ends, so a
  // bookmark placement cannot be looked up in it.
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
      // Where in the book the character is.
      place: placeOfChar(state.lastTapCharOffset - state.sliceCharOffset),
      run: run ? run.run : null,
      runOffset: run ? run.offset : null,
      x,
      y,
    }),
  );
}
