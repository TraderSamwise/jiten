import { isJapaneseTextAt } from "../../japanese-reader-core/src/japanese-text";
import { BREAKS_LINE } from "../../japanese-reader-core/src/html-text";
import { clearHighlight } from "./highlight";
import { measureFirstVisibleChar, measureLastVisibleChar } from "./pagination";
import { state } from "./state";
import { tapCharacter } from "./tap";
import { absoluteToChar, boxOf, nodeOffsetToAbsolute, placeToChar, placeWalker } from "./text";

declare const window: Window & {
  ReactNativeWebView: { postMessage(msg: string): void };
};

/** A stretch of Japanese that is on the page shown, at least in part. */
interface RunOnPage {
  text: string;
  /** Where in the book it begins. */
  place: number;
  /** What of it is on the page, as it can go on from the page before and to the next. */
  from: number;
  to: number;
}

interface Piece {
  node: Text;
  /** Where it begins in the text of its block, and in what is loaded of the book. */
  at: number;
  place: number;
}

/** The block a text is in, whose runs end with it. */
function blockOf(node: Node): Node {
  let block = node.parentNode!;
  while (block !== state.pageEl && !BREAKS_LINE.test(block.nodeName)) block = block.parentNode!;
  return block;
}

/** The pieces of text that a word could reach across, block by block, without the brackets around readings. */
function blocksOfText(): Piece[][] {
  const blocks: Piece[][] = [];
  const walker = placeWalker();
  let [block, place, at]: [Node | null, number, number] = [null, 0, 0];
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    if (node.parentElement!.closest("rp") === null) {
      const own = blockOf(node);
      if (own !== block) {
        blocks.push([]);
        [block, at] = [own, 0];
      }
      blocks[blocks.length - 1].push({ node, at, place });
      at += node.length;
    }
    place += node.length;
  }
  return blocks;
}

/**
 * What the page shown has for a list of its words: its runs in their order, and their markup, with the
 * readings that are over them. A run is whole also where the page begins or ends within it.
 */
export function pageText(): { html: string; runs: RunOnPage[] } {
  const [first, last] = [measureFirstVisibleChar(), measureLastVisibleChar()];
  const runs: RunOnPage[] = [];
  let html = "";
  for (const pieces of blocksOfText()) {
    const end = pieces[pieces.length - 1];
    if (pieces[0].place > last) break;
    if (end.place + end.node.length <= first) continue;
    const text = pieces.map(({ node }) => node.data).join("");
    const pieceOf = (at: number) =>
      pieces.find((piece) => at >= piece.at && at < piece.at + piece.node.length)!;
    const placeOf = (at: number) => pieceOf(at).place + at - pieceOf(at).at;
    const range = document.createRange();
    let isEmpty = true;
    for (let start = 0; start < text.length; start++) {
      if (!isJapaneseTextAt(text, start)) continue;
      const begin = start;
      let [from, to] = [-1, -1];
      for (; start < text.length && isJapaneseTextAt(text, start); start++) {
        const place = placeOf(start);
        if (place < first || place > last) continue;
        if (from < 0) from = start - begin;
        to = start - begin + 1;
      }
      if (from < 0) continue;
      const place = state.sliceCharOffset + placeOf(begin);
      runs.push({ text: text.slice(begin, start), place, from, to });
      // With the character on either side, which can decide what a word is: 今日は、 is not こんにちは.
      const [before, behind] = [Math.max(begin - 1, 0), Math.min(start, text.length - 1)];
      const [head, tail] = [pieceOf(before), pieceOf(behind)];
      // And with the reading, which is behind the text of its word.
      const rubyOf = ({ node }: Piece) => node.parentElement!.closest("ruby");
      if (isEmpty && rubyOf(head)) range.setStartBefore(rubyOf(head)!);
      else if (isEmpty) range.setStart(head.node, before - head.at);
      if (rubyOf(tail)) range.setEndAfter(rubyOf(tail)!);
      else range.setEnd(tail.node, behind + 1 - tail.at);
      isEmpty = false;
    }
    if (isEmpty) continue;
    const copy = document.createElement("div");
    copy.appendChild(range.cloneContents());
    html += `<p>${copy.innerHTML}</p>`;
  }
  return { html, runs };
}

/** Answers also where it fails, as the list would wait for it. */
export function tellPageText(request: number): void {
  const answer = { type: "pageText", request };
  let message: object;
  try {
    message = { ...answer, ...pageText() };
  } catch (err) {
    message = { ...answer, failure: String(err) };
  }
  window.ReactNativeWebView.postMessage(JSON.stringify(message));
}

/** As a tap on the character that is so far into the run which begins at this place of the book. */
export function tapWord(place: number, offset: number): void {
  clearHighlight();
  const begin = placeToChar(place - state.sliceCharOffset);
  const char = begin && absoluteToChar(nodeOffsetToAbsolute(begin.node, begin.offset) + offset);
  if (!char) {
    const message = "The word is no longer on the page";
    window.ReactNativeWebView.postMessage(JSON.stringify({ type: "error", message }));
    return;
  }
  const { left, right, top } = boxOf(char.node as Text, char.offset, char.offset + 1);
  tapCharacter(char, { x: (left + right) / 2, y: top });
}
