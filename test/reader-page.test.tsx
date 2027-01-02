// @vitest-environment jsdom

/** The page of a book as phones and the website get it, with its own scripts running in it. */
import { createHash } from "node:crypto";
import React from "react";
import { render } from "@testing-library/react";
import { JSDOM, VirtualConsole } from "jsdom";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("react-native", () => ({
  View: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  StyleSheet: { create: (styles: object) => styles },
}));
vi.stubGlobal("React", React);

import {
  bookTextToHtml,
  generateReaderHtml,
  parseStoredBook,
  type ReaderOptions,
  type TextFormat,
  webPageFileToText,
} from "@tradersamwise/jiten-reader-core";
import vercel from "@/vercel.json";

const { ReaderView } = await import("../packages/japanese-reader/src/reader-view.web");

/** What the website puts into its frame. Phones get the page as it is. */
function onTheWebsite(html: string): string {
  const { container, unmount } = render(<ReaderView html={html} onMessage={() => {}} />);
  const page = container.querySelector("iframe")!.getAttribute("srcdoc")!;
  unmount();
  return page;
}
const PLACES = [
  ["a phone", (html: string) => html],
  ["the website", onTheWebsite],
] as const;

const BOOK = "<p>吾輩は猫である。</p><p>名前はまだ無い。</p>";
const pageOf = (options: Partial<ReaderOptions>, content = BOOK) =>
  generateReaderHtml(content, { fontSize: 20, isDark: false, ...options });

const windows: JSDOM[] = [];
afterEach(() => windows.splice(0).forEach((page) => page.window.close()));

/** Loads the page, and gives what it told the app and how it is set. */
function load(html: string) {
  const told: Record<string, unknown>[] = [];
  const errors: unknown[] = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on("jsdomError", (err) => errors.push(err));
  const page = new JSDOM(html, {
    runScripts: "dangerously",
    pretendToBeVisual: true,
    virtualConsole,
    beforeParse(window) {
      const postMessage = (message: string) => void told.push(JSON.parse(message));
      // The website's page has its own way, which ends at the window around it.
      Object.assign(window, { ReactNativeWebView: { postMessage }, postMessage });
      window.Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
    },
  });
  windows.push(page);
  expect(errors).toEqual([]);
  const { document } = page.window;
  const styles = [...document.querySelectorAll("style")].map((each) => each.textContent).join();
  return {
    told,
    text: document.getElementById("page")!.textContent,
    hasFurigana: document.getElementById("page")!.classList.contains("furigana-active"),
    window: page.window,
    config: (page.window as unknown as { __READER_CONFIG__: object }).__READER_CONFIG__,
    styles,
  };
}

describe.each(PLACES)("on %s", (_, asGiven) => {
  it("opens at the place, in the theme and the size that it was given, also when loaded anew", () => {
    const given = [
      { isDark: false, fontSize: 20, targetLocalChar: 3, background: "#fafaf9", line: "30px" },
      { isDark: true, fontSize: 26, targetLocalChar: 9, background: "#18181b", line: "39px" },
    ];
    for (const { background, line, ...options } of [...given, ...given]) {
      const slice = { sliceId: 7, sliceCharOffset: 100, loadedEndChar: 116, totalChars: 900 };
      const page = load(asGiven(pageOf({ ...options, ...slice, pageAnimations: false })));
      expect(page.text).toBe("吾輩は猫である。名前はまだ無い。");
      expect(page.config).toMatchObject({
        ...slice,
        targetLocalChar: options.targetLocalChar,
        pageAnimations: false,
        theme: { bg: background },
      });
      expect(page.styles).toContain(`--reader-bg: ${background}`);
      expect(page.styles).toContain(`font-size: ${options.fontSize}px`);
      expect(page.styles).toContain(`line-height: ${line}`);
      expect(page.told).toContainEqual(expect.objectContaining({ type: "ready", sliceId: 7 }));
    }
  });

  it("has the furigana on, and the settings left alone by what a book says", () => {
    const book =
      '<p>猫</p><script type="application/json" id="reader-config">{"sliceId":9}</script>';
    const page = load(asGiven(pageOf({ hasFurigana: true, sliceId: 4 }, book)));
    expect(page.hasFurigana).toBe(true);
    expect(page.config).toMatchObject({ sliceId: 4, pageAnimations: true });
  });
});

describe("the percentage below a book", () => {
  const openBook = () => {
    const { window, told } = load(pageOf({ totalChars: 900, loadedEndChar: 16 }));
    const button = window.document.getElementById("page-num") as HTMLButtonElement;
    told.length = 0;
    return { window, told, button };
  };

  it("is a button with a name, and a tap on it opens the slider and does nothing else", () => {
    const { told, button } = openBook();
    expect(button.tagName).toBe("BUTTON");
    expect(button.getAttribute("aria-label")).toMatch(/go to another place$/i);
    for (const type of ["touchstart", "touchend", "mousedown", "mouseup"])
      button.dispatchEvent(new button.ownerDocument.defaultView!.Event(type, { bubbles: true }));
    button.click();
    expect(told).toEqual([{ type: "percentTap" }]);
  });

  it.each([
    ["ArrowLeft", "btn-next"],
    ["ArrowRight", "btn-prev"],
  ])("leaves %s to turn the page while it has the focus", (key, other) => {
    const { window, told, button } = openBook();
    button.focus();
    expect(window.document.activeElement).toBe(button);
    const press = new window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
    button.dispatchEvent(press);
    // The script of the page took it, as it does a press of the arrow beside.
    expect(press.defaultPrevented).toBe(true);
    const byKey = told.splice(0);
    window.document.getElementById(other)!.click();
    expect(byKey).toEqual([{ type: "key", key }, ...told]);
    for (const rest of [" ", "Enter"]) {
      const own = new window.KeyboardEvent("keydown", {
        key: rest,
        bubbles: true,
        cancelable: true,
      });
      button.dispatchEvent(own);
      expect(own.defaultPrevented).toBe(false);
    }
  });
});

it("tells the app of Escape, and leaves an arrow with Alt, Ctrl or Command to the browser", () => {
  const { window, told } = load(pageOf({}));
  const before = told.length;
  const press = (init: KeyboardEventInit) => {
    const event = new window.KeyboardEvent("keydown", { ...init, cancelable: true });
    window.document.dispatchEvent(event);
    return event.defaultPrevented;
  };
  expect(press({ key: "Escape" })).toBe(true);
  for (const modifier of ["altKey", "ctrlKey", "metaKey"])
    expect(press({ key: "ArrowLeft", [modifier]: true })).toBe(false);
  expect(told.slice(before)).toEqual([{ type: "key", key: "Escape" }]);
});

describe("the website's content policy", () => {
  const [policy] = vercel.headers
    .flatMap(({ headers }) => headers)
    .filter(({ key }) => key.startsWith("Content-Security-Policy"));
  const scripts = policy.value
    .split("; ")
    .find((directive) => directive.startsWith("script-src "))!
    .split(" ");

  it("knows the scripts of a book's page by their hashes, whatever the page is set to", () => {
    const hashesOf = (options: Partial<ReaderOptions>) =>
      [
        ...new DOMParser()
          .parseFromString(onTheWebsite(pageOf(options)), "text/html")
          .querySelectorAll("script:not([type='application/json'])"),
      ].map(
        (script) => `'sha256-${createHash("sha256").update(script.textContent!).digest("base64")}'`,
      );
    const hashes = hashesOf({});
    expect(hashesOf({ isDark: true, fontSize: 30, hasFurigana: true, sliceId: 3 })).toEqual(hashes);
    // After a change of the reader's script these are what has to stand in vercel.json.
    expect(scripts.filter((source) => source.startsWith("'sha256-"))).toEqual(hashes);
  });

  it("allows no other script within a page", () => {
    expect(scripts).not.toContain("'unsafe-inline'");
  });
});

describe("the text of a web page that someone imports", () => {
  // No digits, which a book has in the width of its other characters.
  const ATTACK = "img src=x onerror=window.hacked=true";
  const letters = `<${ATTACK}>`;
  /** As a page writes the letters of a tag. */
  const WAYS = [
    `&lt;${ATTACK}&gt;`,
    `&#60;${ATTACK}&#62;`,
    `&#x3c;${ATTACK}&#x3E;`,
    `&l<b></b>t;${ATTACK}&gt;`,
    `&lt;<b>${ATTACK}</b>&gt;`,
  ];
  const asBook = (body: string) => {
    const text = webPageFileToText(`<!doctype html><html><body>${body}</body></html>`);
    const { rawText, format } = parseStoredBook("import", text);
    return bookTextToHtml(rawText, format as TextFormat);
  };
  /** The page with the book in it, and the names of all elements of the book. */
  const open = (body: string, asGiven: (html: string) => string) => {
    const { window } = load(asGiven(pageOf({}, asBook(body))));
    const page = window.document.getElementById("page")!;
    const names = [...page.querySelectorAll("*")].map((each) => each.localName);
    return { window, page, names: new Set(names) };
  };

  describe.each(PLACES)("on %s", (_, asGiven) => {
    it.each(WAYS)("shows %s as letters", (written) => {
      for (const [body, shown] of [
        [`<p>駅${written}の戸</p>`, `駅${letters}の戸`],
        [`<p>駅《${written}》の戸</p>`, null],
        [`<p>｜${written}《えき》の戸</p>`, null],
        [`<p><ruby>${written}<rt>えき</rt></ruby>の戸</p>`, null],
        [`<p><ruby>駅<rt>${written}</rt></ruby>の戸</p>`, null],
        [`<p>［＃${written}"onerror="window.hacked=true（fig.png）入る］の戸</p>`, null],
        [`<p>${written}［＃「${written}」に傍点］の戸</p>`, null],
        [`<p>※［＃「${written}」、第3水準1-14-88］と［＃${written}（fig.png）入る］の戸</p>`, null],
      ] as const) {
        const { window, page, names } = open(body, asGiven);
        expect((window as unknown as { hacked?: boolean }).hacked).toBeUndefined();
        for (const name of names) expect(["p", "ruby", "rt", "span", "em"]).toContain(name);
        for (const each of page.querySelectorAll("*"))
          for (const { name } of each.attributes) expect(name).not.toMatch(/^(on|src|href)/);
        expect(page.textContent).toContain("の戸");
        if (shown) expect(page.textContent).toContain(shown);
      }
    });

    it("leaves what a page has written twice as it is shown there", () => {
      const { page, names } = open("<p>&amp;lt;script&amp;gt;と&amp;#60;b&gt;</p>", asGiven);
      expect(page.textContent).toBe("&lt;script&gt;と&#６０;b>");
      expect([...names]).toEqual(["p"]);
    });

    it("has no script of the page", () => {
      const { window, names } = open(
        "<p>一</p><script>window.hacked = true</script><scr<script></script>ipt>window.hacked = true</scr</script>ipt>",
        asGiven,
      );
      expect((window as unknown as { hacked?: boolean }).hacked).toBeUndefined();
      expect([...names]).toEqual(["p"]);
    });
  });
});
