/** @vitest-environment jsdom */

/** Paragraphs have nothing between them in the page, so a tap and a drag have to say where they end. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { caretFromPoint, installLayout, layout, layOut, pointOn } from "@/test/vertical-layout";
import { state } from "./state";
import {
  absoluteToChar,
  getSelectedText,
  getTextBeforePosition,
  getTextFromPosition,
  textWalker,
} from "./text";

function show(html: string) {
  document.body.innerHTML = `<div id="content"><div id="page">${html}</div></div><div id="page-num"></div>
    <button id="btn-next"></button><button id="btn-prev"></button><div id="raw"></div>`;
  state.pageEl = document.getElementById("page");
  state.contentEl = document.getElementById("content");
}
function shownText() {
  const walker = textWalker(state.pageEl!);
  let text = "";
  while (walker.nextNode()) text += walker.currentNode.textContent;
  return text;
}
/** What a tap on a character sends, with the character in brackets. */
function tapAt(index: number) {
  const { node, offset } = absoluteToChar(index)!;
  const [before, after] = [
    getTextBeforePosition(node, offset, 15),
    getTextFromPosition(node, offset, 20),
  ];
  return `${before}[${after[0]}]${after.slice(1)}`;
}
const tapOn = (character: string) => tapAt(shownText().indexOf(character));

const RUBY = "<ruby><rb>杏子</rb><rp>（</rp><rt>きょうこ</rt><rp>）</rp></ruby>";

describe("the text around a tap", () => {
  it.each([
    ["two paragraphs", "<p>今日聞けば</p><p>かの幸</p>", "今日聞けば\n[か]の幸"],
    ["a heading", '<p class="naka-midashi">一</p><p>かの幸</p>', "一\n[か]の幸"],
    ["a heading of a download", "<h4>一</h4><div>かの幸</div>", "一\n[か]の幸"],
    ["empty paragraphs", "<p>聞けば</p><p></p><p></p><p>かの幸</p>", "聞けば\n[か]の幸"],
    ["a new page", '<p>聞けば</p><div class="page-break"></div><p>かの</p>', "聞けば\n[か]の"],
    ["an indented paragraph", "<p>聞けば</p><p>　かの幸</p>", "聞けば\n　[か]の幸"],
    ["a line break", "<p>聞けば<br>かの幸</p>", "聞けば\n[か]の幸"],
    ["two of them", "<p>聞けば<br><br>かの幸</p>", "聞けば\n[か]の幸"],
    [
      "a word with a reading at each side",
      `<p>それ${RUBY}</p><p>${RUBY}か</p>`,
      "それ杏子\n杏子[か]",
    ],
    [
      "a part of a paragraph on a line of its own",
      '<p>聞けば<span style="display: block; text-align: end">かの</span></p>',
      "聞けば\n[か]の",
    ],
  ])("has a line break for %s", (_what, html, expected) => {
    show(html);
    expect(tapOn("か")).toBe(expected);
  });

  it.each([
    ["a reading", `<p>聞けば${RUBY}かの</p>`, "聞けば杏子[か]の"],
    ["a reading that was taken away", "<p>杏子<rp>（</rp><rp>）</rp>かの</p>", "杏子[か]の"],
    ["a saved word", '<p>聞けば<span class="bookmarked-word">かの</span>幸</p>', "聞けば[か]の幸"],
    ["emphasis", '<p>聞けば<em class="bouten">かの</em>幸</p>', "聞けば[か]の幸"],
    ["a picture", "<p>聞けば<img>かの</p>", "聞けば[か]の"],
  ])("has none for %s", (_what, html, expected) => {
    show(html);
    expect(tapOn("か")).toBe(expected);
  });

  it.each([
    ["after a tag for it", "聞けば<br />\nかの幸", "聞けば\n[か]の幸"],
    ["after a blank line", "聞けば<br />\n<br />\n　かの幸", "聞けば\n\n　[か]の幸"],
    ["between blocks", "<div><h4>一</h4></div>\n<br />\nかの幸", "一\n\n[か]の幸"],
    ["between paragraphs", "<p>聞けば</p>\n<p>かの幸</p>", "聞けば\n[か]の幸"],
  ])("keeps the line breaks that a download has, %s", (_what, html, expected) => {
    show(html);
    expect(tapOn("か")).toBe(expected);
  });

  it("has none before the first paragraph or after the last", () => {
    show('<div id="begin-spacer"></div><p>かの</p><p>幸</p><div id="end-spacer"></div>');
    expect(tapOn("か")).toBe("[か]の\n幸");
    expect(tapOn("幸")).toBe("かの\n[幸]");
  });

  it("does not count line breaks as characters, nor lose any", () => {
    const lines = [
      "一二三",
      "四",
      "五六七八九",
      "𠮟る",
      "十百千",
      "万",
      "億兆京",
      "甲乙丙丁戊己庚",
    ];
    show(lines.map((line) => `<p>${line}</p>`).join(""));
    const text = shownText();
    for (let at = 0; at < text.length; at++) {
      const { node, offset } = absoluteToChar(at)!;
      const before = getTextBeforePosition(node, offset, 15);
      const after = getTextFromPosition(node, offset, 20);
      const whole = (part: string) => part.replace(/^[\udc00-\udfff]|[\ud800-\udbff]$/g, "");
      expect(before.replace(/\n/g, ""), `${at}`).toBe(whole(text.slice(Math.max(0, at - 15), at)));
      expect(after.replace(/\n/g, ""), `${at}`).toBe(whole(text.slice(at, at + 20)));
    }
    expect(tapOn("甲")).toBe("五六七八九\n𠮟る\n十百千\n万\n億兆京\n[甲]乙丙丁戊己庚");
  });
});

describe("the text of a drag", () => {
  const HTML = "<p>今日聞けば</p><p>かの幸うすき</p>";
  it.each([
    ["ends with its paragraph", 2, 5, { prefix: "今日", text: "聞けば", suffix: "\nかの幸うすき" }],
    ["begins with one", 5, 7, { prefix: "今日聞けば\n", text: "かの", suffix: "幸うすき" }],
    ["is in two", 3, 7, { prefix: "今日聞", text: "けば\nかの", suffix: "幸うすき" }],
    ["is all there is", 0, 11, { prefix: "", text: "今日聞けば\nかの幸うすき", suffix: "" }],
  ])("that %s", (_what, from, to, expected) => {
    show(HTML);
    expect(getSelectedText(from, to)).toEqual(expected);
  });

  it("has ten characters on either side, whatever the lines are", () => {
    show([..."一二三四五六七八九十百千万億兆京甲乙丙丁戊己庚"].map((c) => `<p>${c}</p>`).join(""));
    const { prefix, suffix } = getSelectedText(11, 12);
    expect([prefix, suffix].map((part) => part.replace(/\n/g, ""))).toEqual([
      "二三四五六七八九十百",
      "万億兆京甲乙丙丁戊己",
    ]);
  });
});

describe("a tap on the page", () => {
  const post = vi.fn<(message: string) => void>();
  beforeEach(() => {
    vi.resetModules();
    installLayout();
    layout.charsPerLine = 7;
    document.caretRangeFromPoint = caretFromPoint;
    document.elementFromPoint = () => document.getElementById("page");
    Range.prototype.getClientRects = function () {
      return [this.getBoundingClientRect()] as unknown as DOMRectList;
    };
    vi.stubGlobal("ReactNativeWebView", { postMessage: post });
    vi.stubGlobal("__READER_CONFIG__", { sliceId: 1 });
    vi.stubGlobal("requestAnimationFrame", vi.fn());
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    post.mockClear();
  });

  it("marks and asks for what is in its own paragraph", async () => {
    show("");
    document.getElementById("raw")!.innerHTML = "<p>今日聞けば</p><p>かの幸</p>";
    await import("./index");
    const [first, second] = [...document.querySelectorAll("p")].map((p) => p.firstChild!);
    const marked = () =>
      [...document.querySelectorAll("span.highlight")].map((span) => span.textContent).join("|");
    const tap = (node: Node, offset: number) => {
      layOut();
      const { x, y } = pointOn(node, offset, 0.25);
      node.parentElement!.dispatchEvent(
        new MouseEvent("click", { bubbles: true, clientX: x, clientY: y }),
      );
      return post.mock.calls.map(([raw]) => JSON.parse(raw)).findLast(({ type }) => type === "tap");
    };
    expect(tap(second, 0)).toMatchObject({
      text: "今日聞けば\nかの幸",
      tapOffset: 6,
      run: "かの幸",
      runOffset: 0,
    });
    expect(marked()).toBe("かの");
    window.dispatchEvent(
      new MessageEvent("message", {
        data: JSON.stringify({ type: "highlight", start: 0, length: 3 }),
      }),
    );
    expect(marked()).toBe("かの幸");
    expect(tap(first, 3)).toMatchObject({ text: "今日聞けば\nかの幸", tapOffset: 3 });
    expect(marked()).toBe("今日聞けば");
  });
});
