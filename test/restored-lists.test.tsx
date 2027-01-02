// @vitest-environment jsdom

/** What a backup brings back is on the other pages at once, and not after the next start. */
import React from "react";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { closePage, openDatabases, openPage, pickFile, type UserDb } from "./real-pages";

vi.mock("@/lib/env", () => ({ env: { API_BASE_URL: "http://localhost" } }));

import SettingsScreen from "@/app/(tabs)/settings";
import { deleteList } from "@/lib/delete-list";
import { hydrateUserStores } from "@/lib/hydrate-user-stores";
import { useBookmarkStore } from "@/stores/bookmarks";
import { useListsStore } from "@/stores/lists";
import { attemptBackup } from "./backup";

let userDb: UserDb;
beforeEach(async () => {
  userDb = await openDatabases();
});
afterEach(() => {
  closePage();
  useListsStore.setState(useListsStore.getInitialState());
  vi.restoreAllMocks();
});

it("a deleted list that a backup brings back is there with its words", async () => {
  const { tables } = await attemptBackup(userDb);
  await deleteList(userDb, "l");
  await hydrateUserStores(userDb);
  expect(useListsStore.getState().lists).toEqual([]);

  pickFile(JSON.stringify({ version: 1, tables }), "backup.json");
  await openPage(<SettingsScreen />);
  fireEvent.click(screen.getByRole("button", { name: "Import Data" }));
  await waitFor(() => expect(screen.getByText(/^Imported \d+ rows$/)).toBeDefined(), {
    timeout: 5_000,
  });
  await waitFor(() =>
    expect(useListsStore.getState().lists).toMatchObject([{ name: "Animals", entryCount: 4 }]),
  );
  expect(useBookmarkStore.getState().bookmarkedIds.has("e:1")).toBe(true);
});
