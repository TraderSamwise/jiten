// @vitest-environment jsdom

/** Without the share extension, an article that comes by a link is shown first, and stored once the user agrees. */
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createNativeTestDb } from "@/test/native-user-db";

const h = vi.hoisted(() => ({
  db: null as any,
  platform: { OS: "web" },
  params: {} as Record<string, string>,
  replace: vi.fn(),
  dispatch: vi.fn(),
  alert: vi.fn(),
  confirm: vi.fn(),
}));

vi.mock("react-native", () => {
  const Box = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>;
  return { View: Box, ScrollView: Box, ActivityIndicator: () => null, Platform: h.platform };
});
vi.mock("@/components/ui/text", () => ({
  Text: ({ children, role }: { children?: React.ReactNode; role?: string }) => (
    <span role={role}>{children}</span>
  ),
}));
vi.mock("@/components/ui/announced-text", () => ({
  AnnouncedText: ({ children }: { children?: React.ReactNode }) => <p>{children}</p>,
}));
vi.mock("@/components/ui/button", () => ({
  Button: ({ label, onPress }: { label: string; onPress: () => void }) => (
    <button onClick={onPress}>{label}</button>
  ),
}));
vi.mock("@/components/GlobalErrorHandler", () => ({ notifyDbError: () => {} }));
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

import ImportArticleScreen from "@/app/import-article";

vi.stubGlobal("React", React);

const LINK = { title: "猫の話", content: "猫がいる。", url: "https://www.example.com/cats?id=1" };

const titles = async (): Promise<string[]> =>
  (await h.db.getAllAsync("SELECT title FROM books ORDER BY created_at")).map(
    (book: { title: string }) => book.title,
  );
/** Unsaved articles, each used a day after the one before. */
async function addUnsaved(count: number) {
  for (let i = 1; i <= count; i++) {
    const day = `2026-01-${String(i).padStart(2, "0")}T00:00:00.000Z`;
    await h.db.runAsync(
      `INSERT INTO books (id, title, author, source, source_url, raw_content, saved, created_at, updated_at)
       VALUES (?, ?, '', 'article', '', ?, 0, ?, ?)`,
      [`a${i}`, `記事${i}`, `本文${i}`, day, day],
    );
  }
}
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
async function follow(params: Record<string, string>) {
  h.params = params;
  const view = render(<ImportArticleScreen />);
  await screen.findByRole("heading", { name: "Import this article?" });
  return view;
}

beforeEach(() => {
  vi.clearAllMocks();
  h.platform.OS = "web";
  h.db = createNativeTestDb();
});
afterEach(() => {
  cleanup();
  h.db.close();
});

it.each(["web", "android"])(
  "shows title and site on %s, and stores nothing by itself",
  async (os) => {
    h.platform.OS = os;
    await follow(LINK);
    expect(screen.getByText("猫の話")).toBeTruthy();
    expect(screen.getByText("example.com")).toBeTruthy();
    expect(await titles()).toEqual([]);
    expect(h.dispatch).not.toHaveBeenCalled();
  },
);

it("stores and opens it once the user imports it", async () => {
  await follow(LINK);
  press("Import");
  await waitFor(() => expect(h.dispatch).toHaveBeenCalledOnce());
  expect(await h.db.getAllAsync("SELECT title, source_url FROM books")).toEqual([
    { title: "猫の話", source_url: LINK.url },
  ]);
});

it("stores nothing if the user cancels", async () => {
  await addUnsaved(10);
  await follow(LINK);
  press("Cancel");
  expect(h.replace).toHaveBeenCalledWith("/reader");
  expect(await titles()).toHaveLength(10);
  expect(await titles()).not.toContain("猫の話");
});

it("keeps an address that is not of the web out, and says that no site is named", async () => {
  await follow({ ...LINK, url: "javascript:alert(1)" });
  expect(screen.getByText("The link names no website.")).toBeTruthy();
  press("Import");
  await waitFor(() => expect(h.dispatch).toHaveBeenCalledOnce());
  expect(await h.db.getFirstAsync("SELECT source_url FROM books")).toEqual({ source_url: "" });
});

it("says nothing of other articles while there is room", async () => {
  await addUnsaved(9);
  await follow(LINK);
  expect(screen.queryByText(/To make room/)).toBeNull();
  press("Import");
  await waitFor(() => expect(h.dispatch).toHaveBeenCalledOnce());
  expect(await titles()).toHaveLength(10);
});

it("names the unsaved article that makes room, and removes only that one", async () => {
  await addUnsaved(10);
  await follow(LINK);
  expect(screen.getByText(/this one removes: 記事1\. /)).toBeTruthy();
  // Used in another window meanwhile, so that by now another would be the next to go.
  await h.db.runAsync("UPDATE books SET last_read_at = '2026-02-01T00:00:00.000Z' WHERE id = 'a1'");
  press("Import");
  await waitFor(() => expect(h.dispatch).toHaveBeenCalledOnce());
  expect(await titles()).toEqual([...Array(10).keys()].map((i) => `記事${i + 1}`).concat("猫の話"));
});

it("removes the one that it named", async () => {
  await addUnsaved(10);
  await follow(LINK);
  press("Import");
  await waitFor(() => expect(h.dispatch).toHaveBeenCalledOnce());
  expect(await titles()).toEqual([...Array(9).keys()].map((i) => `記事${i + 2}`).concat("猫の話"));
});

it("removes none for an article that is here already", async () => {
  await addUnsaved(10);
  await follow({ title: "記事3", content: "本文3", url: "" });
  expect(screen.queryByText(/To make room/)).toBeNull();
  press("Import");
  await waitFor(() => expect(h.dispatch).toHaveBeenCalledOnce());
  expect(await titles()).toHaveLength(10);
});

it("asks anew for another link", async () => {
  const { rerender } = await follow(LINK);
  h.params = { ...LINK, title: "犬の話", url: "https://example.org/" };
  rerender(<ImportArticleScreen />);
  expect(await screen.findByText("犬の話")).toBeTruthy();
  expect(screen.getByText("example.org")).toBeTruthy();
  expect(await titles()).toEqual([]);
});

it("says that it is not saved yet while the library does not open, and saves it if it does", async () => {
  vi.useFakeTimers();
  const { db } = h;
  h.db = null;
  h.params = LINK;
  const view = render(<ImportArticleScreen />);
  await act(() => vi.advanceTimersByTimeAsync(5000));
  expect(screen.queryByText(/not saved yet/)).toBeNull();
  await act(() => vi.advanceTimersByTimeAsync(10_000));
  expect(screen.getByText(/not saved yet/)).toBeTruthy();
  vi.useRealTimers();
  h.db = db;
  view.rerender(<ImportArticleScreen />);
  await screen.findByRole("heading", { name: "Import this article?" });
});
