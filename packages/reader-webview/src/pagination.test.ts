/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installLayout, layout, LINE_WIDTH, PAGE_WIDTH } from "../../../test/vertical-layout";
import {
  alignToTargetChar,
  animateResetShift,
  cancelPageAnimation,
  contractPageForHighlight,
  holdPlace,
  layOutOnNextFrame,
  nextPage,
  paginate,
  prependBackSlice,
  prevPage,
  replaceOffscreenContent,
  reportScroll,
  resetPageShift,
} from "./pagination";
import { setupMessageListener } from "./bridge";
import { state } from "./state";

setupMessageListener();

interface ScrollMessage {
  type: string;
  charOffset: number;
  isLastPage: boolean;
}

function lastScrollMessage(post: ReturnType<typeof vi.fn>): ScrollMessage {
  return JSON.parse(post.mock.calls.at(-1)![0] as string) as ScrollMessage;
}

describe("reportScroll isLastPage", () => {
  let post: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    // jsdom has no layout, so Range lacks getBoundingClientRect. reportScroll
    // only needs it to not throw — the offset it reports comes from
    // canonicalCharOffset, and isLastPage is what these tests assert on.
    Range.prototype.getBoundingClientRect = () => new DOMRect();
    document.body.innerHTML = `<div id="page">本文</div>`;
    state.pageEl = document.getElementById("page");
    state.contentEl = state.pageEl;
    state.canonicalCharOffset = 42;
    const spacer = document.createElement("div");
    spacer.id = "end-spacer";
    state.pageEl!.appendChild(spacer);
    vi.spyOn(state.pageEl!, "scrollWidth", "get").mockReturnValue(700);
    vi.spyOn(spacer, "getBoundingClientRect").mockImplementation(
      () => new DOMRect(-600 - state.pageEl!.scrollLeft, 0, 0, 10),
    );
    vi.spyOn(state.pageEl!, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 100, 10));
    state.columnWidth = 100;
    state.totalPages = 7;
    state.paginated = false;
    post = vi.fn();
    (window as unknown as { ReactNativeWebView: { postMessage: unknown } }).ReactNativeWebView = {
      postMessage: post,
    };
  });

  // The 1/1 state defaults read as "last page" before anything is measured. A
  // scroll reported then persists read_complete, which shows the book at 100%
  // in the library even though the saved char offset is mid-book.
  it("does not claim the last page before pagination has measured", () => {
    reportScroll();
    expect(lastScrollMessage(post).isLastPage).toBe(false);
  });

  it("reports the last page once measured and on the final page", () => {
    state.paginated = true;
    state.pageEl!.scrollLeft = -600;
    reportScroll();
    expect(lastScrollMessage(post).isLastPage).toBe(true);
  });

  it("does not report the last page when measured mid-book", () => {
    state.paginated = true;
    state.pageEl!.scrollLeft = -200;
    reportScroll();
    expect(lastScrollMessage(post).isLastPage).toBe(false);
  });
});

describe("replaceOffscreenContent", () => {
  const show = (html: string) => {
    Range.prototype.getBoundingClientRect = () => new DOMRect();
    document.body.innerHTML = `<div id="page">${html}</div><i id="n"></i><button id="b"></button>`;
    state.pageEl = document.getElementById("page");
    state.pageNumEl = document.getElementById("n");
    state.btnNext = state.btnPrev = document.getElementById("b") as HTMLButtonElement;
  };
  const DOG = "<p>と<ruby>犬<rt>いぬ</rt></ruby></p>";

  it("keeps the reading of a word that ends the page", () => {
    show(DOG);
    replaceOffscreenContent(2, "<p>猫</p>");
    expect(state.pageEl!.innerHTML).toContain(`${DOG}<p>猫</p>`);
  });

  it("keeps the reading of a word that ends where the next slice starts", () => {
    show("<p>と<ruby>犬<rt>いぬ</rt></ruby>鳥</p>");
    replaceOffscreenContent(2, "<p>猫</p>");
    expect(state.pageEl!.innerHTML).toContain(`${DOG}<p>猫</p>`);
  });

  const PICTURE = '<span class="picture"></span>';
  it.each([
    ["a block that begins at the place", `${DOG}<div class="keigakomi">鳥</div>`, DOG],
    ["a word that begins there", `${DOG}<p><ruby><rb>鳥</rb><rt>とり</rt></ruby></p>`, DOG],
    ["a picture that begins its line", `${DOG}<p>${PICTURE}鳥</p>`, DOG],
    ["pictures and blank lines before it", `と犬<br>${PICTURE}<br><br>${PICTURE}鳥`, "と犬<br>"],
    ["a picture after a heading", `<h3>と犬</h3>${PICTURE}鳥`, "<h3>と犬</h3>"],
    ["a picture between two paragraphs", `${DOG}<p>${PICTURE}</p><p>鳥</p>`, DOG],
  ])("leaves nothing of %s", (_, html, before) => {
    show(html);
    replaceOffscreenContent(2, "<p>猫</p>");
    expect(state.pageEl!.innerHTML).toMatch(new RegExp(`^${before}<p>猫</p><div id="end-spacer"`));
  });

  it("goes past a text without characters, as where a mark was taken away", () => {
    show(`と犬<br>${PICTURE}鳥`);
    state.pageEl!.querySelector(".picture")!.after("");
    replaceOffscreenContent(2, "<p>猫</p>");
    expect(state.pageEl!.innerHTML).toMatch(/^と犬<br><p>猫<\/p>/);
  });

  it("leaves a picture that stands in the line before the place", () => {
    show(`<p>と犬${PICTURE}鳥</p>`);
    replaceOffscreenContent(2, "<p>猫</p>");
    expect(state.pageEl!.innerHTML).toContain(`<p>と犬${PICTURE}</p><p>猫</p>`);
  });

  it("still replaces what is after the place", () => {
    show(`${DOG}<p>鳥</p>`);
    replaceOffscreenContent(1, "<p>猫</p>");
    expect(state.pageEl!.textContent).toBe("と猫");
  });
});

describe("the end of what is loaded", () => {
  const PER_LINE = 7;
  const PER_PAGE = PAGE_WIDTH / LINE_WIDTH;
  const lines = (count: number) => `<p>${"字".repeat(PER_LINE)}</p>`.repeat(count);
  const post = vi.fn();
  const isFinished = () =>
    post.mock.calls
      .map(([raw]) => JSON.parse(raw as string) as ScrollMessage)
      .findLast((sent) => sent.type === "scroll")!.isLastPage;
  const isNextOff = () =>
    state.btnNext!.disabled || state.btnNext!.getAttribute("aria-disabled") === "true";
  const offset = () => Math.abs(state.pageEl!.scrollLeft);
  const padding = () => document.getElementById("end-spacer")!.style.width;
  /** Which line of the text the page starts with. */
  const firstShown = () => {
    const before = parseFloat(document.getElementById("begin-spacer")?.style.width ?? "0");
    return (offset() - before) / LINE_WIDTH;
  };

  function show(html: string) {
    document.body.innerHTML =
      `<div id="content" style="font-size:10px;line-height:${LINE_WIDTH}px">` +
      `<div id="page">${html}</div></div><i id="n"></i><button id="b"></button><button id="c"></button>`;
    Object.assign(state, {
      contentEl: document.getElementById("content"),
      pageEl: document.getElementById("page"),
      pageNumEl: document.getElementById("n"),
      btnNext: document.getElementById("b"),
      btnPrev: document.getElementById("c"),
      canonicalCharOffset: -1,
      sliceCharOffset: 0,
      pageAnimations: false,
    });
    paginate();
  }

  /** The end is as far as the page scrolls, and it is known there and not before. */
  function expectEndsAfter(count: number, past = layout.overhang) {
    const pages = Math.ceil(count / PER_PAGE);
    expect(state.totalPages).toBe(pages);
    expect(state.pageEl!.scrollWidth).toBe(Math.max(pages * PAGE_WIDTH, count * LINE_WIDTH + past));
    state.pageEl!.scrollLeft = 0;
    for (let page = 1; page < pages; page++) {
      reportScroll();
      expect({ page, finished: isFinished() }).toEqual({ page, finished: false });
      nextPage();
      expect({ page, off: isNextOff() }).toEqual({ page, off: page + 1 === pages });
    }
    reportScroll();
    expect(isFinished()).toBe(true);
    expect(offset()).toBe((pages - 1) * PAGE_WIDTH);
  }

  beforeEach(() => {
    installLayout();
    layout.charsPerLine = PER_LINE;
    vi.stubGlobal("ReactNativeWebView", { postMessage: post });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const COUNTS = Array.from({ length: 12 }, (_, i) => i + 1);

  describe.each([0, 0.45, 3, LINE_WIDTH - 1])("with %f px sticking out past it", (overhang) => {
    beforeEach(() => void (layout.overhang = overhang));

    it.each(COUNTS)("is reached, and turns off the next page button: %i lines", (count) => {
      show(lines(count));
      expectEndsAfter(count);
    });

    it("is padded the same however often it is measured", () => {
      show(lines(7));
      const once = padding();
      paginate();
      replaceOffscreenContent(7 * PER_LINE, "");
      replaceOffscreenContent(7 * PER_LINE, "");
      expect(padding()).toBe(once);
      expectEndsAfter(7);
    });

    it.each(COUNTS)("is shown once its last line is, from any line on: %i lines", (count) => {
      show(lines(count));
      for (let first = 0; first < count; first++) {
        alignToTargetChar(first * PER_LINE);
        expect(firstShown()).toBe(first);
        expect(offset() % PAGE_WIDTH).toBe(0);
        expect({ first, finished: isFinished() }).toEqual({
          first,
          finished: first + PER_PAGE >= count,
        });
      }
    });

    it.each(COUNTS)("cuts no turn short, from any line on: %i lines", (count) => {
      show(lines(count));
      for (let opened = 0; opened < count; opened++) {
        alignToTargetChar(opened * PER_LINE);
        let first = opened;
        for (; first + PER_PAGE < count; first += PER_PAGE) {
          expect(firstShown()).toBe(first);
          expect(isNextOff()).toBe(false);
          nextPage();
        }
        nextPage();
        expect(firstShown()).toBe(first);
        expect(isNextOff()).toBe(true);
        for (; first > opened; first -= PER_PAGE) prevPage();
        expect(firstShown()).toBe(opened);
      }
    });

    it.each([1, 2, 3, 4, 5, 6, 7])("stays a page on when %i lines arrive before it", (earlier) => {
      show(lines(12));
      alignToTargetChar(PER_LINE);
      prevPage();
      prependBackSlice(lines(earlier), earlier * PER_LINE);
      nextPage();
      expect(firstShown()).toBe(earlier + 1);
      nextPage();
      expect(firstShown()).toBe(earlier + 1 + PER_PAGE);
      expect(offset() % PAGE_WIDTH).toBe(0);
    });

    it("moves with content that arrives before and after", () => {
      show(lines(7));
      replaceOffscreenContent(7 * PER_LINE, lines(4));
      expectEndsAfter(11);
      const shown = offset();
      prependBackSlice(lines(PER_PAGE), PER_PAGE * PER_LINE);
      expect(offset()).toBe(shown + PAGE_WIDTH);
      expectEndsAfter(11 + PER_PAGE);
    });

    it("is not scrolled past when earlier content fills its pages", () => {
      show(lines(7));
      nextPage();
      prependBackSlice(lines(3), 3 * PER_LINE);
      expect(firstShown()).toBe(3 + PER_PAGE);
      prevPage();
      expect(firstShown()).toBe(3);
      prevPage();
      expect(offset()).toBe(0);
      // Two lines of padding, so that the pages turned start where they did.
      expectEndsAfter(2 + 10);
    });

    /** The page that starts with line 1, shown from two lines before the text. */
    function showShifted() {
      show(lines(12));
      alignToTargetChar(PER_LINE);
      reportScroll();
      const scrollTo = function (this: Element, to: ScrollToOptions) {
        this.scrollLeft = to.left!;
      };
      Element.prototype.scrollTo = scrollTo as never;
      for (let shifted = 0; shifted < 3; shifted++) {
        state.lastShiftTime = 0;
        expect(contractPageForHighlight()).toBe(true);
      }
      expect(firstShown()).toBe(-2);
    }

    it.each([0, 60, 200])(
      "arrives at the page, not where a selection shifted it, %i ms after that is let go",
      (ms) => {
        vi.useFakeTimers();
        try {
          showShifted();
          if (ms > 0) animateResetShift();
          vi.advanceTimersByTime(ms);
          prependBackSlice(lines(7), 7 * PER_LINE);
          expect(firstShown()).toBe(7 + 1);
          vi.advanceTimersByTime(200);
          resetPageShift();
          expect(firstShown()).toBe(7 + 1);
          expect(state.reportedPlace).toBe(PER_LINE);
        } finally {
          vi.useRealTimers();
        }
      },
    );

    it("is turned to from the page, not from where a selection shifted it", () => {
      showShifted();
      nextPage();
      expect(firstShown()).toBe(1 + PER_PAGE);
      resetPageShift();
      expect(firstShown()).toBe(1 + PER_PAGE);
      showShifted();
      prevPage();
      expect(offset()).toBe(0);
    });

    it("is laid out anew from the page, and turned from there, if a selection shifted it", () => {
      const frames: (() => void)[] = [];
      vi.stubGlobal("requestAnimationFrame", (frame: () => void) => frames.push(frame));
      showShifted();
      holdPlace();
      expect(firstShown()).toBe(1);
      layout.charsPerLine = 4;
      layOutOnNextFrame();
      for (const frame of frames) frame();
      const first = firstShown();
      nextPage();
      expect(firstShown()).toBe(first + PER_PAGE);
      expect(offset() % PAGE_WIDTH).toBe(0);
    });

    it.each([
      // Each word starts with the last character of a line at the edge of the page by then.
      ["next", 1, 8 * PER_LINE - 1, nextPage, 1 + PER_PAGE],
      ["previous", 6, 4 * PER_LINE - 1, prevPage, 6 - PER_PAGE],
    ] as const)(
      "is where a turn to the %s page goes, though a word tapped meanwhile is highlighted",
      (_name, opened, word, turn, turnedTo) => {
        vi.useFakeTimers();
        try {
          show(lines(20));
          alignToTargetChar(opened * PER_LINE);
          state.pageAnimations = true;
          Element.prototype.scrollTo = function (this: Element, to: ScrollToOptions) {
            this.scrollLeft = to.left!;
          } as never;
          Range.prototype.getClientRects = function () {
            return [this.getBoundingClientRect()] as never;
          };
          vi.stubGlobal("requestAnimationFrame", (frame: () => void) => frame());
          state.lastShiftTime = 0;
          turn();
          vi.advanceTimersByTime(60);
          post.mockClear();
          state.lastTapCharOffset = word;
          const highlight = { type: "highlight", placementId: 7, start: 0, length: 3 };
          window.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(highlight) }));

          const painted = [...document.querySelectorAll(".highlight")];
          expect(painted.map((part) => part.textContent).join("")).toBe("字字字");
          const answers = post.mock.calls.map(([raw]) => JSON.parse(raw as string));
          expect(answers).toContainEqual(
            expect.objectContaining({ type: "highlightBounds", placementId: 7 }),
          );
          expect(state.shiftOffset).toBe(0);
          nextPage();
          vi.advanceTimersByTime(400);
          expect(firstShown()).toBe(turnedTo + PER_PAGE);
          expect(offset() % PAGE_WIDTH).toBe(0);
        } finally {
          cancelPageAnimation();
          vi.useRealTimers();
        }
      },
    );

    it("moves with the padding before the start", () => {
      show(lines(9));
      alignToTargetChar(2 * PER_LINE);
      prevPage();
      expect(offset()).toBe(0);
      expectEndsAfter(9 + 3);
    });
  });

  it("is found again when what sticks out changes", () => {
    show(lines(7));
    for (const overhang of [0, 11, 3]) {
      layout.overhang = overhang;
      replaceOffscreenContent(6 * PER_LINE, lines(1));
      expectEndsAfter(7);
      layout.overhang = 3;
      paginate();
      expectEndsAfter(7);
    }
  });

  it("is after lines that a book has run out of their own box", () => {
    layout.overhang = LINE_WIDTH * 6;
    show(lines(7));
    expectEndsAfter(7 + 6, 0);
  });
});
