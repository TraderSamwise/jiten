// @vitest-environment jsdom

/** A list offers games as long as it has a word to play with. */
import React from "react";
import { screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { closePage, openDatabases, openPage } from "./real-pages";
import ListScreen from "@/app/(tabs)/lists/[id]";
import { useListsStore } from "@/stores/lists";

// Its native half does not load here.
vi.mock("@/components/SwipeableRow", () => ({
  SwipeableRow: ({ children }: { children: React.ReactNode }) => children,
}));

afterEach(closePage);

it.each([
  ["words", [1, 2], [], true],
  ["a word among kanji", [1], ["犬"], true],
  ["kanji alone", [], ["猫", "犬"], false],
  ["nothing", [], [], false],
])("a list of %s", async (_, words, kanji, hasGames) => {
  const db = await openDatabases();
  await db.runAsync("DELETE FROM list_entries");
  for (const [id, literal] of [...words.map((id) => [id, null]), ...kanji.map((k) => [0, k])])
    await db.runAsync(
      `INSERT INTO list_entries (id, list_id, entry_id, kanji_literal, added_at, position, updated_at)
       VALUES (?, 'l', ?, ?, '', 0, '')`,
      [`${id}${literal}`, id, literal],
    );
  await useListsStore.getState().load(db);
  await openPage(<ListScreen />, { id: "l" });
  expect(screen.queryByRole("button", { name: /^Study/ })).not.toBeNull();
  expect(screen.queryByRole("button", { name: "Games" }) !== null).toBe(hasGames);
});
