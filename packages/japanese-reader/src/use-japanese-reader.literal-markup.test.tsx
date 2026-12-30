/**
 * @vitest-environment jsdom
 *
 * JTN-38: the next slice is only asked for when the page and the model count the
 * same characters. Both sides here are the shipping code; only layout is stood in for.
 */
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("react-native", () => ({
  AppState: { addEventListener: () => ({ remove() {} }) },
  Dimensions: { get: () => ({ width: 390, height: 844 }) },
}));

import { calcCharsPerPage } from "@tradersamwise/jiten-reader-core";
import { setupMessageListener } from "../../reader-webview/src/bridge";
import { goToPage, setupContent } from "../../reader-webview/src/pagination";
import { state } from "../../reader-webview/src/state";
import type { JapaneseReaderBackend, ReaderBookSource } from "./backend";
import type { ReaderBookRecord } from "./types";
import { useJapaneseReader, type JapaneseReaderSettings } from "./use-japanese-reader";

const FONT_SIZE = 18;
/** The hook opens a book at 0 with three pages, and loads three more at a time. */
const SLICE = calcCharsPerPage(390, 844, FONT_SIZE, false) * 3;

const NO_LEVELS = { n5: false, n4: false, n3: false, n2: false, n1: false, nonJouyou: false };
const SETTINGS: JapaneseReaderSettings = {
  pageAnimations: false,
  sourceFuriganaEnabled: false,
  readerCounterFurigana: false,
  readerNameFurigana: false,
  readerBookmarkHighlights: false,
  furiganaRuleLevels: {
    matchAnyKanji: NO_LEVELS,
    matchWordLevel: NO_LEVELS,
    matchIrregularReading: NO_LEVELS,
    matchMostlyKunyomi: NO_LEVELS,
    matchMostlyOnyomi: NO_LEVELS,
    matchMixedOnKun: NO_LEVELS,
  },
};
const SETTINGS_ACTIONS = {
  setPageAnimations: () => {},
  setSourceFuriganaEnabled: () => {},
  setReaderCounterFurigana: () => {},
  setReaderNameFurigana: () => {},
  setReaderBookmarkHighlights: () => {},
  setFuriganaRuleLevels: () => {},
};
const BACKEND: JapaneseReaderBackend = { dictDb: null };

setupMessageListener();

/** A number from the settings the hook baked into the document. */
function configField(html: string, name: string): number {
  const config = /__READER_CONFIG__=(\{.*?\})<\/script>/.exec(html)![1];
  return Number(new RegExp(`\\b${name}:(\\d+)`).exec(config)![1]);
}

const openingPosition = (html: string) =>
  configField(html, "sliceCharOffset") + configField(html, "targetLocalChar");

/** Put the document the hook generated on the page, as it does itself when it loads. */
function boot(html: string) {
  const field = (name: string) => configField(html, name);
  document.body.innerHTML = new DOMParser().parseFromString(html, "text/html").body.innerHTML;
  state.contentEl = document.getElementById("content");
  state.pageEl = document.getElementById("page");
  state.pageNumEl = document.getElementById("page-num");
  state.btnNext = document.getElementById("btn-next") as HTMLButtonElement;
  state.btnPrev = document.getElementById("btn-prev") as HTMLButtonElement;
  Object.assign(state, {
    sliceId: field("sliceId"),
    sliceCharOffset: field("sliceCharOffset"),
    loadedEndChar: field("loadedEndChar"),
    totalChars: field("totalChars"),
    canonicalCharOffset: -1,
    // Left over from the page before, it would say that this one shows the end.
    paginated: false,
    totalPages: 1,
    columnWidth: 10,
  });
  setupContent();
}

/** Turn to the end of what is loaded until nothing more comes, and answer the page's text. */
async function readThrough(
  rawContent: string,
  source: ReaderBookRecord["source"],
  saved: Partial<ReaderBookRecord> = {},
  initialSettings = SETTINGS,
) {
  const book: ReaderBookRecord = {
    id: "b1",
    title: "t",
    source,
    rawContent,
    charOffset: 0,
    totalChars: 0,
    fontSize: FONT_SIZE,
    ...saved,
  };
  const saves: Parameters<ReaderBookSource["saveProgress"]>[0][] = [];
  const bookSource: ReaderBookSource = {
    loadBook: async () => book,
    saveProgress: async (progress) => void saves.push(progress),
  };
  const { result, rerender } = renderHook(
    (settings: JapaneseReaderSettings) =>
      useJapaneseReader({
        bookId: "b1",
        bookSource,
        backend: BACKEND,
        settings,
        settingsActions: SETTINGS_ACTIONS,
        isDark: true,
      }),
    { initialProps: initialSettings },
  );
  result.current.readerViewRef.current = {
    postMessage: (data: string) => window.dispatchEvent(new MessageEvent("message", { data })),
    injectJavaScript: () => {},
  } as never;
  await waitFor(() => expect(result.current.html).not.toBeNull());

  const handled: unknown[] = [];
  Object.assign(window, {
    ReactNativeWebView: {
      postMessage: (raw: string) => handled.push(result.current.readerViewProps!.onMessage(raw)),
    },
  });
  boot(result.current.html!);
  const openedAt = openingPosition(result.current.html!);
  const openedOn = state.pageEl!.textContent!.slice(openedAt - state.sliceCharOffset).slice(0, 5);
  const loadAll = async () => {
    for (let loaded = ""; loaded !== `${state.sliceCharOffset}-${state.loadedEndChar}`; ) {
      loaded = `${state.sliceCharOffset}-${state.loadedEndChar}`;
      await act(async () => {
        goToPage(1);
        while (handled.length > 0) await handled.shift();
      });
    }
  };
  await act(async () => {
    goToPage(1);
    while (handled.length > 0) await handled.shift();
  });
  const afterOneTurn = { end: state.loadedEndChar, text: state.pageEl!.textContent };
  await loadAll();
  const look = () => ({
    text: state.pageEl!.textContent,
    paragraphs: [...state.pageEl!.querySelectorAll("p")].map((p) => p.textContent),
    // All but the page's own spacer.
    elements: [
      ...new Set([...state.pageEl!.querySelectorAll(":not(#end-spacer)")].map((el) => el.tagName)),
    ],
  });
  return {
    openedAt,
    /** The text at that place, as the page counts to it. */
    openedOn,
    afterOneTurn,
    saves,
    ...look(),
    atEnd: state.loadedEndChar === state.totalChars,
    /** What the page shows of the place gone to, and once all is loaded from there. */
    lookAfterJumpTo: async (place: number) => {
      const { sliceId } = state;
      await act(() => result.current.jumpToPercent((place / state.totalChars) * 100));
      expect(state.sliceId).not.toBe(sliceId);
      const at = state.pageEl!.textContent!.slice(place - state.sliceCharOffset).slice(0, 5);
      await loadAll();
      return { at, ...look() };
    },
    /** What the page shows once a furigana setting has changed under it. */
    lookAfterSettingChange: async () => {
      const { sliceId } = state;
      rerender({ ...initialSettings, readerCounterFurigana: true });
      await waitFor(() => expect(state.sliceId).not.toBe(sliceId));
      return look();
    },
  };
}

beforeEach(() => {
  vi.stubGlobal("requestAnimationFrame", (callback: () => void) => callback());
  // jsdom has no layout: every character is given the same visible rect.
  Range.prototype.getBoundingClientRect = () => new DOMRect(0, 0, 10, 10);
  Element.prototype.getBoundingClientRect = () => new DOMRect(0, 0, 10, 10);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** Two and a half slices, so the book is only read through if two more are loaded. */
const REST = "あ".repeat(SLICE * 2.5) + "終";

const LITERAL = [
  ["ordinary text", "犬と猫"],
  ["an entity", "犬&amp;猫"],
  ["a numeric entity", "犬&#xABC;猫"],
  ["a bare ampersand", "犬&猫"],
  ["an ampersand and a semicolon near it", "犬&猫;鳥"],
  ["a bare less-than", "犬<猫"],
  ["a bare greater-than", "犬>猫"],
  ["angle brackets around Japanese", "犬<猫>鳥"],
  ["a tag", "犬<b>猫</b>鳥"],
  ["a tag that is never closed", "犬<i class=x 猫"],
  ["a comment", "犬<!-- 猫 -->鳥"],
  ["a closing tag", "犬</p></div>猫"],
] as const;

describe.each(LITERAL)("a book containing %s", (_name, literal) => {
  test("plain text is shown as written, to its end", async () => {
    const page = await readThrough(literal + REST, "import");
    expect(page.atEnd, "the last slice was loaded").toBe(true);
    expect(page.text!.slice(0, 20)).toBe((literal.replace("!", "！") + REST).slice(0, 20));
    expect(page.text!.endsWith("終")).toBe(true);
    expect(page.text).toHaveLength(literal.length + REST.length);
    expect(page.elements).toEqual(["P"]);
  });

  test("text with ruby notation is shown as written, to its end", async () => {
    const page = await readThrough(`坐《すわ》って${literal}${REST}`, "import");
    expect(page.atEnd, "the last slice was loaded").toBe(true);
    expect(page.text!.slice(0, 20)).toBe(`坐って${literal.replace("!", "！")}${REST}`.slice(0, 20));
    expect(page.text).toHaveLength(3 + literal.length + REST.length);
    expect(page.elements).toEqual(["P"]);
  });
});

describe("a book with Windows line endings", () => {
  test.each([
    ["plain text", "犬。\r\n\r\n猫。\r\n"],
    ["text with ruby notation", "犬《いぬ》。\r\n\r\n猫。\r\n"],
    ["text converted to them twice", "犬。\r\r\n\r\r\n猫。\r\r\n"],
  ])("%s is shown to its end", async (_name, lines) => {
    const page = await readThrough(lines + REST, "import");
    expect(page.atEnd, "the last slice was loaded").toBe(true);
    expect(page.text).toBe(`犬。猫。${REST}`);
  });
});

/**
 * JTN-44: what a cut leaves of an indent is a blank line, and the page has none.
 * Each text is cut at `|` by the end of the first slice, and again on the way
 * back from a place further on, by the start of the slice that opened there.
 */
describe.each([
  ["inside an indent", "犬。\n　|　猫。\n"],
  ["after an indent", "犬。\n　　|猫。\n"],
  ["inside an indent of spaces", "犬。\n  |  猫。\n"],
  ["inside an indent, in text with ruby notation", "犬《いぬ》。\n　|　猫。\n"],
  ["inside the blank end of a line", "犬。　|　\n　猫。\n"],
  ["between a word and its reading", "犬|《いぬ》と猫。\n"],
  ["inside a word marked for its reading", "　犬と｜山|猫《やまねこ》。\n"],
])("a book cut %s", (_name, marked) => {
  const [head, tail] = marked.split("|");
  const shown = (text: string) => text.replace(/《.*?》|｜|\n/g, "");
  const cutAt = (place: number) => {
    const lead = "あ".repeat(place - shown(head).length);
    return `${lead}\n${head}${tail}${REST}`;
  };

  test("is read to its end", async () => {
    const text = cutAt(SLICE);
    const page = await readThrough(text, "import");
    expect(page.atEnd, "the last slice was loaded").toBe(true);
    expect(page.text).toBe(shown(text));
  });

  test("says where the next slice really ends", async () => {
    const { afterOneTurn } = await readThrough(cutAt(SLICE * 2), "import");
    expect(afterOneTurn.end).toBeGreaterThanOrEqual(SLICE * 2);
    expect(afterOneTurn.end).toBe(afterOneTurn.text!.length);
  });

  /** Far enough on that the slice before the one that opens starts at the cut. */
  test.each([10, 20])("is read both ways from a place %i pages on", async (pages) => {
    const text = cutAt(SLICE * 2) + REST.repeat(3);
    const place = SLICE * 2 + (SLICE / 3) * pages;
    const saved = { charOffset: place, totalChars: shown(text).length };
    const page = await readThrough(text, "import", saved);
    expect(page.openedAt).toBe(place);
    expect(page.openedOn).toBe(shown(text).slice(place, place + 5));
    expect(page.atEnd, "the last slice was loaded").toBe(true);
    expect(page.text).toBe(shown(text));

    const after = await page.lookAfterJumpTo(place);
    expect(after.at).toBe(shown(text).slice(place, place + 5));
    expect(after.text).toBe(shown(text));
  });
});

/** JTN-45: the page showed what these notes say as text, and the book skipped as much. */
test("a book with notes on its words shows each word once, and skips nothing", async () => {
  const lead =
    "眼を※［＃「目＋爭」、第3水準1-88-85］《みは》り、つうや［＃「つうや」に傍点］と人々《ひとびと》。";
  const page = await readThrough(lead + REST, "import");
  expect(page.atEnd, "the last slice was loaded").toBe(true);
  expect(page.text).toBe(`眼を睜り、つうやと人々。${REST}`);
  expect(page.elements).toEqual(["P", "EM"]);
});

/** JTN-141: the page showed names in brackets that the model did not count, and skipped as much. */
describe("a book with names in brackets", () => {
  const lines = (line: string) => Array.from({ length: 150 }, () => line).join("\n");

  test.each([
    ["import", "彼は《火の技》を使い、《》と《終。", "彼は《火の技》を使い、《》と《終。"],
    ["import", "彼は固有技能《鑑定》を使う。", "彼は固有技能を使う。"],
    ["syosetu", "固有技能《鑑定》を使う｜山猫《やまねこ》。", "固有技能《鑑定》を使う山猫。"],
    ["article", "代表作《睡蓮》と《橋》を見た。", "代表作《睡蓮》と《橋》を見た。"],
    ["article", "［＃注］　一｜二、［＃「二」に傍点］", "［＃注］　一｜二、［＃「二」に傍点］"],
  ] as const)("%s: %s is read to its end", async (source, line, shown) => {
    const page = await readThrough(lines(line), source);
    expect(page.atEnd).toBe(true);
    expect(page.text).toBe(shown.repeat(150));
    const place = shown.length * 120 + 2;
    expect((await page.lookAfterJumpTo(place)).at).toBe(shown.repeat(2).slice(2, 7));
  });

  test("opens where it did if saved before they were counted", async () => {
    const line = "彼は《技》を使う。";
    const counted = line.length - 3;
    const back = (SLICE / 3) * 10;
    const page = await readThrough(`${lines(line)}\n`.repeat(8), "syosetu", {
      charOffset: counted * 200 + back,
      totalChars: counted * 1200,
    });
    expect(page.openedAt).toBe(line.length * 200 + back);
    expect(page.saves[0]).toMatchObject({ totalChars: line.length * 1200 });
  });
});

test.each([
  ["a long line cut in its blank end", (line: string) => `${line.slice(1)}　　\n${REST}`],
  ["a stray bar", (line: string) => `|${line}猫《ねこ》${REST}`],
])("%s does not end the slice before the place it opens at", async (_name, make) => {
  const charOffset = SLICE * 4;
  // The line starts a slice before the place, well after the slice that opens does.
  const text = `${"あ".repeat(charOffset - SLICE)}\n${make("犬".repeat(SLICE * 2))}`;
  const page = await readThrough(text, "import", { charOffset, totalChars: 0 });
  expect(page.openedAt).toBe(charOffset);
  expect(page.openedOn).toBe("犬犬犬犬犬");
});

/** What an Aozora download without ruby looks like: XHTML, though no part of it is text. */
describe("an Aozora download without ruby", () => {
  const gaiji =
    '<img src="../../../gaiji/1-02/1-02-22.png" alt="※(二の字点、1-2-22)" class="gaiji" />';
  const xhtml =
    `<br />\r\n<div class="jisage_2" style="margin-left: 2em"><h4 class="naka-midashi">` +
    `<a class="midashi_anchor" id="midashi10">一</a></h4></div>\r\n<br />\r\n` +
    `　<em class="sesame_dot">犬</em>と${gaiji}猫&amp;鳥。<br />\r\n${REST}<br />\r\n`;

  test.each([
    ["", ""],
    [" and with an editor's note", '<span class="notes">［＃ページの左右中央］</span><br />\r\n'],
  ])("is shown as its text, to its end%s", async (_name, note) => {
    const page = await readThrough(note + xhtml, "aozora");
    expect(page.atEnd, "the last slice was loaded").toBe(true);
    expect(page.paragraphs.filter((text) => text !== "").slice(0, 2)).toEqual([
      "一",
      "　犬と〻猫&鳥。",
    ]);
    expect(page.text).toHaveLength("一　犬と〻猫&鳥。".length + REST.length);
    expect(page.elements).toEqual(["P", "SPAN", "EM"]);
  });

  /** Room for readings makes the lines wider. */
  test.each([
    ["none, though it has notes", "", false],
    ["one", "猫《ねこ》", true],
  ])("has room for readings if there is %s", async (_name, reading, hasRoom) => {
    await readThrough(xhtml + reading, "aozora", {}, { ...SETTINGS, sourceFuriganaEnabled: true });
    expect(state.pageEl!.classList.contains("furigana-active")).toBe(hasRoom);
  });

  describe("a place saved when the model counted the tags", () => {
    const line = "あ".repeat(39) + "。";
    const lines = `${line}<br />\r\n`.repeat(468);
    const total = line.length * 468;
    const counted = `${line}<br />`.length * 468;
    /** The slice opened at a place began this far back. */
    const back = (SLICE / 3) * 10;

    test.each([
      ["in the first ten pages is kept: no tag came before the slice", back, back],
      ["further on loses the tags before the slice", back + 100 * 46, back + 100 * 40],
      ["past the end of the text is the end", counted, total],
    ])("%s", async (_name, charOffset, expected) => {
      const page = await readThrough(lines, "aozora", { charOffset, totalChars: counted });
      expect(page.openedAt).toBe(expected);
      expect(page.saves[0]).toMatchObject({ charOffset: expected, totalChars: total });
      expect(page.text).not.toBe("");
      expect(page.atEnd).toBe(true);
    });
  });

  test("a place saved with the present count is kept", async () => {
    const saved = { charOffset: 7, totalChars: REST.length };
    expect((await readThrough(REST, "import", saved)).openedAt).toBe(7);
  });

  test("the same text in an imported file is shown as written", async () => {
    const page = await readThrough(`一<br />二${REST}`, "import");
    expect(page.text!.slice(0, 8)).toBe("一<br />二");
  });
});

/** JTN-72: the page shows every bar but the one before a word with a reading. */
describe("a book with bars before its readings", () => {
  const line = "犬|猫と|鳥と｜山猫《やまねこ》がいた。\n";
  const shown = "犬|猫と|鳥と山猫がいた。";
  const lines = line.repeat(400);

  test("is read to its end, and opens at the place it was left at", async () => {
    const page = await readThrough(lines, "import");
    expect(page.atEnd).toBe(true);
    expect(page.text).toBe(shown.repeat(400));
    const place = shown.length * 300 + shown.indexOf("鳥");
    expect((await page.lookAfterJumpTo(place)).at).toBe("鳥と山猫が");
  });

  /** The page counted the bars even then, so only what is before the slice was off. */
  test.each([
    ["with the length of then", line, 1],
    ["with no length", line, 0],
    // Not as one saved when its tags were markup.
    ["in a book with ruby tags", line.replace("\n", "<ruby>\n"), 1],
  ])("opens where it did if saved before they were counted, %s", async (_name, text, known) => {
    const length = text.replace("｜", "").replace("《やまねこ》", "").trimEnd().length;
    const back = (SLICE / 3) * 10;
    const place = length * 300 + back;
    const page = await readThrough(text.repeat(900), "import", {
      charOffset: (length - 2) * 300 + back,
      totalChars: (length - 2) * 900 * known,
    });
    expect(page.openedAt).toBe(place);
    expect(page.saves[0]).toMatchObject({ charOffset: place, totalChars: length * 900 });
  });

  test("opens after the word if it was left in its reading, shown as markup then", async () => {
    const tagged = "<b>犬</b>と｜山猫《やまねこ》がいた。";
    const page = await readThrough(`<ruby>犬</ruby>\n${tagged}\n${REST}`, "import", {
      charOffset: "犬\n犬と｜山猫《やま".length,
      totalChars: 5000,
    });
    expect(page.openedAt).toBe("<ruby>犬</ruby><b>犬</b>と山猫".length);
  });
});

/** JTN-143: they were on the page, and every place after one counted them. */
test("an Aozora book opens where it was left before its notes were taken out", async () => {
  const line =
    '<span class="notes">［＃改ページ］</span><br />墓※<span class="notes">［＃「石」、U+25954］</span>と' +
    "<ruby><rb>猫</rb><rp>（</rp><rt>ねこ</rt><rp>）</rp></ruby>がいた。";
  const then = "［＃改ページ］墓※［＃「石」、U+25954］と猫（）がいた。".length;
  const now = "墓𥥔と猫（）がいた。".length;
  const left = { charOffset: then * 30 + then - 4, totalChars: then * 40 };
  const page = await readThrough(line.repeat(40), "aozora", left);
  expect(page.openedOn).toBe("がいた。墓");
  expect(page.saves[0]).toMatchObject({ charOffset: now * 30 + now - 4, totalChars: now * 40 });
  expect(page.text!.startsWith("墓𥥔と猫（）がいた。墓")).toBe(true);
  // Saved like that, it opens there again.
  cleanup();
  const again = await readThrough(line.repeat(40), "aozora", page.saves[0]);
  expect(again.openedOn).toBe("がいた。墓");
  expect(again.saves.filter(({ charOffset }) => charOffset !== undefined)).toEqual([]);
});

test.each([0, REST.length])(
  "a place past the end of the text is the end, saved with the total %i",
  async (totalChars) => {
    const page = await readThrough(REST, "import", { charOffset: 9999, totalChars });
    expect(page.openedAt).toBe(REST.length);
  },
);

describe("a book with ruby tags that is not an Aozora download", () => {
  const ruby = "<ruby>犬<rp>（</rp><rt>いぬ</rt><rp>）</rp></ruby>";

  test.each(["import", "article", "syosetu"] as const)(
    "%s: is shown as written",
    async (source) => {
      const page = await readThrough(`${ruby}と猫。${REST}`, source);
      expect(page.atEnd, "the last slice was loaded").toBe(true);
      expect(page.text).toBe(`${ruby}と猫。${REST}`);
      expect(page.elements).toEqual(["P"]);
    },
  );

  test("is still shown as written once a furigana setting changes", async () => {
    const page = await readThrough(`${ruby}と猫。${REST}`, "import");
    const after = await page.lookAfterSettingChange();
    expect(after.text!.startsWith(`${ruby}と猫。`)).toBe(true);
    expect(after.elements).toEqual(["P"]);
  });

  test("an Aozora download shows its ruby, and only markup that lays out text", async () => {
    const page = await readThrough(
      `<br />${ruby}<button title="x">と</button>猫。`,
      "aozora",
      {},
      { ...SETTINGS, sourceFuriganaEnabled: true },
    );
    for (const shown of [page, await page.lookAfterSettingChange()]) {
      expect(shown.text).toBe("犬（いぬ）と猫。");
      expect(shown.elements).toEqual(["BR", "RUBY", "RP", "RT"]);
    }
  });

  /** It used to be shown whole, as markup, and its place counted the characters that showed. */
  test.each([
    ["with the length the page had reported", 5000],
    ["with no length", 0],
  ])("opens at the character it was left on, saved %s", async (_name, totalChars) => {
    const line = `${ruby}と猫がいた。`;
    const shown = "犬（）と猫がいた。\n".length;
    const page = await readThrough(`${line}\r\n`.repeat(400), "import", {
      charOffset: shown * 150 + "犬（）と".length,
      totalChars,
    });
    const place = line.length * 150 + `${ruby}と`.length;
    expect(page.openedAt).toBe(place);
    expect(page.saves[0]).toMatchObject({ charOffset: place, totalChars: line.length * 400 });
  });
});
