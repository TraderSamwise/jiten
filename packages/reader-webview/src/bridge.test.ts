/** @vitest-environment jsdom */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { setupMessageListener } from "./bridge";
import { applyHighlight, clearHighlight } from "./highlight";
import { goToPage, reportScroll } from "./pagination";
import { state } from "./state";

type Report = { type: string; [field: string]: unknown };

const post = vi.fn<(message: string) => void>();
const reports = (type: string) =>
  post.mock.calls.map(([raw]) => JSON.parse(raw) as Report).filter((sent) => sent.type === type);

const receive = (message: object) =>
  window.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(message) }));

setupMessageListener();

/** A page of ten characters, the 100th of the book onwards, as slice 1. */
describe("what the page reports about its slice", () => {
  beforeEach(() => {
    vi.stubGlobal("requestAnimationFrame", (callback: () => void) => callback());
    // jsdom has no layout: every character is given the same visible rect.
    Range.prototype.getBoundingClientRect = () => new DOMRect(0, 0, 10, 10);
    Element.prototype.getBoundingClientRect = () => new DOMRect(0, 0, 10, 10);
    document.body.innerHTML =
      `<div id="page"><p>一二三四五六七八九十</p></div><span id="n"></span>` +
      `<button id="next"></button><button id="prev"></button>`;
    state.pageEl = state.contentEl = document.getElementById("page");
    state.pageNumEl = document.getElementById("n");
    state.btnNext = document.getElementById("next") as HTMLButtonElement;
    state.btnPrev = document.getElementById("prev") as HTMLButtonElement;
    Object.assign(state, { sliceId: 1, sliceCharOffset: 100, loadedEndChar: 110 });
    Object.assign(state, { canonicalCharOffset: -1, totalPages: 1, columnWidth: 10 });
    (window as unknown as { ReactNativeWebView: unknown }).ReactNativeWebView = {
      postMessage: post,
    };
    clearHighlight();
    post.mockClear();
  });

  it("names the slice, and gives positions in the book", () => {
    goToPage(1);
    expect(reports("scroll")).toEqual([
      { type: "scroll", sliceId: 1, charOffset: 100, isLastPage: false, loadedEndChar: 110 },
    ]);
    expect(reports("pageRendered")).toEqual([
      { type: "pageRendered", sliceId: 1, lastCharOffset: 109, localPage: 1 },
    ]);
  });

  it("names the new slice from the moment a reload replaces the old one", () => {
    receive({
      type: "reloadContent",
      html: "<p>新しい</p>",
      sliceId: 2,
      sliceCharOffset: 500,
      loadedEndChar: 503,
      targetLocalChar: 0,
    });
    expect(reports("scroll").at(-1)).toMatchObject({
      sliceId: 2,
      charOffset: 500,
      loadedEndChar: 503,
    });
  });

  it("goes on giving positions in the book after a prepend", () => {
    receive({ type: "setPrevContent", html: "<p>零零零</p>", charCount: 3 });
    expect(reports("pageRendered").at(-1)).toMatchObject({ sliceId: 1, lastCharOffset: 109 });
    expect(reports("backPrefetchDone")).toEqual([{ type: "backPrefetchDone", sliceId: 1 }]);
  });

  it("cuts at the same character when a prepend arrived before the next content", () => {
    receive({ type: "setPrevContent", html: "<p>零零零</p>", charCount: 3 });
    receive({
      type: "setNextContent",
      html: "<p>次</p>",
      replaceFromChar: 105,
      loadedEndChar: 106,
    });
    expect(state.pageEl!.textContent).toBe("零零零一二三四五次");
    reportScroll();
    expect(reports("scroll").at(-1)).toMatchObject({ loadedEndChar: 106 });
  });

  it("refines a tap's highlight on the character tapped, though content came before it", () => {
    state.lastTapCharOffset = 104;
    receive({ type: "setPrevContent", html: "<p>零零零</p>", charCount: 3 });
    applyHighlight(0, 2);
    const painted = [...state.pageEl!.querySelectorAll(".highlight")];
    expect(painted.map((span) => span.textContent).join("")).toBe("五六");
  });
});
