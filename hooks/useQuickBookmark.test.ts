// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { WrappedUserDb } from "@/db/user-db";
import {
  setLastQuickActionEntryId,
  setLastQuickActionKanjiLiteral,
  setLastUsedListId,
} from "@/lib/quick-bookmark";
import { useListsStore } from "@/stores/lists";
import { createTestDb } from "@/test/test-db";

let userDb: WrappedUserDb;
vi.mock("@/db/user-provider", () => ({ useUserDb: () => userDb }));
vi.mock("@/db/sync-provider", () => ({ useSync: () => ({ markDirty() {} }) }));

import { useQuickBookmark, useQuickBookmarkKanji } from "./useQuickBookmark";

beforeEach(async () => {
  userDb = createTestDb();
  await userDb.runAsync(
    "INSERT INTO lists (id, name, created_at, updated_at) VALUES ('one', 'One', '', '')",
  );
  await useListsStore.getState().load(userDb);
  setLastUsedListId("one");
  setLastQuickActionEntryId(null);
  setLastQuickActionKanjiLiteral(null);
});

const entries = () => userDb.getAllAsync("SELECT id FROM list_entries");

describe.each([
  ["a word", () => useQuickBookmark(1001, false)],
  ["a kanji", () => useQuickBookmarkKanji("食", false)],
])("a quick bookmark of %s", (_what, useBookmark) => {
  it("goes to the list used last", async () => {
    const { result } = renderHook(useBookmark);
    await act(() => result.current.handlePress());
    expect(await entries()).toHaveLength(1);
    expect(result.current.popoverVisible).toBe(false);
  });

  it("asks for a list once that one is deleted", async () => {
    await userDb.runAsync("UPDATE lists SET deleted_at = 'now'");
    useListsStore.getState().removeList("one");
    const { result } = renderHook(useBookmark);
    await act(() => result.current.handlePress());
    expect(result.current.popoverVisible).toBe(true);
    expect(await entries()).toEqual([]);
  });
});
