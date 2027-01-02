// @vitest-environment jsdom

/** The page of a book as the first one of a visit, which a reload makes it too. */
import React from "react";
import { screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { closePage, openDatabases, openPage, setUserDb, visited, type UserDb } from "./real-pages";
import { useSync } from "@/db/sync-provider";
import BookScreen from "@/app/(tabs)/reader/[bookId]";

let userDb: UserDb;

beforeEach(async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  userDb = await openDatabases();
  await setUserDb(null);
});
afterEach(() => {
  closePage();
  Object.assign(useSync(), { syncStatus: "idle" });
  vi.restoreAllMocks();
});

it("waits for the database, and shows the book", async () => {
  await openPage(<BookScreen />, { bookId: "b" });
  expect(visited()).toEqual([]);
  await setUserDb(userDb);
  expect(screen.getByText("I am a cat")).toBeTruthy();
  expect(screen.getByRole("article")).toBeTruthy();
  expect(visited()).toEqual([]);
});

it("shows the starter book in a new browser, where the library has not made it yet", async () => {
  await openPage(<BookScreen />, { bookId: "default-yume-juuya" });
  await setUserDb(userDb);
  expect(screen.getByText("夢十夜")).toBeTruthy();
  expect(visited()).toEqual([]);
});

it("counts a book that was never opened, but does not date it as an edit", async () => {
  await userDb.runAsync("UPDATE books SET updated_at = '2026-01-01'");
  await setUserDb(userDb);
  await openPage(<BookScreen />, { bookId: "b" });
  expect(await userDb.getFirstAsync("SELECT total_chars, updated_at FROM books")).toEqual({
    total_chars: 8,
    updated_at: "2026-01-01",
  });
});

it("shows markup in a title as letters", async () => {
  const title = "<img src=x onerror=alert(1)>&lt;b&gt;";
  await userDb.runAsync("UPDATE books SET title = ?, author = ?", [title, title]);
  await setUserDb(userDb);
  await openPage(<BookScreen />, { bookId: "b" });
  expect(screen.getByText(title)).toBeTruthy();
  expect(document.querySelector("img")).toBeNull();
});

it("stays in the book while the database is away", async () => {
  await setUserDb(userDb);
  await openPage(<BookScreen />, { bookId: "b" });
  await setUserDb(null);
  await setUserDb(userDb);
  expect(screen.getByRole("article")).toBeTruthy();
  expect(visited()).toEqual([]);
});

describe("a book whose text is not here", () => {
  const alerts = vi.fn();
  beforeEach(() => {
    vi.spyOn(window, "alert").mockImplementation(alerts.mockClear());
  });
  const open = async (source: string) => {
    await userDb.runAsync("UPDATE books SET raw_content = NULL, source = ?", [source]);
    await openPage(<BookScreen />, { bookId: "b" });
    await setUserDb(userDb);
    expect(visited()).not.toEqual([]);
    expect(alerts).toHaveBeenCalledOnce();
    const message = alerts.mock.lastCall![0];
    expect(message).toContain("The text of “I am a cat” is not on this device.");
    return message;
  };

  it("says that the library has the book again, with its text", async () => {
    await userDb.runAsync(
      `INSERT INTO books (id, title, source, raw_content, created_at, updated_at)
       VALUES ('again', 'I am a cat', 'import', '吾輩は猫である。', '', '')`,
    );
    await userDb.runAsync("UPDATE books SET raw_content = NULL, source = 'import' WHERE id = 'b'");
    await openPage(<BookScreen />, { bookId: "b" });
    await setUserDb(userDb);
    expect(alerts.mock.lastCall![0]).toMatch(/another book of that name/);
  });

  it("does not send to a site that the app does not show", async () => {
    Object.assign(useSync(), { syncStatus: "disabled" });
    expect(await open("syosetu")).not.toMatch(/download/i);
  });

  it("says to import the file again", async () => {
    Object.assign(useSync(), { syncStatus: "disabled" });
    const message = await open("import");
    expect(message).toMatch(/Import its file again/);
    expect(message).not.toMatch(/sync/i);
  });

  it("says that a sync can bring it, if there is an account", async () => {
    expect(await open("import")).toMatch(/sync.*[Ii]mport its file again/is);
  });

  it.each([
    ["aozora", /Download it again/],
    ["article", /[Ss]hare/],
  ])("says where to get one of %s", async (source, where) => {
    Object.assign(useSync(), { syncStatus: "disabled" });
    expect(await open(source)).toMatch(where);
  });
});

it.each([
  ["was deleted", "b"],
  ["never was", "nothing"],
])("leads to the library if the book %s", async (_, bookId) => {
  const alerts = vi.spyOn(window, "alert").mockImplementation(() => {});
  await userDb.runAsync("UPDATE books SET deleted_at = '2026-01-01'");
  await openPage(<BookScreen />, { bookId });
  await setUserDb(userDb);
  expect(visited()).not.toEqual([]);
  expect(alerts).not.toHaveBeenCalled();
});
