// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { WrappedUserDb } from "@/db/user-db";
import { createTestDb } from "@/test/test-db";

let userDb: WrappedUserDb;
vi.mock("@/db/user-provider", () => ({ useUserDb: () => userDb }));
vi.mock("@/db/provider", () => ({ useDatabase: () => ({ strokesDb: null }) }));
const markDirty = vi.fn();
vi.mock("@/db/sync-provider", () => ({ useSync: () => ({ markDirty }) }));

import { useKanjiMnemonic } from "./useKanjiMnemonic";

beforeEach(() => {
  userDb = createTestDb();
});
afterEach(cleanup);

/** One page showing the kanji. Two can be open at once, in different tabs. */
async function openPage(literal = "食") {
  const page = renderHook((shown: string) => useKanjiMnemonic(shown), { initialProps: literal });
  await waitFor(() => expect(page.result.current.loaded).toBe(true));
  return page;
}

const stored = () =>
  userDb.getFirstAsync(
    "SELECT mnemonic, keyword FROM user_kanji_notes WHERE literal = '食' AND deleted_at IS NULL",
  );

it("a keyword saved on a page opened earlier leaves the story alone", async () => {
  const early = await openPage();
  const late = await openPage();
  await act(() => late.result.current.saveMnemonic("A long story"));
  await act(() => early.result.current.saveKeyword("eat"));
  expect(await stored()).toEqual({ mnemonic: "A long story", keyword: "eat" });
  expect(early.result.current.mnemonic).toBe("A long story");
});

it("closing the keyword unchanged on such a page does not delete the story", async () => {
  const early = await openPage();
  const late = await openPage();
  await act(() => late.result.current.saveMnemonic("A long story"));
  const before = await userDb.getFirstAsync("SELECT * FROM user_kanji_notes");
  await act(() => early.result.current.saveKeyword(""));
  // The same row to the last column: a newer date would beat another device's edit.
  expect(await userDb.getFirstAsync("SELECT * FROM user_kanji_notes")).toEqual(before);
});

it("a story saved on such a page leaves the keyword alone", async () => {
  const early = await openPage();
  const late = await openPage();
  await act(() => late.result.current.saveKeyword("eat"));
  await act(() => early.result.current.saveMnemonic("A story"));
  expect(await stored()).toEqual({ mnemonic: "A story", keyword: "eat" });
});

it("clearing both removes the note, and neither comes back with the other", async () => {
  const { result } = await openPage();
  await act(() => result.current.saveMnemonic("Old story"));
  await act(() => result.current.saveKeyword("old"));
  await act(() => result.current.saveMnemonic(""));
  expect(await stored()).toEqual({ mnemonic: "", keyword: "old" });
  await act(() => result.current.saveKeyword(" "));
  expect(await stored()).toBeNull();

  // A note deleted by an older build still holds its text.
  await userDb.runAsync("UPDATE user_kanji_notes SET mnemonic = 'Old story', keyword = 'old'");
  await act(() => result.current.saveKeyword("eat"));
  expect(await stored()).toEqual({ mnemonic: "", keyword: "eat" });
  await userDb.runAsync("UPDATE user_kanji_notes SET deleted_at = 'then'");
  await act(() => result.current.saveMnemonic("New story"));
  expect(await stored()).toEqual({ mnemonic: "New story", keyword: null });
});

it("shows the note of the kanji asked for last, whichever is read first", async () => {
  await userDb.runAsync(
    "INSERT INTO user_kanji_notes (literal, mnemonic, updated_at) VALUES ('食', 'Eating', ''), ('飲', 'Drinking', '')",
  );
  const read = userDb.getFirstAsync;
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  userDb.getFirstAsync = async (sql, params) => {
    if (params?.[0] === "食") await held;
    return read(sql, params) as any;
  };
  const { result, rerender } = renderHook((shown: string) => useKanjiMnemonic(shown), {
    initialProps: "食",
  });
  rerender("飲");
  await waitFor(() => expect(result.current.mnemonic).toBe("Drinking"));
  await act(async () => release());
  expect(result.current.mnemonic).toBe("Drinking");
});

it("a refused story is an error, and is not shown as saved", async () => {
  const { result } = await openPage();
  await act(() => result.current.saveMnemonic("Kept"));
  const write = userDb.runAsync;
  userDb.runAsync = async () => {
    throw new Error("refused");
  };
  await act(() => expect(result.current.saveMnemonic("Lost")).rejects.toThrow("refused"));
  expect(result.current.mnemonic).toBe("Kept");
  userDb.runAsync = write;
});

it("a story with no database to go to is an error", async () => {
  userDb = null as unknown as WrappedUserDb;
  const { result } = renderHook(() => useKanjiMnemonic("食"));
  await act(() => expect(result.current.saveMnemonic("Lost")).rejects.toThrow());
});
