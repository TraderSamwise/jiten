// @vitest-environment jsdom

/**
 * Books on their way from a site into the library, through the screens that
 * list them: the real screens, parsers and database. Only the site is made up.
 */
import React, { useEffect } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Client } from "@libsql/client/web";
import { createJitenReaderBookSource } from "@/app/(tabs)/reader/book-source";
import { dropStaleUnsaved } from "@/lib/saved-books";
import { connect, createSyncServer } from "@/test/sync-server";
import { stubXhr } from "@/test/xhr-over-fetch";
import { createNativeTestDb } from "@/test/native-user-db";

const h = vi.hoisted(() => {
  (globalThis as any).__DEV__ = false;
  return {
    db: null as any,
    params: {} as Record<string, string>,
    push: vi.fn(),
    alert: vi.fn(),
    triggerSync: vi.fn(),
    /** The connection to the cloud, which is there once an account is signed in. */
    cloud: null as Client | null,
  };
});

type Box = { children?: React.ReactNode };
vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  View: ({ children }: Box) => <div>{children}</div>,
  ActivityIndicator: () => <i>busy</i>,
  SectionList: ({ sections, renderItem, ListEmptyComponent }: any) =>
    sections.length === 0
      ? ListEmptyComponent
      : sections.map((section: any) =>
          section.data.map((item: any) => <div key={item.number}>{renderItem({ item })}</div>),
        ),
}));
vi.mock("@shopify/flash-list", () => ({
  FlashList: ({ data, renderItem, keyExtractor, ListHeaderComponent }: any) => (
    <div>
      {ListHeaderComponent}
      {data?.map((item: any) => (
        <div key={keyExtractor(item)}>{renderItem({ item })}</div>
      ))}
    </div>
  ),
}));
vi.mock("@/components/ui/text", () => ({ Text: ({ children }: Box) => <span>{children}</span> }));
vi.mock("@/components/ui/input", () => ({
  Input: ({ value, onChangeText }: any) => (
    <input value={value} onChange={(event) => onChangeText(event.target.value)} />
  ),
}));
vi.mock("@/components/ui/card", () => ({
  PressableCard: ({ children, onPress, disabled }: any) => (
    <button data-testid="card" onClick={onPress} disabled={disabled}>
      {children}
    </button>
  ),
  CardTitle: ({ children }: Box) => <b>{children}</b>,
  CardDescription: ({ children }: Box) => <span>{children}</span>,
}));
vi.mock("@/components/ui/button", () => ({
  Button: ({ label, onPress }: any) => <button onClick={onPress}>{label}</button>,
}));
vi.mock("@/components/SwipeableRow", () => ({
  SwipeableRow: ({ children, actions }: any) => (
    <div>
      {children}
      {actions.map(({ label, onPress }: any) => (
        <button key={label} onClick={onPress}>
          {label}
        </button>
      ))}
    </div>
  ),
}));
vi.mock("@/lib/icons", () => ({ Download: null, RefreshCw: null, Trash2: null }));
vi.mock("@/components/GlobalErrorHandler", () => ({ notifyDbError: () => {} }));
vi.mock("@/lib/confirm", () => ({ alert: h.alert }));
vi.mock("@/db/user-provider", () => ({ useUserDb: () => h.db }));
vi.mock("@/db/sync-provider", () => ({
  useSync: () => ({ triggerSync: h.triggerSync, tursoClient: h.cloud }),
}));
const router = { push: h.push };
vi.mock("expo-router", () => ({
  useRouter: () => router,
  useLocalSearchParams: () => h.params,
  useNavigation: () => ({ isFocused: () => true, addListener: () => () => {} }),
}));
vi.mock("@/hooks/useSearchInAddress", () => ({ useSearchInAddress: () => {} }));
vi.mock("@react-navigation/native", () => ({
  useFocusEffect: (effect: () => void) => useEffect(effect, [effect]),
}));

import BrowseSyosetuScreen from "@/app/(tabs)/reader/browse-syosetu";
import NovelSyosetuScreen from "@/app/(tabs)/reader/novel-syosetu";

const SITE = "https://ncode.syosetu.com/n1/";
const page = (body: string) => `<html><body>${body}</body></html>`;
const text = (body: string) => page(`<div class="js-novel-text p-novel__text">${body}</div>`);
const contents = (count: number) =>
  page(
    Array.from(
      { length: count },
      (_, i) => `<a href="/n1/${i + 1}/" class="p-eplist__subtitle">第${i + 1}話</a>`,
    ).join("\n"),
  );

/** Answers waiting to be let through, by address. */
let held: Map<string, () => void>;
let hold: (url: string) => boolean;
let answers: (url: string) => string;
/** Whether the connection breaks for an address. */
let broken: (url: string) => boolean;

const books = () => h.db.getAllAsync("SELECT * FROM books WHERE deleted_at IS NULL");
const card = (title: string) =>
  screen.getAllByTestId("card").find((found) => found.querySelector("b")?.textContent === title)!;
const press = (title: string, label: string) =>
  fireEvent.click(
    [...card(title).parentElement!.querySelectorAll("button")].find(
      (button) => button.textContent === label,
    )!,
  );
const release = async (url: string) => {
  await waitFor(() => expect(held.has(url)).toBe(true));
  await act(async () => held.get(url)!());
};
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 20)));

async function openNovel(chapters = 12) {
  answers = (url) =>
    url === SITE ? contents(chapters) : text(`<p>${url.match(/(\d+)\/$/)![1]}番目の話。</p>`);
  const view = render(<NovelSyosetuScreen />);
  await waitFor(() => card("第1話"));
  await settle();
  return view;
}

beforeEach(() => {
  vi.clearAllMocks();
  h.db = createNativeTestDb();
  h.cloud = null;
  h.params = { ncode: "n1", title: "山", writer: "川" };
  held = new Map();
  hold = () => false;
  broken = () => false;
  stubXhr();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (hold(url)) await new Promise<void>((resolve) => held.set(url, resolve));
      if (broken(url)) throw new TypeError("Failed to fetch");
      return new Response(answers(url));
    }),
  );
});
afterEach(async () => {
  cleanup();
  await settle();
  h.db.close();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("a chapter from the list", () => {
  it("is stored whole, under its name, and opened", async () => {
    await openNovel();
    fireEvent.click(card("第2話"));
    await waitFor(() => expect(h.push).toHaveBeenCalled());
    const [book] = await books();
    expect(book).toMatchObject({
      title: "山 — 第2話",
      author: "川",
      source: "syosetu",
      source_id: "n1/2",
      raw_content: "2番目の話。",
      saved: 0,
    });
    expect(h.push).toHaveBeenCalledWith(`/reader/${book.id}`);
  });

  it("is one book when it is imported while it is opening", async () => {
    await openNovel();
    hold = (url) => url === `${SITE}2/`;
    fireEvent.click(card("第2話"));
    await waitFor(() => expect(held.size).toBe(1));
    hold = () => false;
    press("第2話", "Import");
    await waitFor(async () => expect(await books()).toHaveLength(1));
    await release(`${SITE}2/`);
    await waitFor(() => expect(h.push).toHaveBeenCalled());
    const [book, ...others] = await books();
    expect(others).toEqual([]);
    expect(book.saved).toBe(1);
    expect(h.push).toHaveBeenCalledWith(`/reader/${book.id}`);
  });

  it("opens again after the clean-up of recent books dropped it", async () => {
    await openNovel();
    for (let number = 1; number <= 11; number++) {
      fireEvent.click(card(`第${number}話`));
      await waitFor(() => expect(h.push).toHaveBeenCalledTimes(number));
      await settle();
    }
    fireEvent.click(card("第1話"));
    await waitFor(() => expect(h.push).toHaveBeenCalledTimes(12));
    const ids = (await books()).map((book: any) => `/reader/${book.id}`);
    expect(ids).toContain(h.push.mock.lastCall![0]);

    // The second went to make room for the first.
    press("第2話", "Import");
    await waitFor(async () =>
      expect(await books()).toContainEqual(
        expect.objectContaining({ source_id: "n1/2", saved: 1 }),
      ),
    );
  });

  it("keeps the place in it when it is removed and imported again", async () => {
    await openNovel();
    press("第1話", "Import");
    await waitFor(async () => expect(await books()).toHaveLength(1));
    await h.db.runAsync("UPDATE books SET char_offset = 5");
    await waitFor(() => press("第1話", "Remove"));
    await waitFor(async () => expect((await books())[0].saved).toBe(0));
    await waitFor(() => press("第1話", "Import"));
    await waitFor(async () => expect((await books())[0].saved).toBe(1));
    expect(await books()).toHaveLength(1);
    expect((await books())[0].char_offset).toBe(5);
  });

  it("does not open over the screen the user went on to", async () => {
    const { unmount } = await openNovel();
    hold = (url) => url === `${SITE}2/`;
    fireEvent.click(card("第2話"));
    await waitFor(() => expect(held.size).toBe(1));
    unmount();
    await release(`${SITE}2/`);
    await waitFor(async () => expect(await books()).toHaveLength(1));
    await settle();
    expect(h.push).not.toHaveBeenCalled();
  });

  it("opens alone when another was tapped before it", async () => {
    await openNovel();
    hold = (url) => url === `${SITE}2/`;
    fireEvent.click(card("第2話"));
    await waitFor(() => expect(held.size).toBe(1));
    fireEvent.click(card("第3話"));
    await waitFor(() => expect(h.push).toHaveBeenCalledTimes(1));
    expect(card("第2話").textContent).toContain("busy");
    await release(`${SITE}2/`);
    await waitFor(async () => expect(await books()).toHaveLength(2));
    await settle();
    expect(h.push).toHaveBeenCalledTimes(1);
  });

  it("fills a copy that came from another device without its text", async () => {
    await h.db.runAsync(
      `INSERT INTO books (id, title, source, source_id, saved, char_offset, created_at, updated_at)
       VALUES ('other', '山 — 第2話', 'syosetu', 'n1/2', 1, 3, '2026', '2026')`,
    );
    await openNovel();
    fireEvent.click(card("第2話"));
    await waitFor(() => expect(h.push).toHaveBeenCalledWith("/reader/other"));
    expect(await books()).toEqual([
      expect.objectContaining({ raw_content: "2番目の話。", saved: 1, char_offset: 3 }),
    ]);
  });

  it("fills an old recent one too, without the clean-up dropping it", async () => {
    const add = (id: string, at: string, content: string | null) =>
      h.db.runAsync(
        `INSERT INTO books (id, title, source, source_id, raw_content, saved, created_at, updated_at)
         VALUES (?, ?, 'syosetu', ?, ?, 0, ?, ?)`,
        [id, `山 — 第${id}話`, `n1/${id}`, content, at, at],
      );
    await add("2", "2026-01-01", null);
    for (let i = 0; i < 10; i++) await add(`x${i}`, "2026-02-01", "本文");
    await openNovel();
    fireEvent.click(card("第2話"));
    await waitFor(() => expect(h.push).toHaveBeenCalledWith("/reader/2"));
    expect(await books()).toContainEqual(
      expect.objectContaining({ id: "2", raw_content: "2番目の話。" }),
    );
    // Nor does the one that the library makes of old books.
    await dropStaleUnsaved(h.db, "2026-03-01");
    expect((await books()).map((book: any) => book.id)).toEqual(["2"]);
  });

  it("says when it could not be stored, or taken out of the library", async () => {
    await openNovel();
    press("第1話", "Import");
    await waitFor(async () => expect(await books()).toHaveLength(1));
    await waitFor(() => press("第1話", "Remove"));
    await waitFor(async () => expect((await books())[0].saved).toBe(0));

    vi.spyOn(console, "error").mockImplementation(() => {});
    for (const kind of ["INSERT", "UPDATE"]) {
      await h.db.runAsync(
        `CREATE TRIGGER no_${kind} BEFORE ${kind} ON books BEGIN SELECT RAISE(ABORT, 'full'); END`,
      );
    }
    press("第1話", "Import");
    await waitFor(() => expect(h.alert).toHaveBeenCalledTimes(1));
    fireEvent.click(card("第2話"));
    await waitFor(() => expect(h.alert).toHaveBeenCalledTimes(2));
    expect(h.push).not.toHaveBeenCalled();
  });
});

describe("a chapter that is not as it was when it was downloaded", () => {
  type Listed = { title: string; published?: string; revised?: string };
  const REVISED = "Revised since you downloaded it";

  /** The list as the author has it now. The text of a chapter gives its title and `edition`. */
  async function openList(chapters: Listed[], edition = "") {
    cleanup();
    h.push.mockClear();
    answers = (url) => {
      if (url !== SITE) {
        return text(
          `<p>${chapters[Number(url.match(/(\d+)\/$/)![1]) - 1].title}の話${edition}</p>`,
        );
      }
      const entry = ({ title, published = "2025/01/01 09:00", revised }: Listed, i: number) =>
        `<a href="/n1/${i + 1}/" class="p-eplist__subtitle">${title}</a>
         <div class="p-eplist__update">${published}
         ${revised ? `<span title="${revised} 改稿">（<u>改</u>）</span>` : ""}</div>`;
      return page(chapters.map(entry).join("\n"));
    };
    render(<NovelSyosetuScreen />);
    await waitFor(() => card(chapters[0].title));
    await settle();
  }
  const read = async (title: string) => {
    h.push.mockClear();
    fireEvent.click(card(title));
    await waitFor(() => expect(h.push).toHaveBeenCalledTimes(1));
    const id = h.push.mock.lastCall![0].replace("/reader/", "");
    await settle();
    return (await books()).find((book: any) => book.id === id);
  };
  /** Of the chapters 山 and 川, 川 was imported on 1 January 2026 and read up to 5. */
  async function importSecond() {
    await openList([{ title: "山" }, { title: "川" }]);
    press("川", "Import");
    await waitFor(async () => expect(await books()).toHaveLength(1));
    await settle();
    await h.db.runAsync(
      "UPDATE books SET created_at = '2026-01-01T00:00:00.000Z', char_offset = 5",
    );
    return (await books())[0];
  }

  it("opens the chapter that is tapped after one was inserted", async () => {
    const old = await importSecond();
    await openList([
      { title: "山" },
      { title: "谷", published: "2026/02/01 09:00" },
      { title: "川" },
    ]);
    expect(await read("谷")).toMatchObject({ raw_content: "谷の話", source_id: "n1/2" });
    expect(await read("川")).toMatchObject({ raw_content: "川の話", source_id: "n1/3" });
    // The old one is as it was, and a second tap downloads nothing more.
    await read("谷");
    expect(await books()).toHaveLength(3);
    expect(await books()).toContainEqual(old);
  });

  it("tells chapters of the same title apart by the time one was inserted", async () => {
    await openList([{ title: "序" }, { title: "無題" }]);
    await read("無題");
    await h.db.runAsync("UPDATE books SET created_at = '2026-01-01T00:00:00.000Z'");
    await openList(
      [{ title: "新", published: "2026/01/01 09:01" }, { title: "無題" }, { title: "跋" }],
      "二",
    );
    expect(await read("無題")).toMatchObject({ raw_content: "無題の話二" });
    expect(await books()).toHaveLength(2);
  });

  it("does not take a copy for another when chapters come after it, or the novel is renamed", async () => {
    const old = await importSecond();
    h.params = { ...h.params, title: "山と海" };
    await openList([
      { title: "山" },
      { title: "川" },
      { title: "海", published: "2026/02/01 09:00" },
    ]);
    expect(await read("川")).toEqual(old);
    expect(screen.queryByText(REVISED)).toBeNull();
  });

  it("does not put the text in the row of another chapter", async () => {
    await h.db.runAsync(
      `INSERT INTO books (id, title, source, source_id, saved, created_at, updated_at)
       VALUES ('other', '山 — 川', 'syosetu', 'n1/2', 1, '2026', '2026')`,
    );
    await openList([{ title: "山" }, { title: "谷" }, { title: "川" }]);
    expect((await read("谷")).id).not.toBe("other");
    expect(await books()).toContainEqual(
      expect.objectContaining({ id: "other", raw_content: null }),
    );
  });

  it("is marked when it was revised, and downloaded again only when asked", async () => {
    const old = await importSecond();
    await openList([{ title: "山" }, { title: "川", revised: "2026/02/01 09:00" }], "改");
    expect(card("川").textContent).toContain(REVISED);
    expect(card("山").textContent).not.toContain(REVISED);
    expect(await read("川")).toEqual(old);

    await h.db.runAsync("UPDATE books SET last_read_at = '2026-01-02T00:00:00.000Z'");
    old.last_read_at = "2026-01-02T00:00:00.000Z";
    press("川", "Download again");
    await waitFor(async () => expect(await books()).toHaveLength(2));
    await waitFor(() => expect(card("川").textContent).not.toContain(REVISED));
    await settle();
    expect(h.push).toHaveBeenCalledTimes(1);
    expect(await books()).toContainEqual(old);
    expect(await read("川")).toMatchObject({ raw_content: "川の話改", saved: 1, char_offset: 0 });
    expect(await books()).toHaveLength(2);
  });

  it("does not make room for itself among the recent books by dropping its older copy", async () => {
    const old = await importSecond();
    await h.db.runAsync("UPDATE books SET saved = 0");
    for (let i = 0; i < 9; i++) {
      await h.db.runAsync(
        `INSERT INTO books (id, title, raw_content, saved, created_at, updated_at)
         VALUES (?, '本', '本文', 0, '2026-01-05', '2026')`,
        [`x${i}`],
      );
    }
    await openList([{ title: "山" }, { title: "川", revised: "2026/02/01 09:00" }]);
    press("川", "Download again");
    await waitFor(async () => expect(await books()).toHaveLength(11));
    await settle();
    expect(await books()).toContainEqual({ ...old, saved: 0 });
  });

  it("is not dropped as the oldest of the recent books when the clock is slow", async () => {
    for (let i = 0; i < 10; i++) {
      await h.db.runAsync(
        `INSERT INTO books (id, title, raw_content, saved, created_at, updated_at)
         VALUES (?, '本', '本文', 0, '2099-01-01', '2099')`,
        [`x${i}`],
      );
    }
    await openList([{ title: "山" }]);
    expect(await read("山")).toMatchObject({ raw_content: "山の話" });
  });

  it("is the copy that was stored with entities in its title", async () => {
    const old = await importSecond();
    await h.db.runAsync("UPDATE books SET title = '山 — 川&amp;&lt;海&gt;'");
    await openList([{ title: "山" }, { title: "川&amp;&lt;海&gt;" }]);
    expect((await read("川&<海>")).id).toBe(old.id);
    expect(await books()).toHaveLength(1);
  });

  describe("that a sync brought without its text", () => {
    const JANUARY = "2026-01-01T00:00:00.000Z";
    let server: ReturnType<typeof createSyncServer>;
    let offline: boolean;
    let asked: number;
    beforeEach(async () => {
      server = createSyncServer();
      server.exec("CREATE TABLE books (id TEXT PRIMARY KEY, raw_content TEXT)");
      server.exec("INSERT INTO books VALUES ('other', '川の話、前の版')");
      offline = false;
      asked = 0;
      h.cloud = connect(server, () => (asked++, offline));
      await h.db.runAsync(
        `INSERT INTO books (id, title, source, source_id, saved, char_offset, created_at, updated_at)
         VALUES ('other', '山 — 川', 'syosetu', 'n1/2', 1, 3, ?, ?)`,
        [JANUARY, JANUARY],
      );
      vi.spyOn(console, "warn").mockImplementation(() => {});
    });
    afterEach(() => {
      vi.useRealTimers();
      server.close();
    });
    const list = [{ title: "山" }, { title: "川" }];
    const revised = [{ title: "山" }, { title: "川", revised: "2026/02/01 09:00" }];
    const isSiteAsked = () => vi.mocked(fetch).mock.calls.some(([url]) => url === `${SITE}2/`);
    /** The cloud answers when what this returns is called. */
    function holdCloud() {
      let answer = () => {};
      const { execute } = h.cloud!;
      const held = new Promise<void>((resolve) => (answer = resolve));
      h.cloud!.execute = (async (statement: string) => {
        await held;
        return execute(statement);
      }) as Client["execute"];
      return () => act(async () => answer());
    }

    it("gets the one the cloud has, to which the place in it belongs", async () => {
      await openList(list, "、今の版");
      expect(await read("川")).toMatchObject({
        id: "other",
        raw_content: "川の話、前の版",
        char_offset: 3,
        saved: 1,
        updated_at: JANUARY,
      });
      expect(await books()).toHaveLength(1);
      expect(isSiteAsked()).toBe(false);
      await read("川");
      expect(asked).toBe(1);
    });

    it("gets the site's if the cloud has none", async () => {
      server.exec("UPDATE books SET raw_content = NULL");
      await openList(list);
      expect(await read("川")).toMatchObject({ id: "other", raw_content: "川の話" });
    });

    it("gets the site's at once if there is no connection to the cloud", async () => {
      offline = true;
      await openList(list);
      const from = Date.now();
      expect(await read("川")).toMatchObject({ id: "other", raw_content: "川の話" });
      expect(Date.now() - from).toBeLessThan(5_000);
      expect(asked).toBe(1);
    });

    it("gets the site's after ten seconds if the cloud is silent, and keeps it", async () => {
      await openList(list);
      const answer = holdCloud();
      vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout"] });
      fireEvent.click(card("川"));
      await waitFor(() => expect(card("川").textContent).toContain("busy"));
      await act(() => vi.advanceTimersByTimeAsync(8_000));
      expect(isSiteAsked()).toBe(false);
      await act(() => vi.advanceTimersByTimeAsync(2_000));
      await waitFor(() => expect(h.push).toHaveBeenCalledWith("/reader/other"));
      await answer();
      await settle();
      expect(await books()).toEqual([
        expect.objectContaining({ id: "other", raw_content: "川の話" }),
      ]);
    });

    it("keeps the one that a sync brings while the cloud is asked", async () => {
      await openList(list);
      const answer = holdCloud();
      fireEvent.click(card("川"));
      await waitFor(() => expect(card("川").textContent).toContain("busy"));
      await h.db.runAsync("UPDATE books SET raw_content = 'from the sync'");
      await answer();
      await waitFor(() => expect(h.push).toHaveBeenCalledWith("/reader/other"));
      expect(await books()).toEqual([
        expect.objectContaining({ raw_content: "from the sync", created_at: JANUARY }),
      ]);
      expect(isSiteAsked()).toBe(false);
    });

    it("does not open over the screen the user went on to", async () => {
      await openList(list);
      const answer = holdCloud();
      fireEvent.click(card("川"));
      await waitFor(() => expect(card("川").textContent).toContain("busy"));
      cleanup();
      await answer();
      await waitFor(async () =>
        expect((await books())[0]).toMatchObject({ raw_content: "川の話、前の版" }),
      );
      await settle();
      expect(h.push).not.toHaveBeenCalled();
    });

    it.each([1, 0])("is marked if it was revised since, with saved = %s", async (saved) => {
      await h.db.runAsync("UPDATE books SET saved = ?", [saved]);
      await openList(revised, "、今の版");
      expect(await read("川")).toMatchObject({ raw_content: "川の話、前の版", saved });
      await waitFor(() => expect(card("川").textContent).toContain(REVISED));
      press("川", "Download again");
      await waitFor(async () => expect(await books()).toHaveLength(2));
      expect(await read("川")).toMatchObject({ raw_content: "川の話、今の版" });
    });

    it("is marked if it was revised after the list was loaded", async () => {
      await h.db.runAsync("UPDATE books SET saved = 0");
      await openList(list);
      press("川", "Import");
      await waitFor(async () =>
        expect(await books()).toEqual([
          expect.objectContaining({ raw_content: "川の話、前の版", saved: 1, created_at: JANUARY }),
        ]),
      );
      cleanup();
      await openList(revised);
      await waitFor(() => expect(card("川").textContent).toContain(REVISED));
    });

    it.each([list, revised])("outlasts the clean-up once it is opened (%#)", async (...shown) => {
      await h.db.runAsync("UPDATE books SET saved = 0");
      await openList(shown);
      await read("川");
      await createJitenReaderBookSource(h.db, () => {}).markOpened!("other");
      await dropStaleUnsaved(h.db, "2026-03-01");
      expect(await books()).toHaveLength(1);
      await dropStaleUnsaved(h.db, "2999-01-01");
      expect(await books()).toHaveLength(0);
    });

    it("outlasts ten newer recent books once it is opened", async () => {
      await h.db.runAsync("UPDATE books SET saved = 0");
      for (let i = 0; i < 10; i++)
        await h.db.runAsync(
          `INSERT INTO books (id, title, source, source_id, raw_content, saved, created_at, updated_at)
           VALUES (?, '海', 'syosetu', ?, '本文', 0, '2026-02-01', '2026-02-01')`,
          [`x${i}`, `n2/${i}`],
        );
      await openList(list);
      await read("川");
      await createJitenReaderBookSource(h.db, () => {}).markOpened!("other");
      await read("山");
      const kept = (await books()).map((book: any) => book.id);
      expect(kept).toHaveLength(10);
      expect(kept).toContain("other");
    });

    it("is of the copy with the text of today, then of the last one read", async () => {
      const add = async (id: string, createdAt: string, readAt: string | null) => {
        await h.db.runAsync(
          `INSERT INTO books (id, title, source, source_id, saved, last_read_at, created_at, updated_at)
           VALUES (?, '山 — 川', 'syosetu', 'n1/2', 1, ?, ?, ?)`,
          [id, readAt, createdAt, createdAt],
        );
        server.exec(`INSERT INTO books VALUES ('${id}', '${id}')`);
      };
      await add("read", JANUARY, "2026-03-02");
      await openList(revised);
      expect(await read("川")).toMatchObject({ raw_content: "read" });
      cleanup();
      await h.db.runAsync("UPDATE books SET raw_content = NULL");
      await add("today", "2026-03-01", null);
      await openList(revised);
      expect(await read("川")).toMatchObject({ raw_content: "today" });
    });

    it("is the one a sync brought if the cloud then fails to answer", async () => {
      await openList(list);
      const answer = holdCloud();
      fireEvent.click(card("川"));
      await waitFor(() => expect(card("川").textContent).toContain("busy"));
      await h.db.runAsync("UPDATE books SET raw_content = 'from the sync'");
      offline = true;
      await answer();
      await waitFor(() => expect(h.push).toHaveBeenCalledWith("/reader/other"));
      expect(isSiteAsked()).toBe(false);
    });

    it("is not of another book that had its number", async () => {
      await h.db.runAsync("UPDATE books SET title = '山 — 海'");
      await openList(list);
      expect(await read("川")).toMatchObject({ raw_content: "川の話" });
      expect(asked).toBe(0);
    });

    it("is put in the library if it is imported", async () => {
      await h.db.runAsync("UPDATE books SET saved = 0");
      await openList(list);
      press("川", "Import");
      await waitFor(async () =>
        expect(await books()).toEqual([
          expect.objectContaining({ id: "other", raw_content: "川の話、前の版", saved: 1 }),
        ]),
      );
    });

    it("does not ask the cloud for a chapter that is new here", async () => {
      await openList(list);
      await read("山");
      expect(asked).toBe(0);
    });
  });

  it("is offered again when the author revises it once more", async () => {
    await importSecond();
    await openList([{ title: "山" }, { title: "川", revised: "2026/02/01 09:00" }]);
    press("川", "Download again");
    await waitFor(async () => expect(await books()).toHaveLength(2));
    await settle();
    // Also while the clock of the device is behind the site.
    await openList([{ title: "山" }, { title: "川", revised: "2099/01/01 09:00" }]);
    press("川", "Download again");
    await waitFor(async () => expect(await books()).toHaveLength(3));
    await waitFor(() => expect(card("川").textContent).not.toContain(REVISED));
    expect(h.alert).not.toHaveBeenCalled();
  });

  it("is one more book when it is asked for twice", async () => {
    await importSecond();
    await openList([{ title: "山" }, { title: "川", revised: "2026/02/01 09:00" }]);
    hold = (url) => url === `${SITE}2/`;
    press("川", "Download again");
    await waitFor(() => expect(held.size).toBe(1));
    hold = () => false;
    press("川", "Download again");
    await waitFor(async () => expect(await books()).toHaveLength(2));
    await release(`${SITE}2/`);
    await settle();
    expect(await books()).toHaveLength(2);
  });
});

describe("when the site cannot be reached", () => {
  const tryAgain = () => fireEvent.click(screen.getByText("Try again"));

  it("the chapters can be asked for again", async () => {
    broken = () => true;
    answers = () => contents(2);
    render(<NovelSyosetuScreen />);
    await waitFor(() => screen.getByText(/^Failed to load chapters. The connection .* was lost/));
    tryAgain();
    await waitFor(() => screen.getByText(/^Failed to load chapters/));
    broken = () => false;
    tryAgain();
    await waitFor(() => card("第1話"));
    expect(screen.queryByText("Try again")).toBeNull();
  });

  it("a search can be made again, and does not list what another found", async () => {
    answers = (url) => JSON.stringify([{ allcount: 1 }, { ncode: "n1", title: url.slice(-1) }]);
    h.params = {};
    render(<BrowseSyosetuScreen />);
    const type = (value: string) =>
      fireEvent.change(screen.getByRole("textbox"), { target: { value } });
    type("馬");
    await waitFor(() => expect(screen.getAllByTestId("card")).toHaveLength(1));
    broken = () => true;
    type("鹿");
    await waitFor(() => screen.getByText(/^Search failed. The connection to the site was lost/));
    expect(screen.queryAllByTestId("card")).toEqual([]);
    broken = () => false;
    tryAgain();
    await waitFor(() => expect(screen.getAllByTestId("card")).toHaveLength(1));
    expect(screen.queryByText("Try again")).toBeNull();
  });

  it("an earlier search for the same words does not undo the last", async () => {
    const word = (url: string) => new URL(url).searchParams.get("word")!;
    answers = (url) => JSON.stringify([{ allcount: 1 }, { ncode: "n1", title: word(url) }]);
    h.params = {};
    render(<BrowseSyosetuScreen />);
    const type = (value: string) =>
      fireEvent.change(screen.getByRole("textbox"), { target: { value } });
    let first = true;
    hold = (url) => word(url) === "山" && first;
    broken = hold;
    type("山");
    await waitFor(() => expect(held.size).toBe(1));
    const breakOff = held.get([...held.keys()][0])!;
    first = false;
    type("山田");
    await waitFor(() => expect(card("山田")).toBeTruthy());
    type("山");
    await waitFor(() => expect(card("山")).toBeTruthy());
    first = true;
    await act(async () => breakOff());
    await settle();
    expect(card("山")).toBeTruthy();
    expect(screen.queryByText("Try again")).toBeNull();
  });

  it("the app on a phone says nothing of the website", async () => {
    vi.mocked(fetch).mockResolvedValue(new Response(null, { status: 403 }));
    h.params = {};
    render(<BrowseSyosetuScreen />);
    expect(screen.queryByText(/website/)).toBeNull();
    h.params = { ncode: "n1", title: "山", writer: "川" };
    render(<NovelSyosetuScreen />);
    await waitFor(() => screen.getByText(/Failed to fetch ToC page 1: 403$/));
  });

  it("a chapter can be tapped again", async () => {
    await openNovel();
    broken = () => true;
    fireEvent.click(card("第2話"));
    await waitFor(() =>
      expect(h.alert).toHaveBeenCalledWith(
        "Download failed",
        "The connection to the site was lost. Please try again.",
      ),
    );
    await waitFor(() => expect(card("第2話").textContent).not.toContain("busy"));
    broken = () => false;
    fireEvent.click(card("第2話"));
    await waitFor(() => expect(h.push).toHaveBeenCalled());
    expect(await books()).toHaveLength(1);
  });
});

it("a story in one part is stored under its own name", async () => {
  answers = () =>
    text("<p>猫の話。</p>").replace("<body>", '<body><h1 class="p-novel__title">山</h1>');
  render(<NovelSyosetuScreen />);
  fireEvent.click(await waitFor(() => card("山")));
  await waitFor(() => expect(h.push).toHaveBeenCalled());
  expect(await books()).toEqual([
    expect.objectContaining({ title: "山", raw_content: "猫の話。" }),
  ]);
});

it("a slow answer to an earlier search does not replace the results of the last", async () => {
  const query = (url: string) => new URL(url).searchParams.get("word")!;
  answers = (url) => JSON.stringify([{ allcount: 1 }, { ncode: query(url), title: query(url) }]);
  hold = (url) => query(url) === "犬";
  h.params = {};
  render(<BrowseSyosetuScreen />);
  const type = (value: string) =>
    fireEvent.change(screen.getByRole("textbox"), { target: { value } });
  type("犬");
  await waitFor(() => expect(held.size).toBe(1));
  type("猫");
  await waitFor(() => card("猫"));
  await release([...held.keys()][0]);
  await settle();
  expect(card("猫")).toBeTruthy();
  expect(card("犬")).toBeUndefined();
});
