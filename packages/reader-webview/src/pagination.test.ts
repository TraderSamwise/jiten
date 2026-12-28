/** @vitest-environment jsdom */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { replaceOffscreenContent, reportScroll } from "./pagination";
import { state } from "./state";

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
    vi.spyOn(state.pageEl!, "scrollWidth", "get").mockReturnValue(700);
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

  it("still replaces what is after the place", () => {
    show(`${DOG}<p>鳥</p>`);
    replaceOffscreenContent(1, "<p>猫</p>");
    expect(state.pageEl!.textContent).toBe("と猫");
  });
});
