/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installLayout, layout } from "../../../test/vertical-layout";
import { setupMessageListener } from "./bridge";
import { state } from "./state";

type Report = { type: string; [field: string]: unknown };
type Runs = { text: string; place: number; from: number; to: number }[];

const post = vi.fn<(message: string) => void>();
const told = (type: string) =>
  post.mock.calls.map(([raw]) => JSON.parse(raw) as Report).filter((sent) => sent.type === type);
const receive = (message: object) =>
  window.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(message) }));

setupMessageListener();

/** A page of five lines with five characters in each. */
function show(html: string, lines = 0) {
  document.body.innerHTML = `<div id="content"><div id="page">${html}</div></div>`;
  state.pageEl = document.getElementById("page");
  state.contentEl = document.getElementById("content");
  state.pageEl!.scrollLeft = -lines * 20;
}

const ask = () => {
  receive({ type: "readPage", request: 3 });
  const [answer, ...others] = told("pageText");
  expect(others).toEqual([]);
  expect(answer.request).toBe(3);
  return answer as unknown as { html: string; runs: Runs };
};
const shownOf = (runs: Runs) => runs.map(({ text, from, to }) => text.slice(from, to));

beforeEach(() => {
  installLayout();
  layout.charsPerLine = 5;
  vi.stubGlobal("requestAnimationFrame", (callback: () => void) => callback());
  Object.assign(window, { ReactNativeWebView: { postMessage: post } });
  Range.prototype.getClientRects = function () {
    return [this.getBoundingClientRect()] as unknown as DOMRectList;
  };
  state.sliceCharOffset = 100;
  state.dragMode = null as never;
});
afterEach(() => {
  post.mockClear();
  state.sliceCharOffset = 0;
  vi.unstubAllGlobals();
});

const RUBY = "<ruby><rb>杏子</rb><rp>（</rp><rt>きょうこ</rt><rp>）</rp></ruby>";

describe("the text of the page shown", () => {
  it("is its runs in their order, with their places in the book and the readings over them", () => {
    show(`<p>それで${RUBY}は、帰った。</p><p>猫</p>`);
    const { html, runs } = ask();
    expect(runs).toEqual([
      { text: "それで杏子は", place: 100, from: 0, to: 6 },
      // The brackets that do not show are counted, as in every place of a book.
      { text: "帰った", place: 109, from: 0, to: 3 },
      { text: "猫", place: 113, from: 0, to: 1 },
    ]);
    expect(html).toBe(`<p>それで${RUBY}は、帰った。</p><p>猫</p>`);
  });

  it("has nothing of other pages, but for the rest of a word that goes on there", () => {
    const line = (i: number) =>
      String.fromCharCode(...[0, 1, 2, 3, 4].map((j) => 0x4e00 + i * 5 + j));
    const text = Array.from({ length: 12 }, (_, i) => line(i)).join("");
    show(`<p>前。</p><p>${text}</p><p>後。</p>`, 3);
    const { runs } = ask();
    expect(runs).toEqual([{ text, place: 102, from: 10, to: 35 }]);
    post.mockClear();
    show(Array.from({ length: 8 }, (_, i) => `<p>${line(i)}</p>`).join(""), 1);
    expect(shownOf(ask().runs)).toEqual([1, 2, 3, 4, 5].map(line));
  });

  it("keeps the reading of a word that it begins or ends with", () => {
    const clear = "<ruby>清<rt>きよ</rt></ruby>";
    const marked = '<ruby><span class="bookmarked-word">話</span><rt>はなし</rt></ruby>';
    show(`<p>「${clear}」</p><p>おい、${marked}。</p><p>${RUBY}が</p>`);
    expect(ask().html).toBe(`<p>「${clear}」</p><p>おい、${marked}。</p><p>${RUBY}が</p>`);
  });

  it("has what stands beside its text, also where the page ends before that", () => {
    show("<p>前。今日は、猫がいる。一二三四五六七八九十一二三四五。</p>");
    state.pageEl!.style.width = "20px";
    expect(ask()).toMatchObject({
      html: "<p>前。今日は、</p>",
      runs: [{ text: "前" }, { text: "今日は" }],
    });
  });

  it("is asked for on Android, where a message goes to the document and does not bubble", () => {
    show("<p>猫</p>");
    const data = JSON.stringify({ type: "readPage", request: 4 });
    document.dispatchEvent(new MessageEvent("message", { data }));
    expect(told("pageText")).toMatchObject([{ request: 4, runs: [{ text: "猫" }] }]);
  });

  it("is answered for with the failure if it cannot be read", () => {
    show("<p>猫</p>");
    vi.spyOn(Range.prototype, "cloneContents").mockImplementation(() => {
      throw new Error("no room");
    });
    receive({ type: "readPage", request: 3 });
    expect(told("pageText")).toEqual([{ type: "pageText", request: 3, failure: "Error: no room" }]);
    vi.restoreAllMocks();
  });

  it("does not run from one block into the next", () => {
    show("<h2>第一章</h2><p>猫<b>が</b>いる</p>");
    expect(ask().runs.map(({ text }) => text)).toEqual(["第一章", "猫がいる"]);
  });

  it("is nothing on a page without any", () => {
    show("<p>。、</p>");
    expect(ask()).toMatchObject({ html: "", runs: [] });
  });
});

describe("a word chosen from the list", () => {
  it("is looked up as by a tap on it, also once text has come before it", () => {
    show(`<p>それで${RUBY}は帰った。</p>`);
    const [run] = ask().runs;
    // As `setPrevContent` does.
    state.pageEl!.insertAdjacentHTML("afterbegin", "<p>前の頁</p>");
    state.sliceCharOffset -= 3;
    receive({ type: "tapWord", place: run.place, offset: run.text.indexOf("帰") });
    expect(told("tap")).toEqual([
      expect.objectContaining({
        text: "前の頁\nそれで杏子は帰った。",
        tapOffset: 10,
        place: 108,
        run: "それで杏子は帰った",
        runOffset: 6,
      }),
    ]);
  });

  it("says so if it is not there any more", () => {
    show("<p>猫</p>");
    receive({ type: "tapWord", place: 500, offset: 0 });
    expect(told("tap")).toEqual([]);
    expect(told("error")).toHaveLength(1);
  });
});
