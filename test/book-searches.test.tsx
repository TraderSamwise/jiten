// @vitest-environment jsdom

/** What the two search screens say about what they found. Only the sites are made up. */
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Box = { children?: React.ReactNode };
const h = vi.hoisted(() => {
  (globalThis as any).__DEV__ = false;
  return {
    searchBooks: vi.fn(),
    searchNovels: vi.fn(),
    useSearchInAddress: vi.fn(),
    announce: vi.fn(),
  };
});
vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  View: ({ children }: Box) => <div>{children}</div>,
  ActivityIndicator: () => null,
  useWindowDimensions: () => ({ width: 400, height: 800 }),
}));
vi.mock("@shopify/flash-list", () => ({
  FlashList: (list: any) => (
    <div>
      {list.ListHeaderComponent}
      {!list.data?.length
        ? list.ListEmptyComponent
        : list.data.map((item: any) => (
            <div key={list.keyExtractor(item)}>{list.renderItem({ item })}</div>
          ))}
      {list.ListFooterComponent}
    </div>
  ),
}));
vi.mock("@/components/ui/text", () => ({ Text: ({ children }: Box) => <p>{children}</p> }));
vi.mock("@/components/ui/input", () => ({
  Input: ({ value, onChangeText }: any) => (
    <input value={value} onChange={(event) => onChangeText(event.target.value)} />
  ),
}));
vi.mock("@/components/ui/button", () => ({ Button: () => null }));
vi.mock("@/components/ui/card", () => ({
  PressableCard: ({ children }: Box) => <div data-testid="card">{children}</div>,
  CardTitle: ({ children }: Box) => <b>{children}</b>,
  CardDescription: ({ children }: Box) => <span>{children}</span>,
}));
vi.mock("@/components/SwipeableRow", () => ({
  SwipeableRow: ({ children }: Box) => <div>{children}</div>,
}));
vi.mock("@/lib/icons", () => ({ Download: null, Trash2: null }));
vi.mock("@/hooks/useDownloadedBooks", () => {
  const books = { copies: new Map(), downloading: new Set(), lookUp: () => {} };
  return { useDownloadedBooks: () => books };
});
vi.mock("expo-router", () => {
  const router = { push: () => {} };
  return {
    useRouter: () => router,
    useLocalSearchParams: () => ({}),
    useNavigation: () => ({ isFocused: () => true, addListener: () => () => {} }),
  };
});
vi.mock("@/lib/announce", () => ({ announce: h.announce }));
vi.mock("@/hooks/useSearchInAddress", () => ({ useSearchInAddress: h.useSearchInAddress }));
vi.mock("@/lib/aozora-api", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  searchBooks: h.searchBooks,
}));
vi.mock("@/lib/syosetu-api", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  searchNovels: h.searchNovels,
}));

import BrowseAozoraScreen from "@/app/(tabs)/reader/browse";
import BrowseSyosetuScreen from "@/app/(tabs)/reader/browse-syosetu";

const search = (query: string) =>
  fireEvent.change(screen.getByRole("textbox"), { target: { value: query } });
const novel = (i: number) => ({ ncode: `n${i}`, title: `山${i}`, writer: "川", totalChapters: 1 });
const book = (bookId: number) => ({ bookId, title: `山${bookId}`, authors: [], xhtmlUrl: null });

beforeEach(() => {
  h.searchBooks.mockResolvedValue([]);
  h.searchNovels.mockResolvedValue({ novels: [], total: 0 });
});
afterEach(cleanup);

describe.each([
  ["Aozora", BrowseAozoraScreen, h.searchBooks, /Search Aozora Bunko/],
  ["Syosetu", BrowseSyosetuScreen, h.searchNovels, /Search Syosetu/],
])("the search of %s", (_name, Screen, asked, hint) => {
  it("searches for the words of a link that comes later", async () => {
    render(<Screen />);
    act(() => h.useSearchInAddress.mock.lastCall![1]("空"));
    await waitFor(() => expect(asked).toHaveBeenCalledWith("空"));
  });

  it("says that nothing was found, and gives its hint only before a search", async () => {
    render(<Screen />);
    expect(screen.getByText(hint)).toBeTruthy();
    search("空");
    await waitFor(() => expect(screen.getByText('Nothing was found for "空".')).toBeTruthy());
    expect(h.useSearchInAddress).toHaveBeenLastCalledWith("空", expect.any(Function));
    expect(screen.queryByText(hint)).toBeNull();

    search("");
    await waitFor(() => expect(screen.getByText(hint)).toBeTruthy());
    expect(screen.queryByText(/Nothing was found/)).toBeNull();
  });

  it("says to search in Japanese if somebody did not", async () => {
    render(<Screen />);
    search("cat");
    await waitFor(() =>
      expect(
        screen.getByText(/^Nothing was found for "cat"\. .*in Japanese, such as 猫\.$/),
      ).toBeTruthy(),
    );
    await waitFor(() =>
      expect(h.announce).toHaveBeenLastCalledWith(
        expect.stringMatching(/^No results\. .*search in Japanese/),
      ),
    );
  });

  it("does not say so of a search that failed", async () => {
    asked.mockRejectedValue(new Error("offline"));
    render(<Screen />);
    search("海");
    await waitFor(() => expect(screen.getByText(/Search failed/)).toBeTruthy());
    expect(screen.queryByText(/Nothing was found/)).toBeNull();
    expect(screen.queryByText(hint)).toBeNull();
  });
});

it("lists every book that Aozora has", async () => {
  h.searchBooks.mockResolvedValue(Array.from({ length: 300 }, (_, i) => book(i)));
  render(<BrowseAozoraScreen />);
  search("山");
  await waitFor(() => expect(screen.getAllByTestId("card")).toHaveLength(300));
});

it("says when Syosetu has more novels than are listed, and only then", async () => {
  const novels = [novel(1), novel(2)];
  h.searchNovels.mockResolvedValue({ novels, total: 42 });
  render(<BrowseSyosetuScreen />);
  search("山");
  await waitFor(() => expect(screen.getByText(/the 2 best rated of 42 novels/)).toBeTruthy());
  h.searchNovels.mockResolvedValue({ novels, total: 2 });
  search("山 川");
  await waitFor(() => expect(screen.queryByText(/best rated of/)).toBeNull());
  expect(screen.getAllByTestId("card")).toHaveLength(2);
});
