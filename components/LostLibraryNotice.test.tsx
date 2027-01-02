// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb } from "@/test/test-db";

type Db = ReturnType<typeof createTestDb>;
const h = vi.hoisted(() => ({
  OS: "web",
  db: null as unknown,
  isSignedOut: true,
  isFocused: true,
  segments: [] as string[],
  push: [] as string[],
  told: [] as string[],
}));
vi.mock("react-native", async () => {
  const web = await vi.importActual<any>("react-native-web");
  const Platform = Object.create(web.Platform, { OS: { get: () => h.OS } });
  return { ...web, Platform };
});
vi.mock("expo-router", () => ({
  useRouter: () => ({ push: (to: string) => h.push.push(to) }),
  useSegments: () => h.segments,
}));
vi.mock("@react-navigation/native", () => ({ useIsFocused: () => h.isFocused }));
vi.mock("@/lib/announce", () => ({
  announce: (message: string) => (h.told.push(message), () => {}),
}));
vi.mock("@/lib/env", () => ({ env: { CLERK_PUBLISHABLE_KEY: "pk" } }));
vi.mock("@/lib/auth", () => ({ useIsSignedOut: () => h.isSignedOut }));
vi.mock("@/db/user-provider", () => ({ useUserDb: () => h.db }));

const persist = vi.fn(async () => true);
const persisted = vi.fn(async () => false);
const notice = () => screen.queryByText(/not in this browser any more/);
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const db = () => h.db as Db;
const settle = () => act(() => new Promise<void>((done) => setTimeout(done, 20)));

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
let now = 0;

/** The website is opened or loaded again, so much later than the last time. */
async function visit(later = DAY) {
  cleanup();
  vi.resetModules();
  now += later;
  const { LostLibraryNotice } = await import("./LostLibraryNotice");
  const { rerender } = render(<LostLibraryNotice />);
  await settle();
  return async (segments: string[]) => {
    h.segments = segments;
    rerender(<LostLibraryNotice />);
    await settle();
  };
}
/** The browser has deleted the file, and the provider makes it anew. */
async function loseLibrary() {
  h.db = createTestDb();
  (await import("@/lib/website-library")).noteNewLibrary();
}
const addList = (id = "mine") =>
  db().runAsync("INSERT INTO lists (id, name, created_at, updated_at) VALUES (?, 'Mine', '', '')", [
    id,
  ]);

beforeEach(() => {
  localStorage.clear();
  now = 1_800_000_000_000;
  vi.spyOn(Date, "now").mockImplementation(() => now);
  vi.clearAllMocks();
  Object.assign(h, { OS: "web", isSignedOut: true, isFocused: true, push: [], told: [] });
  h.segments = ["(tabs)", "lists"];
  h.db = createTestDb();
  Object.defineProperty(navigator, "storage", {
    configurable: true,
    value: { persist, persisted },
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("asks the browser to keep the library", () => {
  it("not while there is nothing of the user's in it", async () => {
    await db().runAsync(
      "INSERT INTO lists (id, name, is_default, created_at, updated_at) VALUES ('d', 'N5', 1, '', '')",
    );
    await addList("_marked_1");
    await visit();
    await visit();
    expect(persist).not.toHaveBeenCalled();
  });

  it.each([
    ["a list", "INSERT INTO lists (id, name, created_at, updated_at) VALUES ('l', 'L', '', '')"],
    [
      "a note on a kanji",
      "INSERT INTO user_kanji_notes (literal, mnemonic, updated_at) VALUES ('猫', 'A cat', '')",
    ],
    [
      "a book of their own",
      "INSERT INTO books (id, title, source, created_at, updated_at) VALUES ('b', 'B', 'import', '', '')",
    ],
    [
      "the first book, once a page was turned",
      "INSERT INTO books (id, title, source, is_default, char_offset, created_at, updated_at) VALUES ('b', 'B', 'aozora', 1, 90, '', '')",
    ],
  ])("with %s, but not on a first visit, and only once in 30 days", async (_, sql) => {
    await db().runAsync(sql);
    await visit();
    await visit(HOUR);
    expect(persist).not.toHaveBeenCalled();
    await visit();
    await visit();
    expect(persist).toHaveBeenCalledTimes(1);
    await visit(31 * DAY);
    expect(persist).toHaveBeenCalledTimes(2);
  });

  it("in a tab that has been open since the first visit, once a page is left another day", async () => {
    await addList();
    const go = await visit();
    now += DAY;
    await go(["(tabs)", "reader"]);
    expect(persist).toHaveBeenCalledTimes(1);
  });

  it("once, and not on each page, if it keeps no note of that", async () => {
    await addList();
    await visit();
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("QuotaExceededError");
    });
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const go = await visit();
    for (const tab of ["reader", "dictionary", "lists"]) await go(["(tabs)", tab]);
    expect(persist).toHaveBeenCalledTimes(1);
  });

  it("as soon as a page is left on which a book was begun", async () => {
    await visit();
    const go = await visit();
    await db().runAsync(
      "INSERT INTO books (id, title, source, created_at, updated_at) VALUES ('b', 'B', 'import', '', '')",
    );
    expect(persist).not.toHaveBeenCalled();
    await go(["(tabs)", "reader"]);
    expect(persist).toHaveBeenCalledTimes(1);
  });

  it("not on a phone, and not if it keeps it already", async () => {
    await addList();
    h.OS = "ios";
    await visit();
    await visit();
    expect([persist.mock.calls.length, localStorage.length]).toEqual([0, 0]);
    h.OS = "web";
    persisted.mockResolvedValueOnce(true);
    await visit();
    await visit();
    expect([persisted.mock.calls.length, persist.mock.calls.length]).toEqual([1, 0]);
  });
});

describe("a library that is gone", () => {
  async function loseOne() {
    await addList();
    await visit();
    await loseLibrary();
  }

  it("is told once, with the two ways back, on the first page of each tab until it is closed", async () => {
    await loseOne();
    const go = await visit();
    expect(notice()!.textContent).toMatch(/sign in and they come back.*Import Data in Settings/);
    press("Sign in");
    press("Open Settings");
    expect(h.push).toEqual(["/sign-in", "/settings"]);
    await go(["(tabs)", "lists", "[id]"]);
    expect(notice()).toBeNull();
    await go(["(tabs)", "settings"]);
    expect(notice()).not.toBeNull();
    expect(h.told).toHaveLength(1);

    await visit();
    press("Close");
    expect(notice()).toBeNull();
    await visit();
    expect(notice()).toBeNull();
  });

  it("is not told of any more once something is back", async () => {
    await loseOne();
    const go = await visit();
    expect(notice()).not.toBeNull();
    await addList("restored");
    await go(["(tabs)", "dictionary"]);
    expect(notice()).toBeNull();
    await db().runAsync("DELETE FROM lists");
    await visit();
    expect(notice()).toBeNull();
  });

  it("is not told of if its last book was deleted just before the tab was closed", async () => {
    await db().runAsync(
      "INSERT INTO books (id, title, source, created_at, updated_at) VALUES ('b', 'B', 'import', '', '')",
    );
    await visit();
    await db().runAsync("UPDATE books SET deleted_at = 'now'");
    document.dispatchEvent(new Event("visibilitychange"));
    await settle();
    await loseLibrary();
    await visit();
    expect(notice()).toBeNull();
  });

  it("is not told of with an account, whose sync brings it back", async () => {
    await loseOne();
    h.isSignedOut = false;
    await visit();
    expect(notice()).toBeNull();
  });

  it.each(["was never begun", "was emptied by the user", "was reset by the user"])(
    "is not told of if it %s",
    async (how) => {
      if (how !== "was never begun") await addList();
      await visit();
      if (how === "was emptied by the user") {
        await db().runAsync("UPDATE lists SET deleted_at = 'now'");
        await visit();
      }
      if (how === "was reset by the user")
        (await import("@/lib/website-library")).forgetOldLibrary();
      await loseLibrary();
      await visit();
      expect(notice()).toBeNull();
    },
  );
});
