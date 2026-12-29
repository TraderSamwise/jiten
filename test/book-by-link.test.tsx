// @vitest-environment jsdom

/** The page of a book as the first one of a visit, which a reload makes it too. */
import React from "react";
import { screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { closePage, openDatabases, openPage, setUserDb, visited, type UserDb } from "./real-pages";
import BookScreen from "@/app/(tabs)/reader/[bookId]";

let userDb: UserDb;

beforeEach(async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  userDb = await openDatabases();
  await setUserDb(null);
});
afterEach(() => {
  closePage();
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

it("stays in the book while the database is away", async () => {
  await setUserDb(userDb);
  await openPage(<BookScreen />, { bookId: "b" });
  await setUserDb(null);
  await setUserDb(userDb);
  expect(screen.getByRole("article")).toBeTruthy();
  expect(visited()).toEqual([]);
});

it.each([
  ["was deleted", "b"],
  ["never was", "nothing"],
])("leads to the library if the book %s", async (_, bookId) => {
  await userDb.runAsync("UPDATE books SET deleted_at = '2026-01-01'");
  await openPage(<BookScreen />, { bookId });
  await setUserDb(userDb);
  expect(visited()).not.toEqual([]);
});
