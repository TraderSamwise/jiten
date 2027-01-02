// @vitest-environment jsdom

/**
 * An article on its way from the page it is on to the database: the script that
 * runs in the page, the link that opens the app, and the screen that stores it.
 */
import { readFileSync } from "node:fs";
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { JSDOM } from "jsdom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { extractExpoPathFromURL } from "expo-router/build/fork/extractPathFromURL";
import { parseQueryParams } from "expo-router/build/fork/getStateFromPath-forks";
import { createNativeTestDb } from "@/test/native-user-db";

const h = vi.hoisted(() => ({
  db: null as any,
  params: {} as Record<string, string>,
  openHostApp: vi.fn(),
  replace: vi.fn(),
  dispatch: vi.fn(),
  alert: vi.fn(),
  confirm: vi.fn(),
  /** By address. What is not here never comes. */
  pages: {} as Record<
    string,
    {
      url?: string;
      html?: string;
      /** What it has after `loadsFor`, or after a while if that is not given. */
      laterHtml?: string;
      /** In milliseconds. */
      loadsFor?: number;
      /** What does, if it does not load at once: its text, a script at its end, or a picture. */
      hangs?: "text" | "script" | "picture" | "text written anew";
      sends?: string[];
      /** Right after it was read. */
      breaks?: boolean;
      onSight?: (webView: any) => void;
    }
  >,
  webViews: [] as any[],
  /** The folder that the app and the extension have in common, or null if iOS gives none. */
  shared: new Map() as Map<string, string> | null,
}));

vi.mock("expo-file-system", () => {
  const GROUP = "file:///group/";
  class Entry {
    uri: string;
    constructor(...parts: (string | Entry)[]) {
      this.uri = parts.map((part) => (typeof part === "string" ? part : part.uri)).join("/");
    }
    get name() {
      return this.uri.split("/").pop()!;
    }
  }
  class File extends Entry {
    create() {
      if (h.shared!.has(this.uri)) throw new Error("There is such a file");
      h.shared!.set(this.uri, "");
    }
    write(text: string) {
      h.shared!.set(this.uri, text);
    }
    delete() {
      if (!h.shared!.delete(this.uri)) throw new Error("There is no such file");
    }
    async text() {
      const text = h.shared!.get(this.uri);
      if (text === undefined) throw new Error("There is no such file");
      return text;
    }
  }
  class Directory extends Entry {
    create() {}
    list() {
      return [...h.shared!.keys()].map((uri) => new File(uri));
    }
  }
  const containers = () => (h.shared ? { "group.tokyo.jiten.mobile": new Directory(GROUP) } : {});
  return {
    File,
    Directory,
    Paths: {
      get appleSharedContainers() {
        return containers();
      },
    },
  };
});
vi.mock("expo-share-extension", () => ({ openHostApp: h.openHostApp, close: () => {} }));
vi.mock("react-native", () => ({
  View: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  Text: ({ children }: { children?: React.ReactNode }) => <span>{children}</span>,
  ScrollView: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  ActivityIndicator: () => null,
  StyleSheet: { create: (styles: unknown) => styles, absoluteFill: {} },
  Platform: { OS: "ios" },
}));
vi.mock("@/components/GlobalErrorHandler", () => ({ notifyDbError: () => {} }));
vi.mock("@/components/ui/text", () => ({ Text: () => null }));
vi.mock("@/components/ui/button", () => ({
  Button: ({ label, onPress }: { label: string; onPress: () => void }) => (
    <button onClick={onPress}>{label}</button>
  ),
}));
vi.mock("@/lib/confirm", () => ({ alert: h.alert, confirm: h.confirm }));
vi.mock("@/db/user-provider", () => ({ useUserDb: () => h.db }));
vi.mock("expo-router", () => ({
  useLocalSearchParams: () => h.params,
  useRouter: () => ({ replace: h.replace }),
}));
vi.mock("@react-navigation/native", () => ({
  useNavigation: () => ({ dispatch: h.dispatch }),
  CommonActions: { reset: (state: unknown) => state },
}));

/** The web: what stands at an address. What does not come is up to `onSight`. */
vi.mock("react-native-webview", () => ({
  WebView: React.forwardRef((given: any, ref) => {
    h.webViews.push(given);
    const window = React.useRef<any>(null);
    React.useImperativeHandle(ref, () => ({
      injectJavaScript: (script: string) => window.current?.eval(script),
    }));
    React.useEffect(() => {
      const page = h.pages[given.source.uri];
      if (!page) return;
      if (page.onSight) return page.onSight(given);
      const { url = given.source.uri, html, laterHtml, loadsFor = 0, sends = [], breaks } = page;
      const dom = new JSDOM(html, { url, runScripts: "outside-only", pretendToBeVisual: true });
      const { document } = dom.window;
      window.current = dom.window;
      const say = (data: string, from = url) =>
        given.onMessage({ nativeEvent: { data, url: from } });
      (dom.window as any).ReactNativeWebView = {
        postMessage(data: string) {
          say(data);
          if (breaks) given.onContentProcessDidTerminate();
        },
      };
      const { hangs = "picture" } = page;
      let state: DocumentReadyState =
        loadsFor === 0 ? "complete" : hangs.startsWith("text") ? "loading" : "interactive";
      let isParsed = loadsFor === 0 || hangs === "picture" || hangs === "text written anew";
      Object.defineProperty(dom.window.performance, "timing", {
        value: {
          get domContentLoadedEventStart() {
            return isParsed ? 1 : 0;
          },
        },
      });
      Object.defineProperty(document, "readyState", { get: () => state });
      // As for a page that changes its address by itself while it is loading.
      given.onLoad();
      for (const message of sends) say(message, "https://ads.example/");
      const timer = setTimeout(() => {
        if (laterHtml) document.body.innerHTML = laterHtml;
        if (!loadsFor) return;
        state = "complete";
        isParsed = true;
        given.onLoad();
      }, loadsFor || 1500);
      return () => {
        clearTimeout(timer);
        dom.window.close();
      };
    }, []);
    return null;
  }),
}));
vi.mock("@/components/PageReader", () => import("@/components/PageReader.native"));

import ShareExtension from "@/ShareExtension";
import ImportArticleScreen from "@/app/import-article";
import { clearOldArticles } from "@/lib/share-extension/article-file";
import { articleLink } from "@/lib/share-extension/article-link";

// These two files leave it to the build to import React for their JSX.
vi.stubGlobal("React", React);

const LONG =
  "段落は十分に長くなければ、記事の本文として認められません、だから何度も同じことを書きます。".repeat(
    5,
  );
const URL_OF_PAGE = "https://example.com/a?b=1&c=%E7%8C%AB";

/** What the script gives for a page, as built for the extension. */
function readPage(body: string, title = "題") {
  const { window } = new JSDOM(
    `<html><head><title>${title}</title></head><body>${body}</body></html>`,
    { url: URL_OF_PAGE, runScripts: "outside-only" },
  );
  window.eval(readFileSync("lib/share-extension/preprocessing.js", "utf8"));
  let results: any;
  (window as any).ExtensionPreprocessingJS.run({
    completionFunction: (found: unknown) => (results = found),
  });
  return results;
}

/** What a screen gets of the parameters of a link, by the code of the extension and of expo-router. */
function arrive(path: string): Record<string, string> {
  // openHostApp() in ShareExtensionViewController.swift: URLComponents encodes each value once more.
  const [route, query] = path.split(/\?(.*)/s);
  const items = query.split("&").map((item) => item.split(/=(.*)/s));
  const link = `jiten:///${route}?${items.map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join("&")}`;
  const params = parseQueryParams(extractExpoPathFromURL([], link), { name: "import-article" }, {});
  // useLocalSearchParams()
  return Object.fromEntries(
    Object.entries(params as Record<string, string>).map(([name, value]) => {
      try {
        return [name, decodeURIComponent(value)];
      } catch {
        return [name, value];
      }
    }),
  );
}

const press = async (name: string) => fireEvent.click(await screen.findByRole("button", { name }));
const importIt = () => press("Import");

/** Share it, and open the link as expo-router does. */
const share = (preprocessingResults: unknown) => shareAs({ preprocessingResults });
async function shareAs(shared: { preprocessingResults?: unknown; url?: string; text?: string }) {
  render(<ShareExtension {...(shared as any)} />);
  h.params = arrive(h.openHostApp.mock.lastCall![0]);
  render(<ImportArticleScreen />);
  await waitFor(() =>
    expect(h.replace.mock.calls.length + h.dispatch.mock.calls.length).toBeGreaterThan(0),
  );
  return h.db.getFirstAsync("SELECT * FROM books");
}

it("takes the first of each parameter that a link repeats", async () => {
  h.params = { title: ["題", "x"], content: [LONG, "x"], url: [URL_OF_PAGE, "x"] } as any;
  render(<ImportArticleScreen />);
  await importIt();
  await waitFor(() => expect(h.dispatch).toHaveBeenCalledOnce());
  expect(await h.db.getFirstAsync("SELECT * FROM books")).toMatchObject({ title: "題" });
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  h.db = createNativeTestDb();
  h.shared = new Map();
  h.pages = {};
  h.webViews = [];
});
afterEach(() => {
  cleanup();
  h.db.close();
  vi.restoreAllMocks();
});

describe("sharing an article", () => {
  it("keeps its lines apart and its readings with their words", async () => {
    const book = await share(
      readPage(
        `<article><p>一。${LONG}</p><p>二。${LONG}<br>三。</p>` +
          `<p><ruby>日本<rt>にほん</rt></ruby>の<ruby title="a>b">猫<rp>(</rp><rt>ねこ</rt><rp>)</rp></ruby>。${LONG}</p>` +
          "<script>var hidden = 1;</script></article>",
      ),
    );
    expect(book.raw_content.split(/\n+/)).toEqual([
      `一。${LONG}`,
      `二。${LONG}`,
      "三。",
      `｜日本《にほん》の｜猫《ねこ》。${LONG}`,
    ]);
  });

  it("breaks a line where the page shows a line break, and only there", async () => {
    const book = await share(
      readPage(
        `<article><p>一。${LONG}\n続き。</p><div style="white-space: pre-wrap">二。${LONG}\n三。</div>` +
          `<pre>四。${LONG}\n五。</pre></article>`,
      ),
    );
    expect(book.raw_content.split(/\n+/)).toEqual([
      `一。${LONG}続き。`,
      `二。${LONG}`,
      "三。",
      `四。${LONG}`,
      "五。",
    ]);
  });

  it("breaks the lines of a very long text too", () => {
    const { content } = readPage(`<article><pre>${"一行。\n".repeat(50_000)}</pre></article>`);
    expect(content.match(/一行。\n/g)).toHaveLength(49_999);
  }, 20_000);

  it("brings every character of a link, as builds up to 27 send it", async () => {
    const text = "100%、50%20、%E7%8C%AB、a+b & c=d #x ?y 𠮟る <b>太字</b> \"'_5F\n\n二行目";
    h.params = arrive(articleLink({ title: text, content: text, url: URL_OF_PAGE }));
    render(<ImportArticleScreen />);
    await importIt();
    await waitFor(() => expect(h.dispatch).toHaveBeenCalledOnce());
    const book = await h.db.getFirstAsync("SELECT * FROM books");
    expect(book).toMatchObject({ title: text, raw_content: text, source_url: URL_OF_PAGE });
  });

  it("brings every character of the text, title and address", async () => {
    const text = "100%、50%20、%E7%8C%AB、a+b & c=d #x ?y 𠮟る <b>太字</b> \"'_5F\n\n二行目";
    const page = { title: text, content: text, byline: text, url: URL_OF_PAGE };
    const book = await share(page);
    expect(book).toMatchObject({ title: text, raw_content: text, author: text });
    expect(book.source_url).toBe(URL_OF_PAGE);

    const only = "検索 q=%E7%8C%AB%20";
    await h.db.runAsync("DELETE FROM books");
    vi.clearAllMocks();
    expect((await share({ title: only, content: only })).raw_content).toBe(only);
  });

  it("brings a very long article whole", async () => {
    const content = "猫" + "𠮟".repeat(200_000);
    expect((await share({ title: "長い", content })).raw_content).toBe(content);
    expect(h.openHostApp.mock.lastCall![0].length).toBeLessThan(60);
    expect(h.alert).not.toHaveBeenCalled();
  });

  it("opens the same article if the app starts afresh and gets the link again", async () => {
    await share({ title: "題", content: "本文" });
    cleanup();
    h.dispatch.mockClear();
    render(<ImportArticleScreen />);
    await waitFor(() => expect(h.dispatch).toHaveBeenCalledOnce());
    expect(await h.db.getAllAsync("SELECT id FROM books")).toHaveLength(1);
    expect(h.alert).not.toHaveBeenCalled();
  });

  it("leaves no article in the folder for longer than a day", async () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(1_800_000_000_000);
    h.shared!.set("file:///group//articles/other.txt", "");
    await share({ title: "一", content: "一" });
    now.mockReturnValue(1_800_000_000_000 + 23 * 60 * 60_000);
    await share({ title: "二", content: "二" });
    expect(h.shared!.size).toBe(2);
    now.mockReturnValue(1_800_000_000_000 + 25 * 60 * 60_000);
    await share({ title: "三", content: "三" });
    expect([...h.shared!.values()].map((text) => JSON.parse(text).title)).toEqual(["二", "三"]);
  });

  it("leads to the library without a word if the app gets the link again long after", async () => {
    await share({ title: "題", content: "本文" });
    cleanup();
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 25 * 60 * 60_000);
    clearOldArticles();
    expect(h.shared!.size).toBe(0);
    render(<ImportArticleScreen />);
    await waitFor(() => expect(h.replace).toHaveBeenCalledWith("/reader"));
    expect(h.alert).not.toHaveBeenCalled();
    expect(await h.db.getAllAsync("SELECT id FROM books")).toHaveLength(1);
  });

  it.each([`${Date.now().toString(36)}-def`, "../articles/abc-def", "", "a/b"])(
    "stores nothing for a link that names a file which is not there: %j",
    async (file) => {
      h.params = { file, title: "題", content: file ? "本文" : "" };
      render(<ImportArticleScreen />);
      await waitFor(() => expect(h.replace).toHaveBeenCalledWith("/reader"));
      expect(h.alert).toHaveBeenCalledOnce();
      expect(await h.db.getFirstAsync("SELECT id FROM books")).toBeNull();
    },
  );

  it("is asked about if iOS gives no folder in common, and stored once the user agrees", async () => {
    h.shared = null;
    render(
      <ShareExtension {...({ preprocessingResults: { title: "題", content: "本文" } } as any)} />,
    );
    h.params = arrive(h.openHostApp.mock.lastCall![0]);
    render(<ImportArticleScreen />);
    await screen.findByText("Import");
    expect(await h.db.getFirstAsync("SELECT id FROM books")).toBeNull();
    await importIt();
    await waitFor(() => expect(h.dispatch).toHaveBeenCalledOnce());
    expect(await h.db.getFirstAsync("SELECT * FROM books")).toMatchObject({ raw_content: "本文" });
  });

  it("says when a very long article was cut for a link, and cuts it between characters", async () => {
    h.params = arrive(articleLink({ title: "長い", content: "猫" + "𠮟".repeat(100_000) }));
    render(<ImportArticleScreen />);
    await importIt();
    await waitFor(() => expect(h.dispatch).toHaveBeenCalledOnce());
    const book = await h.db.getFirstAsync("SELECT * FROM books");
    expect(book.raw_content).toBe("猫" + "𠮟".repeat(99_999));
    expect(h.alert).toHaveBeenCalledWith("Article cut short", expect.any(String));
  });

  it("takes what the extension of an older build sends", async () => {
    h.params = { title: "題", content: "本文", url: "https://example.com/" };
    render(<ImportArticleScreen />);
    await importIt();
    await waitFor(() => expect(h.dispatch).toHaveBeenCalled());
    expect(await h.db.getFirstAsync("SELECT title, raw_content FROM books")).toEqual({
      title: "題",
      raw_content: "本文",
    });
  });

  it("opens an article whose address is none", async () => {
    h.params = arrive(articleLink({ title: "題", content: "本文", url: 1 as any }));
    render(<ImportArticleScreen />);
    await importIt();
    await waitFor(() => expect(h.dispatch).toHaveBeenCalledOnce());
    expect(await h.db.getFirstAsync("SELECT * FROM books")).toMatchObject({ source_url: "" });
  });

  it.each(["_7B_22title_22_3A_22", "null", "1"])(
    "says when it is not whole: %s",
    async (article) => {
      h.params = { article };
      render(<ImportArticleScreen />);
      await waitFor(() => expect(h.replace).toHaveBeenCalled());
      expect(h.alert).toHaveBeenCalledWith("Article not saved", expect.any(String));
    },
  );

  it("stores nothing for a page with no text, and says so", async () => {
    expect(await share(readPage("<div></div>"))).toBeNull();
    expect(h.alert).toHaveBeenCalledWith("Nothing to read", expect.any(String));
  });

  describe("by its link alone, as from an app that is not Safari", () => {
    const body = (text: string) => `<nav>メニュー</nav><article><h1>猫の話</h1>${text}</article>`;
    const ARTICLE = `<title>猫の話</title>${body(`<p>一。${LONG}</p><p>二。${LONG.repeat(2)}</p>`)}`;
    const AT = "https://example.com/neko";
    const books = () => h.db.getAllAsync("SELECT * FROM books");
    /** Shares it, and opens the page that imports. */
    function open(shared: { url?: string; text?: string }) {
      render(<ShareExtension {...(shared as any)} />);
      h.params = arrive(h.openHostApp.mock.lastCall![0]);
      return render(<ImportArticleScreen />);
    }
    const isStored = (timeout = 1000) =>
      waitFor(() => expect(h.dispatch).toHaveBeenCalledOnce(), { timeout });
    const isRefused = async (timeout = 1000) => {
      await waitFor(() => expect(h.replace).toHaveBeenCalledWith("/reader"), { timeout });
      expect(h.alert.mock.calls).toEqual([["Page not opened", expect.stringMatching(/Safari/)]]);
      expect(await books()).toEqual([]);
    };

    it.each([
      ["a link", { url: AT, text: "猫の話" }],
      ["a text that is an address", { text: ` ${AT}\n` }],
      ["a title and an address", { text: `猫の話 ${AT}` }],
      ["a title, and an address in the next line", { text: `猫の話\n${AT}` }],
      ["a title and an address with a blank line between", { text: `猫の話\n\n${AT}` }],
      ["a title in brackets, and no space", { text: `【猫の話】${AT}` }],
      ["plain http, which iOS does not load", { url: "http://example.com/neko" }],
      ["an address without slashes, which would end the app", { url: "https:example.com/neko" }],
    ])("opens the page and stores its article: %s", async (_, shared) => {
      h.pages[AT] = { url: "https://www.example.com/a/neko", html: ARTICLE };
      const book = await shareAs(shared);
      expect(book).toMatchObject({
        title: "猫の話",
        source: "article",
        source_url: "https://www.example.com/a/neko",
      });
      expect(book.raw_content).toContain(`一。${LONG}`);
      expect(book.raw_content).not.toContain("メニュー");
      expect(h.alert).not.toHaveBeenCalled();
    });

    it("tries the address if Safari found no text", async () => {
      h.pages[AT] = { html: ARTICLE };
      const book = await shareAs({ preprocessingResults: { title: "", content: "" }, url: AT });
      expect(book).toMatchObject({ title: "猫の話" });
    });

    it("waits until the page is whole, also if that says before that it has loaded", async () => {
      const rest = `<p>三。${LONG}</p>`;
      const first = `<p>一。${LONG.repeat(3)}</p>`;
      h.pages[AT] = { html: body(first), loadsFor: 800, laterHtml: body(first + rest) };
      open({ url: AT });
      await isStored(3000);
      expect((await books())[0].raw_content).toContain("三。");
    });

    it("takes a short article once it stays as it is", async () => {
      h.pages[AT] = { html: body(`<p>${LONG}</p>`) };
      open({ url: AT });
      await isStored(2500);
    });

    it("waits for a page that gets its text late", async () => {
      h.pages[AT] = { html: "<title>題</title>", laterHtml: ARTICLE };
      open({ url: AT });
      await isStored(8000);
      expect((await books())[0].raw_content).toContain(LONG);
    });

    it("does not listen to what the page or its frames say by themselves", async () => {
      const sends = [
        "ready",
        "1",
        "null",
        '{"type":"ready"}',
        '{"content":1}',
        '{"content":"偽"}',
        '{"mark":"x","best":{"content":"偽"}}',
      ];
      h.pages[AT] = { html: ARTICLE, sends, loadsFor: 300 };
      open({ url: AT });
      await isStored();
      const [book] = await books();
      expect(book).toMatchObject({ title: "猫の話", source_url: AT });
    });

    it.each(["onError", "onHttpError", "onContentProcessDidTerminate", "onRenderProcessGone"])(
      "says so if the page does not come (%s), once",
      async (event) => {
        h.pages[AT] = { onSight: (webView) => (webView[event](), webView.onError()) };
        open({ url: AT });
        await isRefused();
      },
    );

    it.each([
      ["never comes", undefined],
      ["has no text", { html: "<div></div>" }],
    ])("gives up on a page that %s", async (_, page) => {
      if (page) h.pages[AT] = page;
      vi.useFakeTimers({ shouldAdvanceTime: true });
      open({ url: AT });
      await waitFor(() => expect(h.webViews).not.toHaveLength(0));
      await act(async () => void (await vi.advanceTimersByTimeAsync(31_000)));
      vi.useRealTimers();
      await isRefused();
    });

    it("keeps what was read if the page breaks right after that", async () => {
      h.pages[AT] = { html: ARTICLE, breaks: true };
      expect(await shareAs({ url: AT })).toMatchObject({ title: "猫の話" });
      expect(h.alert).not.toHaveBeenCalled();
    });

    it("does not read it anew if the app starts afresh and gets the link again", async () => {
      h.pages[AT] = { html: ARTICLE };
      await shareAs({ url: AT });
      cleanup();
      h.dispatch.mockClear();
      h.pages[AT] = { html: ARTICLE.replace("一。", "3分前。") };
      render(<ImportArticleScreen />);
      await isStored();
      expect(await books()).toHaveLength(1);
      expect(h.webViews).toHaveLength(1);
    });

    it("says that it is not saved if another is shared while it is read", async () => {
      const { rerender } = open({ url: AT });
      await waitFor(() => expect(h.webViews).toHaveLength(1));
      h.pages["https://b.jp/"] = { html: ARTICLE };
      render(<ShareExtension {...({ url: "https://b.jp/" } as any)} />);
      h.params = arrive(h.openHostApp.mock.lastCall![0]);
      rerender(<ImportArticleScreen />);
      await isStored();
      expect(h.alert.mock.calls).toEqual([
        ["Not saved", expect.stringMatching(/^example\.com was not saved yet/)],
      ]);
      expect((await books()).map((book: any) => book.source_url)).toEqual(["https://b.jp/"]);
    });

    it("says so too if a text waits for the library as another is shared", async () => {
      const { db } = h;
      h.db = null;
      const { rerender } = open({ text: "一つ目" });
      await act(async () => {});
      render(<ShareExtension {...({ text: "二つ目" } as any)} />);
      h.params = arrive(h.openHostApp.mock.lastCall![0]);
      rerender(<ImportArticleScreen />);
      await waitFor(() => expect(h.alert).toHaveBeenCalledOnce());
      expect(h.alert).toHaveBeenCalledWith("Not saved", expect.stringMatching(/^"一つ目" was not/));
      h.db = db;
      rerender(<ImportArticleScreen />);
      await isStored();
      expect((await books()).map((book: any) => book.title)).toEqual(["二つ目"]);
    });

    const PAGE = { title: "猫の話", content: LONG, url: AT };
    it.each([
      ["a page of Safari", { preprocessingResults: PAGE }, { preprocessingResults: PAGE }],
      ["a text", { text: "文" }, { text: "文" }],
      ["a link, and then its page", { url: AT }, { preprocessingResults: PAGE }],
    ])("says nothing if %s is shared once more while it waits", async (_, first, again) => {
      const { db } = h;
      h.db = null;
      const { rerender } = open(first as any);
      await act(async () => {});
      render(<ShareExtension {...(again as any)} />);
      h.params = arrive(h.openHostApp.mock.lastCall![0]);
      rerender(<ImportArticleScreen />);
      await act(async () => {});
      h.db = db;
      rerender(<ImportArticleScreen />);
      await isStored();
      expect(h.alert).not.toHaveBeenCalled();
      expect(await books()).toHaveLength(1);
    });

    const end = "https://www.example.com/a/neko";
    it.each([
      ["from Safari", { preprocessingResults: { ...PAGE, url: end } }],
      ["by the same link", { url: AT }],
    ])("knows a page again that its link led on to, shared %s", async (_, again) => {
      const { db } = h;
      h.db = null;
      h.pages[AT] = { url: end, html: ARTICLE };
      const { rerender } = open({ url: AT });
      await waitFor(() => expect([...h.shared!.values()][0]).toContain(end));
      render(<ShareExtension {...(again as any)} />);
      h.params = arrive(h.openHostApp.mock.lastCall![0]);
      rerender(<ImportArticleScreen />);
      await act(async () => {});
      h.db = db;
      rerender(<ImportArticleScreen />);
      await isStored();
      expect(h.alert).not.toHaveBeenCalled();
    });

    it("tells of the first too if the second did not arrive", async () => {
      const { rerender } = open({ url: AT });
      await waitFor(() => expect(h.webViews).toHaveLength(1));
      h.params = { file: `${Date.now().toString(36)}-abc` };
      rerender(<ImportArticleScreen />);
      await waitFor(() => expect(h.replace).toHaveBeenCalled());
      expect(h.alert.mock.calls.map(([title]) => title)).toEqual([
        "Not saved",
        "Article not saved",
      ]);
    });

    it("says nothing if the same link is only shared once more", async () => {
      const { rerender } = open({ url: AT });
      await waitFor(() => expect(h.webViews).toHaveLength(1));
      h.pages[AT] = { html: ARTICLE };
      render(<ShareExtension {...({ url: AT } as any)} />);
      h.params = arrive(h.openHostApp.mock.lastCall![0]);
      rerender(<ImportArticleScreen />);
      await isStored();
      expect(h.alert).not.toHaveBeenCalled();
      expect(await books()).toHaveLength(1);
    });

    it("says nothing of an article that was stored before", async () => {
      h.pages[AT] = { html: ARTICLE };
      const { rerender } = open({ url: AT });
      await isStored();
      render(<ShareExtension {...({ text: "文" } as any)} />);
      h.params = arrive(h.openHostApp.mock.lastCall![0]);
      rerender(<ImportArticleScreen />);
      await waitFor(() => expect(h.dispatch).toHaveBeenCalledTimes(2));
      expect(h.alert).not.toHaveBeenCalled();
    });

    describe("with something that hangs", () => {
      const at = async (ms: number) =>
        act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
      async function openHanging(
        html: string,
        hangs: "text" | "script" | "picture" | "text written anew",
        loadsFor = 1_000_000,
      ) {
        h.pages[AT] = { html, laterHtml: ARTICLE, loadsFor, hangs };
        vi.useFakeTimers({ shouldAdvanceTime: true });
        open({ url: AT });
        await waitFor(() => expect(h.webViews).not.toHaveLength(0));
      }

      it("takes a long text that is there after ten seconds", async () => {
        await openHanging(ARTICLE, "picture");
        await at(9_000);
        expect(h.dispatch).not.toHaveBeenCalled();
        await at(3_000);
        vi.useRealTimers();
        await isStored();
        expect(h.alert).not.toHaveBeenCalled();
      });

      it("gives a short one more time, as it can be what a page shows while it waits", async () => {
        await openHanging(body(`<p>${LONG}</p>`), "picture", 17_000);
        await at(16_000);
        expect(h.dispatch).not.toHaveBeenCalled();
        await at(4_000);
        vi.useRealTimers();
        await isStored();
        expect((await books())[0].raw_content).toContain("二。");
      });

      it("takes a short one in the end", async () => {
        await openHanging(body(`<p>${LONG}</p>`), "picture");
        await at(23_000);
        vi.useRealTimers();
        await isStored();
      });

      it.each(["text", "script", "text written anew"] as const)(
        "never takes what is there for the whole while a %s is still coming",
        async (hangs) => {
          await openHanging(body(`<p>似た記事。${LONG.repeat(4)}</p>`), hangs);
          await at(12_000);
          // What was read is kept first, in its own time. The limit would come before that is seen.
          await act(async () => void (await new Promise((resolve) => setImmediate(resolve))));
          expect([...h.shared!.values()].join()).not.toContain("似た記事");
          await at(19_000);
          vi.useRealTimers();
          await isRefused();
        },
      );

      it("waits for the script that writes the article", async () => {
        await openHanging(body(`<p>似た記事。${LONG.repeat(4)}</p>`), "script", 22_000);
        await at(24_000);
        vi.useRealTimers();
        await isStored();
        expect((await books())[0].raw_content).not.toContain("似た記事");
      });
    });

    it("lets the page do nothing but load", async () => {
      h.pages[AT] = { html: ARTICLE };
      await shareAs({ url: AT });
      const [given] = h.webViews;
      const may = (url: string) => given.onShouldStartLoadWithRequest({ url, isTopFrame: false });
      expect(["https://a.jp/", "http://a.jp/", "about:srcdoc"].map(may)).toEqual([
        true,
        true,
        true,
      ]);
      const refused = [
        "itms-apps://x",
        "jiten://settings",
        "tel:1",
        "file:///etc",
        "http://[::1]/",
      ];
      expect(refused.map(may)).toEqual(refused.map(() => false));
      expect(given).toMatchObject({
        // Else the WebView asks iOS to open what is not on its list, before it asks here.
        originWhitelist: ["*"],
        incognito: true,
        mediaCapturePermissionGrantType: "deny",
      });
    });

    it("gives up at once on a page that leads to a device nearby", async () => {
      h.pages[AT] = { html: ARTICLE, loadsFor: 1_000_000 };
      open({ url: AT });
      await waitFor(() => expect(h.webViews).not.toHaveLength(0));
      const ask = { url: "http://192.168.1.1/", isTopFrame: true };
      let may = true;
      act(() => void (may = h.webViews[0].onShouldStartLoadWithRequest(ask)));
      expect(may).toBe(false);
      await isRefused();
    });

    it("keeps the beginning of a title that is far too long", async () => {
      h.pages[AT] = { html: ARTICLE.replace("猫の話", "猫".repeat(1_000)) };
      expect((await shareAs({ url: AT })).title).toBe("猫".repeat(300));
    });

    it.each(["page", "text"])("keeps the beginning of a %s that is far too long", async (what) => {
      const text = "猫".repeat(1_999_999) + "😀終わり";
      h.pages[AT] = { html: `<title>猫</title><article><p>${text}</p></article>` };
      const book = await shareAs(what === "page" ? { url: AT } : { text });
      expect(book.raw_content).toBe("猫".repeat(1_999_999));
      expect(h.alert).toHaveBeenCalledWith("Article cut short", expect.any(String));
    });

    it("opens no page for a link of another app or a website", async () => {
      for (const params of [
        { url: AT },
        arrive(articleLink({ other: { url: AT } })),
        arrive(articleLink({ other: { text: AT } })),
      ]) {
        vi.clearAllMocks();
        h.params = params;
        render(<ImportArticleScreen />);
        await waitFor(() => expect(h.replace).toHaveBeenCalledWith("/reader"));
        cleanup();
      }
      expect(h.webViews).toEqual([]);
    });
  });

  describe("that is a text", () => {
    function leave(json: string) {
      const file = `${Date.now().toString(36)}-abc`;
      h.shared!.set(`file:///group//articles/${file}.json`, json);
      return file;
    }

    it.each([
      [`吾輩は猫である。\n${LONG}\nhttps://example.com/`, "吾輩は猫である。"],
      ["https://example.com/neko、面白い話だった。", "https://example.com/neko、面白い話だった。"],
      ["見て：https://example.com/ これ", "見て：https://example.com/ これ"],
      [`${"あ".repeat(39)}😀😀`, `${"あ".repeat(39)}😀`],
      ["ログイン\nして、読んだ。", "ログイン"],
    ])("stores it as it is, with its first line for a title: %j", async (text, title) => {
      expect(await shareAs({ text })).toMatchObject({
        title,
        raw_content: text,
        source: "article",
        source_url: "",
      });
      expect(h.webViews).toEqual([]);
      expect(h.alert).not.toHaveBeenCalled();
      expect(h.confirm).not.toHaveBeenCalled();
    });

    it("is cut for a link if iOS gives no folder in common, and that is said", async () => {
      h.shared = null;
      render(<ShareExtension {...({ text: "𠮟".repeat(200_000) } as any)} />);
      h.params = arrive(h.openHostApp.mock.lastCall![0]);
      render(<ImportArticleScreen />);
      await importIt();
      await waitFor(() => expect(h.dispatch).toHaveBeenCalledOnce());
      const book = await h.db.getFirstAsync("SELECT * FROM books");
      expect(book.raw_content).toBe("𠮟".repeat(100_000));
      expect(h.alert).toHaveBeenCalledWith("Article cut short", expect.any(String));
    });

    it("says so if there was nothing at all", async () => {
      expect(await shareAs({})).toBeNull();
      expect(h.alert).toHaveBeenCalledWith("Nothing to read", expect.stringMatching(/you shared/));
    });

    it.each([
      ["28", () => ({ file: leave("{}") })],
      ["27", () => arrive(articleLink({}))],
    ])("says what helps if the share button of build %s left nothing of it", async (_, params) => {
      h.params = params();
      render(<ImportArticleScreen />);
      await waitFor(() => expect(h.replace).toHaveBeenCalledWith("/reader"));
      expect(h.alert.mock.calls).toEqual([
        ["Nothing to read", expect.stringMatching(/only takes web pages from Safari/)],
      ]);
    });
  });

  describe("that is a sign-in page", () => {
    // As a site shows it when the article behind it needs an account.
    const signIn = () =>
      readPage(
        `<main><h1>ログイン</h1><form><label>メールアドレス <input type="email"></label>
         <label>パスワード <input type="password"></label><button>ログイン</button></form>
         <p><a href="/reset">パスワードを忘れた方はこちら</a></p></main>`,
        "ログイン | 文芸サイト",
      );

    it("asks first, and stores nothing if the user agrees", async () => {
      h.confirm.mockResolvedValue(false);
      expect(await share(signIn())).toBeNull();
      expect(h.confirm).toHaveBeenCalledOnce();
      expect(h.replace).toHaveBeenCalledWith("/reader");
    });

    it("stores it if the user wants it all the same", async () => {
      h.confirm.mockResolvedValue(true);
      expect(await share(signIn())).toMatchObject({ title: "ログイン | 文芸サイト" });
      expect(h.confirm).toHaveBeenCalledOnce();
    });

    // expo-router keeps the screen and changes its parameters.
    it.each([true, false])(
      "takes the article shared while it still asks, then hears %s",
      async (answer) => {
        let hear!: (yes: boolean) => void;
        h.confirm.mockReturnValue(new Promise((resolve) => (hear = resolve)));
        const titles = async () =>
          (await h.db.getAllAsync("SELECT title FROM books ORDER BY title")).map(
            (book: { title: string }) => book.title,
          );
        h.params = { title: "ログイン | 新聞", content: "ログイン" };
        const { rerender } = render(<ImportArticleScreen />);
        await importIt();
        await waitFor(() => expect(h.confirm).toHaveBeenCalledOnce());

        h.params = { title: "本物の記事", content: LONG };
        rerender(<ImportArticleScreen />);
        await importIt();
        await waitFor(() => expect(h.dispatch).toHaveBeenCalledOnce());
        expect(await titles()).toEqual(["本物の記事"]);

        await act(async () => hear(answer));
        await waitFor(async () => expect(await titles()).toHaveLength(answer ? 2 : 1));
        // The article is open by now.
        expect(h.dispatch).toHaveBeenCalledOnce();
        expect(h.replace).not.toHaveBeenCalled();
      },
    );

    it.each([
      "会員ログイン",
      "新規登録・ログイン",
      "ログイン・会員登録 - 書店",
      "ログイン：新聞デジタル",
      "Sign in · GitLab",
      "LinkedIn Login, Sign in | LinkedIn",
    ])("knows it by the title %s", async (title) => {
      h.confirm.mockResolvedValue(false);
      expect(await share({ title, content: "メールアドレス" })).toBeNull();
      expect(h.confirm).toHaveBeenCalledOnce();
    });
  });

  it.each([
    ["a link to sign in", `<p><a href="/login">ログイン</a></p><p>${LONG}</p>`, "猫の話 | 新聞"],
    ["signing in as its subject", `<p>${LONG.repeat(3)}</p>`, "ログイン - 百科事典"],
    ...[
      "ログインできない不具合について",
      "ログイン、新規登録ができない不具合について",
      "同僚のメールにログイン、個人情報を盗み見た疑いで男を逮捕",
      "Can't sign in | Help",
    ].map((title) => [`few words, and the title ${title}`, "<p>短い記事。</p>", title]),
  ])("does not ask about an article with %s", async (_what, body, title) => {
    expect(await share(readPage(`<article>${body}</article>`, title))).toMatchObject({ title });
    expect(h.confirm).not.toHaveBeenCalled();
  });

  it("says when the article could not be stored", async () => {
    await h.db.runAsync(
      "CREATE TRIGGER full BEFORE INSERT ON books BEGIN SELECT RAISE(ABORT, 'disk full'); END",
    );
    expect(await share({ title: "題", content: "本文" })).toBeNull();
    expect(h.alert).toHaveBeenCalledWith("Article not saved", expect.any(String));
  });
});
