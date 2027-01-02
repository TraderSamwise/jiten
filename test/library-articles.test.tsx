// @vitest-environment jsdom

/** The articles in the library, on each platform: the real screen, cards and database. */
import React, { useEffect } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createStore, Provider } from "jotai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createNativeTestDb } from "@/test/native-user-db";

const h = vi.hoisted(() => ({
  alert: vi.fn(),
  db: null as any,
  os: "web",
  push: vi.fn(),
  openURL: vi.fn(),
  sync: { triggerSync: vi.fn(), isDirty: false, syncStatus: "disabled", lastSyncAt: "" },
}));

type Box = { children?: React.ReactNode };
vi.mock("react-native", () => ({
  Platform: {
    get OS() {
      return h.os;
    },
  },
  View: ({ children }: Box) => <div>{children}</div>,
  Pressable: ({ children, onPress }: any) => <button onClick={onPress}>{children}</button>,
  Image: () => null,
  ActivityIndicator: () => null,
  RefreshControl: () => null,
  SectionList: ({ sections, renderItem, renderSectionHeader, ListEmptyComponent }: any) => {
    // As the real one, for which a section without anything in it is something.
    if (sections.length === 0) return ListEmptyComponent;
    return sections.map((section: any) => (
      <section key={section.title}>
        {renderSectionHeader({ section })}
        {section.data.map((item: any) => (
          <div key={item.id} data-testid={item.id}>
            {renderItem({ item })}
          </div>
        ))}
      </section>
    ));
  },
  Linking: { openURL: h.openURL },
  useWindowDimensions: () => ({ width: 400, height: 800 }),
}));
vi.mock("expo-document-picker", () => ({}));
vi.mock("expo-router", () => ({ useRouter: () => ({ push: h.push }) }));
vi.mock("@react-navigation/native", () => ({
  useFocusEffect: (effect: () => void) => useEffect(effect, [effect]),
}));
vi.mock("@/components/ui/text", () => ({ Text: ({ children }: Box) => <span>{children}</span> }));
vi.mock("@/components/ui/button", () => ({ Button: ({ label }: any) => <i>{label}</i> }));
vi.mock("@/components/ProgressBar", () => ({ ProgressBar: () => null }));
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
vi.mock("@/components/SyncChoiceModal", () => ({ SyncChoiceModal: () => null }));
vi.mock("@/components/GlobalErrorHandler", () => ({ notifyDbError: () => {} }));
vi.mock("@/lib/icons", () => ({ Trash2: null, ExternalLink: null, Bookmark: null }));
vi.mock("@/lib/confirm", () => ({ alert: h.alert, confirm: async () => true }));
vi.mock("@/lib/seed-default-lists", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  seedDefaultBookIfNeeded: async () => {},
}));
vi.mock("@/db/user-provider", () => ({ useUserDb: () => h.db }));
vi.mock("@/db/sync-provider", () => ({ useSync: () => h.sync }));

import LibraryScreen from "@/app/(tabs)/reader/index";
import { REMOVED_BOOK_KEY } from "@/db/sync-helpers";
import { useFlagsStore } from "@/stores/flags";

const add = (id: string, source: string, saved = 1) => {
  const now = new Date().toISOString();
  return h.db.runAsync(
    `INSERT INTO books (id, title, source, source_url, raw_content, saved, created_at, updated_at)
     VALUES (?, ?, ?, ?, '本文', ?, ?, ?)`,
    [id, `題 ${id}`, source, source === "article" ? "https://example.com/" : null, saved, now, now],
  );
};
const library = (store = createStore()) => (
  <Provider store={store}>
    <LibraryScreen />
  </Provider>
);
const tap = (id: string, label: string) =>
  fireEvent.click(
    [...screen.getByTestId(id).querySelectorAll("button")].find((button) =>
      button.textContent!.includes(label),
    )!,
  );

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "log").mockImplementation(() => {});
  h.db = createNativeTestDb();
  h.sync = { ...h.sync, lastSyncAt: "" };
});
afterEach(() => {
  cleanup();
  h.db.close();
  vi.restoreAllMocks();
});

describe.each(["web", "android", "ios"])("on %s", (os) => {
  beforeEach(() => {
    h.os = os;
  });

  it("opens, saves and deletes an article", async () => {
    await add("book", "import");
    await add("shared", "article", 0);
    render(library());
    fireEvent.click(await screen.findByText("Articles"));
    expect(screen.queryByTestId("book")).toBeNull();

    tap("shared", "題 shared");
    expect(h.push).toHaveBeenCalledWith("/reader/shared");
    tap("shared", "Open");
    expect(h.openURL).toHaveBeenCalledWith("https://example.com/");

    tap("shared", "Save");
    const row = () => h.db.getFirstAsync("SELECT saved, deleted_at FROM books WHERE id = 'shared'");
    await waitFor(async () => expect(await row()).toMatchObject({ saved: 1 }));
    tap("shared", "Delete");
    await waitFor(async () => expect((await row()).deleted_at).not.toBeNull());
    await waitFor(() => expect(screen.queryByTestId("shared")).toBeNull());
    expect(h.sync.triggerSync).toHaveBeenCalledTimes(2);
  });

  it("keeps recent ones however old, and says how many and how one is kept for good", async () => {
    for (const [id, source] of [
      ["book", "aozora"],
      ["shared", "article"],
    ])
      await add(id, source, 0);
    await h.db.runAsync(
      `UPDATE books SET char_offset = 1, created_at = '2026-01-01T00:00:00.000Z',
         last_read_at = '2026-01-02T00:00:00.000Z'`,
    );
    render(library());
    await screen.findByTestId("book");
    expect(
      screen.getByText(/^The ten last used are kept\. To keep one for good, .*Save to library/),
    ).toBeTruthy();
    fireEvent.click(screen.getByText("Articles"));
    await screen.findByTestId("shared");
    expect(await h.db.getAllAsync("SELECT id, char_offset FROM books ORDER BY id")).toEqual([
      { id: "book", char_offset: 1 },
      { id: "shared", char_offset: 1 },
    ]);
  });

  describe("with thirteen that a sync has brought from another library", () => {
    const ids = async () =>
      (await h.db.getAllAsync("SELECT id FROM books ORDER BY id")).map((row: any) => row.id);
    const TEN_LAST = ["b10", ...Array.from({ length: 9 }, (_, i) => `b${14 + i}`)];
    const openLibrary = async () => {
      render(library());
      await screen.findByTestId("b10");
    };
    beforeEach(async () => {
      for (let i = 10; i < 23; i++) {
        await add(`b${i}`, "aozora", 0);
        await h.db.runAsync("UPDATE books SET created_at = ?, updated_at = ? WHERE id = ?", [
          `2026-01-${i}T00:00:00.000Z`,
          `2026-01-${i}T00:00:00.000Z`,
          `b${i}`,
        ]);
        await h.db.runAsync("INSERT INTO sync_meta (key, value) VALUES (?, '1')", [
          `${REMOVED_BOOK_KEY}b${i}`,
        ]);
      }
      await h.db.runAsync("UPDATE books SET last_read_at = '2026-02-01' WHERE id = 'b10'");
      await h.db.runAsync(
        "INSERT INTO sync_meta (key, value) VALUES ('last_pushed_at', '2026-03-01')",
      );
    });

    it("keeps the ten last used of them", async () => {
      await openLibrary();
      expect(screen.queryByTestId("b11")).toBeNull();
      expect(await ids()).toEqual(TEN_LAST);
    });

    it("keeps a preview of its own, though all of them are newer", async () => {
      await add("own", "aozora", 0);
      await h.db.runAsync(
        "UPDATE books SET created_at = '2025-12-01', updated_at = '2025-12-01' WHERE id = 'own'",
      );
      await openLibrary();
      expect(await ids()).toEqual([...TEN_LAST, "own"]);
    });

    it("keeps one that was taken out just now, though it was last read long ago", async () => {
      await h.db.runAsync("UPDATE books SET updated_at = '2026-02-20' WHERE id = 'b11'");
      await openLibrary();
      expect(await ids()).toEqual(["b10", "b11", ...TEN_LAST.slice(2)]);
    });
  });

  it("shows an article that a sync brings", async () => {
    await add("book", "import");
    const store = createStore();
    const view = render(library(store));
    await screen.findByTestId("book");
    await add("synced", "article");
    h.sync = { ...h.sync, lastSyncAt: "2026-12-28" };
    view.rerender(library(store));
    fireEvent.click(await screen.findByText("Articles"));
    expect(screen.getByTestId("synced")).toBeTruthy();
  });
});

describe.each(["web", "android"])("without articles on %s", (os) => {
  beforeEach(() => {
    h.os = os;
  });

  it("has only the books, also after the last article is deleted", async () => {
    await add("book", "import");
    await add("last", "article");
    render(library());
    fireEvent.click(await screen.findByText("Articles"));
    tap("last", "Delete");
    await screen.findByTestId("book");
    expect(screen.queryByText("Articles")).toBeNull();
    expect(screen.getByText("Import .txt")).toBeTruthy();
  });
});

it("reads no text to show the books", async () => {
  h.os = "web";
  await add("book", "import");
  let read = "";
  const { getAllAsync } = h.db;
  h.db.getAllAsync = async (...args: unknown[]) => {
    const rows = await getAllAsync(...args);
    read += JSON.stringify(rows);
    return rows;
  };
  render(library());
  expect((await screen.findByTestId("book")).textContent).toContain("題 book");
  expect(read).toContain("題 book");
  expect(read).not.toContain("本文");
});

it("keeps the switch on an iPhone that has no articles", async () => {
  h.os = "ios";
  render(library());
  // Nobody knows yet whether there are books.
  expect(screen.queryByText(/No books yet/)).toBeNull();
  fireEvent.click(await screen.findByText("Articles"));
  expect(screen.getByText(/No articles yet/)).toBeTruthy();
});

it("offers Syosetu only with its flag, and keeps a saved novel without it", async () => {
  await add("novel", "syosetu");
  render(library());
  await screen.findByTestId("novel");
  expect(document.body.textContent).not.toMatch(/syosetu/i);
  tap("novel", "題 novel");
  expect(h.push).toHaveBeenCalledWith("/reader/novel");
  act(() => useFlagsStore.setState({ account: ["syosetu"] }));
  expect(screen.getAllByText(/syosetu/i)).toHaveLength(2);
  act(() => useFlagsStore.setState({ account: [] }));
  expect(screen.queryByText(/syosetu/i)).toBeNull();
});

it.each([
  ["Delete", "Book not deleted"],
  ["Save", "Book not saved"],
])("says so if the database refuses to %s a book, which stays as it was", async (label, title) => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  await add("a", "import", 0);
  render(library());
  await waitFor(() => screen.getByTestId("a"));
  await h.db.runAsync(
    "CREATE TRIGGER full BEFORE UPDATE ON books BEGIN SELECT RAISE(ABORT, 'full'); END",
  );
  tap("a", label);
  await waitFor(() => expect(h.alert).toHaveBeenCalledExactlyOnceWith(title, expect.any(String)));
  expect(screen.getByTestId("a").textContent).toContain("Save");
});
