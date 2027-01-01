import { state } from "./state";
import { beginDrag, dragTo, endDrag, reportDragged } from "./drag";
import { clearHighlight, highlightAbsRange } from "./highlight";
import { reportFuriganaPinTarget } from "./furigana-pin";
import {
  nextPage,
  prevPage,
  expandPageForHighlight,
  contractPageForHighlight,
  resetPageShift,
} from "./pagination";

declare const window: Window & {
  ReactNativeWebView: { postMessage(msg: string): void };
};

export function setupMouseHandlers(): void {
  let mouseStartX = 0;
  let mouseStartY = 0;
  let prevMouseX = 0;

  const DECIDE_THRESHOLD = 15;

  // The web reader has no long press. Right-click is what asks the same thing.
  state.contentEl!.addEventListener("contextmenu", function (e: MouseEvent) {
    if (state.dragMode === "selecting" || state.dragMode === "swiping") return;
    const pressed = reportFuriganaPinTarget(e.clientX, e.clientY);
    if (!pressed) return;
    e.preventDefault();
    clearHighlight();
    if (pressed.absEnd > pressed.absStart) {
      highlightAbsRange(pressed.absStart, pressed.absEnd);
    }
    state.suppressClick = true;
    setTimeout(function () {
      state.suppressClick = false;
    }, 50);
  });

  state.contentEl!.addEventListener("mousedown", function (e: MouseEvent) {
    // The right button is the pin gesture; it must not also start a drag.
    if (e.button !== 0) return;
    // Don't start a new gesture if touch already claimed it
    if (state.dragMode !== "idle" && state.dragMode !== "undecided") return;
    resetPageShift();
    mouseStartX = e.clientX;
    prevMouseX = e.clientX;
    mouseStartY = e.clientY;
    state.dragMode = "undecided";
    beginDrag(e.clientX, e.clientY);
  });

  state.contentEl!.addEventListener("mousemove", function (e: MouseEvent) {
    if (!(e.buttons & 1)) return;
    // If touch handler already committed, don't interfere
    if (state.dragMode === "selecting" && state.dragStart === null) return;
    if (state.dragMode === "swiping" && state.dragStart === null) return;
    const dx = Math.abs(e.clientX - mouseStartX);
    const dy = Math.abs(e.clientY - mouseStartY);

    // Decide mode once moved enough
    if (state.dragMode === "undecided" && (dx > DECIDE_THRESHOLD || dy > DECIDE_THRESHOLD)) {
      if (dx > dy * 1.5) {
        state.dragMode = "swiping";
        endDrag();
      } else if (state.dragStart !== null) {
        state.dragMode = "selecting";
        state.suppressClick = true;
        clearHighlight();
      } else {
        state.dragMode = "swiping";
      }
    }

    if (state.dragMode === "selecting" && state.dragStart !== null) {
      // Peek page only if cursor is in edge zone AND moving toward that edge
      const rect = state.contentEl!.getBoundingClientRect();
      const fontSize = parseFloat(getComputedStyle(state.contentEl!).fontSize);
      const edgeZone = 16 + fontSize * 1.5;
      const PEEK_THRESHOLD = 10;
      if (e.clientX < rect.left + edgeZone && prevMouseX - e.clientX > PEEK_THRESHOLD) {
        expandPageForHighlight();
        prevMouseX = e.clientX;
      } else if (e.clientX > rect.right - edgeZone && e.clientX - prevMouseX > PEEK_THRESHOLD) {
        contractPageForHighlight();
        prevMouseX = e.clientX;
      }

      dragTo(e.clientX, e.clientY);
    }
  });

  state.contentEl!.addEventListener("mouseup", function (e: MouseEvent) {
    const dx = e.clientX - mouseStartX;

    // Page swipe — only if we own this gesture
    if (state.dragMode === "swiping" && state.dragStart === null && Math.abs(dx) > 50) {
      state.swipeHandled = true;
      state.suppressClick = true;
      state.dragMode = "idle";
      setTimeout(function () {
        state.suppressClick = false;
      }, 50);
      if (dx > 0) nextPage();
      else prevPage();
      return;
    }

    if (state.dragMode === "selecting") reportDragged(mouseStartX, mouseStartY);
    endDrag();
    state.dragMode = "idle";
    setTimeout(function () {
      state.suppressClick = false;
    }, 50);
  });
}
