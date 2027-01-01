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
}));

vi.mock("expo-share-extension", () => ({ openHostApp: h.openHostApp, close: () => {} }));
vi.mock("react-native", () => ({
  View: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  Text: ({ children }: { children?: React.ReactNode }) => <span>{children}</span>,
  ScrollView: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  ActivityIndicator: () => null,
  StyleSheet: { create: (styles: unknown) => styles },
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

import ShareExtension from "@/ShareExtension";
import ImportArticleScreen from "@/app/import-article";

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

/** Share it, open the link as expo-router does, and agree if the app asks. */
async function share(preprocessingResults: unknown) {
  render(<ShareExtension {...({ preprocessingResults } as any)} />);
  h.params = arrive(h.openHostApp.mock.lastCall![0]);
  render(<ImportArticleScreen />);
  const isOver = () => h.replace.mock.calls.length + h.dispatch.mock.calls.length > 0;
  await waitFor(() => expect(isOver() || !!screen.queryByText("Import")).toBe(true));
  if (!isOver()) await importIt();
  await waitFor(() => expect(isOver()).toBe(true));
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

  it("says when a very long article was cut, and cuts it between characters", async () => {
    const book = await share({ title: "長い", content: "猫" + "𠮟".repeat(100_000) });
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
