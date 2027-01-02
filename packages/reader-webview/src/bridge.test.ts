/** @vitest-environment jsdom */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { setupMessageListener } from "./bridge";
import { applyHighlight, clearHighlight } from "./highlight";
import { setupMouseHandlers } from "./mouse";
import { goToPage, reportScroll } from "./pagination";
import { state } from "./state";

type Report = { type: string; [field: string]: unknown };

const post = vi.fn<(message: string) => void>();
const reports = (type: string) =>
  post.mock.calls.map(([raw]) => JSON.parse(raw) as Report).filter((sent) => sent.type === type);

const painted = () =>
  [...state.pageEl!.querySelectorAll(".highlight")].map((span) => span.textContent).join("");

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
      { type: "pageRendered", sliceId: 1, lastCharOffset: 109, localPage: 1, pagesAhead: 0 },
    ]);
  });

  it("keeps a word highlighted as text with brackets that do not show is put in front", () => {
    state.lastTapCharOffset = 103;
    applyHighlight(0, 2);
    expect(painted()).toBe("四五");
    const html = "<p><ruby>犬<rp>（</rp><rt>いぬ</rt><rp>）</rp></ruby>と</p>";
    receive({ type: "setPrevContent", html, charCount: 4, endChar: 100 });
    receive({
      type: "setBookmarkHighlights",
      version: "1",
      runs: [{ run: "犬と", spans: [[0, 1]] }],
    });
    expect(painted()).toBe("四五");
    receive({ type: "highlight", start: 0, length: 3 });
    expect(painted()).toBe("四五六");
  });

  it.each([
    ["fewer", 113],
    ["more", 107],
  ])("gives the end that was counted for it, if the page has %s characters", (_, loadedEndChar) => {
    state.loadedEndChar = loadedEndChar;
    goToPage(1);
    expect(reports("pageRendered")).toMatchObject([{ lastCharOffset: loadedEndChar - 1 }]);
    const next = { type: "setNextContent", html: "<p>次</p>", replaceFromChar: loadedEndChar };
    receive({ ...next, loadedEndChar: loadedEndChar + 1 });
    expect(state.pageEl!.textContent).toBe("一二三四五六七八九十次");
  });

  it("gives no character behind what it was sent, if the page has more before its end", () => {
    Object.assign(state, { loadedEndChar: 107, totalPages: 2 });
    // The lines reach 20 to the left of the page's right edge, and a page shows 10.
    state.pageEl!.getBoundingClientRect = () => new DOMRect(0, 0, 30, 10);
    goToPage(1);
    expect(reports("scroll")).toMatchObject([{ isLastPage: false }]);
    expect(reports("pageRendered")).toMatchObject([{ lastCharOffset: 106 }]);
  });

  describe("with a selection being made", () => {
    /** The mouse over one of the characters of the page, or a part that it is to say nothing of. */
    const drag = (type: string, buttons: number, offset: number, clientY: number) => {
      const text = state.pageEl!.querySelector("p")!.firstChild!;
      document.caretRangeFromPoint = () => {
        const range = document.createRange();
        range.setStart(text, offset);
        return range;
      };
      state.contentEl!.dispatchEvent(new MouseEvent(type, { buttons, clientY }));
    };
    const ruby = "<ruby>犬<rp>（</rp><rt>いぬ</rt><rp>）</rp></ruby>";
    beforeEach(() => {
      Object.assign(state, { dragMode: "idle", dragStart: null, dragEnd: null });
      setupMouseHandlers();
      Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
      document.elementFromPoint = () => state.pageEl;
    });

    it.each([
      ["onward", 2, 4],
      ["backward", 4, 2],
    ])("keeps it, as more than one can have is put in front: %s", (_way, from, to) => {
      drag("mousedown", 1, from, 0);
      drag("mousemove", 1, to, 40);
      const html = `<p>${ruby}${"零".repeat(1197)}</p>`;
      receive({ type: "setPrevContent", html, charCount: 1200, endChar: 100 });
      const last = state.pageEl!.querySelectorAll("p")[1].firstChild!;
      document.caretRangeFromPoint = () => {
        const range = document.createRange();
        range.setStart(last, 0);
        return range;
      };
      state.contentEl!.dispatchEvent(new MouseEvent("mouseup", { clientY: 40 }));
      expect(reports("error")).toEqual([]);
      expect(reports("selection")).toMatchObject([{ text: "三四", place: 102 }]);
    });

    it("drops it with a page that begins elsewhere, and makes the next", () => {
      drag("mousedown", 1, 2, 0);
      drag("mousemove", 1, 4, 40);
      const html = "<p>いろはにほへと</p>";
      const slice = { sliceId: 2, sliceCharOffset: 500, loadedEndChar: 507, targetLocalChar: 0 };
      receive({ type: "reloadContent", html, ...slice });
      drag("mouseup", 0, 4, 40);
      expect(reports("selection")).toEqual([]);
      drag("mousedown", 1, 1, 0);
      drag("mousemove", 1, 3, 40);
      drag("mouseup", 0, 3, 40);
      expect(reports("selection")).toMatchObject([{ text: "ろは", place: 501 }]);
    });
  });

  it("names the new slice from the moment a reload replaces the old one", () => {
    const frames: (() => void)[] = [];
    vi.stubGlobal("requestAnimationFrame", (callback: () => void) => frames.push(callback));
    receive({
      type: "reloadContent",
      html: "<p>新しい</p>",
      sliceId: 2,
      sliceCharOffset: 500,
      loadedEndChar: 503,
      targetLocalChar: 0,
    });
    const newSlice = { sliceId: 2, charOffset: 500, loadedEndChar: 503 };
    reportScroll();
    expect(reports("scroll").at(-1)).toMatchObject(newSlice);
    for (const frame of frames) frame();
    expect(reports("scroll")).toHaveLength(2);
    expect(reports("scroll").at(-1)).toMatchObject(newSlice);
  });

  it("goes on giving positions in the book after a prepend", () => {
    receive({
      type: "setPrevContent",
      html: "<p>零零零</p>",
      charCount: 3,
      endChar: 100,
    });
    expect(reports("pageRendered").at(-1)).toMatchObject({ sliceId: 1, lastCharOffset: 109 });
    expect(reports("backPrefetchDone")).toEqual([{ type: "backPrefetchDone", sliceId: 1 }]);
  });

  it("takes no text that would leave a gap, where what it goes before was let go of", () => {
    receive({ type: "setPrevContent", html: "<p>零零零</p>", charCount: 3, endChar: 90 });
    expect(state.pageEl!.textContent).toBe("一二三四五六七八九十");
    expect(reports("backPrefetchDone")).toHaveLength(1);
  });

  it("cuts at the same character when a prepend arrived before the next content", () => {
    receive({
      type: "setPrevContent",
      html: "<p>零零零</p>",
      charCount: 3,
      endChar: 100,
    });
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
    receive({
      type: "setPrevContent",
      html: "<p>零零零</p>",
      charCount: 3,
      endChar: 100,
    });
    applyHighlight(0, 2);
    expect(painted()).toBe("五六");
  });

  it("paints a highlight again when the slice it is in comes back", () => {
    const show = (html: string, sliceId: number, sliceCharOffset: number) => {
      const loadedEndChar = sliceCharOffset + 10;
      const slice = { sliceId, sliceCharOffset, loadedEndChar, targetLocalChar: 0 };
      receive({ type: "reloadContent", html, ...slice });
      receive({ type: "setBookmarkHighlights", version: String(sliceId), runs: [] });
    };
    state.lastTapCharOffset = 104;
    applyHighlight(0, 2);
    show("<p>後後後後後後後後後後</p>", 2, 500);
    expect(painted()).toBe("");
    show("<p>一二三四五六七八九十</p>", 3, 100);
    expect(painted()).toBe("五六");
  });

  it("keeps a highlight where it is when bookmarks are repainted after a prepend", () => {
    state.lastTapCharOffset = 104;
    applyHighlight(0, 2);
    receive({
      type: "setPrevContent",
      html: "<p>零零零</p>",
      charCount: 3,
      endChar: 100,
    });
    receive({ type: "setBookmarkHighlights", version: "1", runs: [] });
    expect(painted()).toBe("五六");
  });
});
