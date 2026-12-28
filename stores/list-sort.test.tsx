// @vitest-environment jsdom
import React from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import { useListSortMode, type SortMode } from "./list-sort";

const wrapper = ({ children }: { children: React.ReactNode }) => (
  <React.Suspense>{children}</React.Suspense>
);

/** The page of a list, opened and left again. */
async function onPageOf(listId: string, choose?: SortMode) {
  const page = await act(async () => renderHook(() => useListSortMode(listId), { wrapper }));
  if (choose) await act(async () => page.result.current[1](choose));
  const [shown] = page.result.current;
  page.unmount();
  return shown;
}

it("keeps the order of a list when another list gets one", async () => {
  await AsyncStorage.setItem("listSortModes", JSON.stringify({ kanji: "heisig" }));
  expect(await onPageOf("words", "freq")).toBe("freq");
  expect(await onPageOf("verbs", "added")).toBe("added");

  expect(await onPageOf("kanji")).toBe("heisig");
  expect(await onPageOf("words")).toBe("freq");
  expect(await onPageOf("verbs")).toBe("added");
  expect(JSON.parse((await AsyncStorage.getItem("listSortModes"))!)).toEqual({
    kanji: "heisig",
    words: "freq",
    verbs: "added",
  });
});

it("opens a list although the orders cannot be read, and loses none of them", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  await AsyncStorage.setItem("listSortModes", JSON.stringify({ kanji: "heisig" }));
  const failOnce = () =>
    vi.spyOn(AsyncStorage, "getItem").mockRejectedValueOnce(new Error("no storage"));
  failOnce();
  expect(await onPageOf("kanji")).toBe("list");
  expect(await onPageOf("kanji")).toBe("heisig");

  failOnce();
  expect(await onPageOf("words", "freq")).toBe("freq");
  expect(await onPageOf("kanji")).toBe("heisig");
  expect(await onPageOf("words")).toBe("freq");
});
