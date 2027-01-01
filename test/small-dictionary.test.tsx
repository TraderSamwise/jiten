// @vitest-environment jsdom

/** What is said where nothing is found while the full dictionary is still to come. */
import React from "react";
import { act, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { closePage, openDatabases, openPage, pressKey, settle } from "./real-pages";
import { DictionaryPopup } from "@/components/DictionaryPopup";
import * as provider from "@/db/provider";
import SearchScreen from "@/app/(tabs)/dictionary/index";
import { useSearchStore } from "@/stores/search";

const databases = () => provider.useDatabase() as any;
/** Of a phone or a browser that has the small dictionary, and this of the full one. */
function setFull(state?: string) {
  databases().backgroundStatus = state ? [{ key: "full-dict", state, progress: 0 }] : [];
}
const NOTE = /^Only the most common words are here so far\./;

beforeEach(async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  await openDatabases();
});
afterEach(() => {
  closePage();
  act(() => useSearchStore.getState().clear());
  vi.restoreAllMocks();
});

async function search(query: string) {
  await openPage(<SearchScreen />);
  act(() => useSearchStore.getState().setQuery(query));
  await settle(400);
}
/** The popup is there before the first tap, which opens it. */
function Reader() {
  const [query, setQuery] = React.useState<string>();
  const [, setChanges] = React.useState(0);
  return (
    <>
      <button onClick={() => setQuery("躊躇")}>Tap</button>
      <button onClick={() => setQuery("無鉄砲")}>Tap another word</button>
      <button onClick={() => setChanges((n) => n + 1)}>Hear from the download</button>
      <DictionaryPopup visible={!!query} onClose={() => {}} results={[]} query={query} />
    </>
  );
}
const press = (name: string) => pressKey(screen.getByRole("button", { name }), " ");
async function tap() {
  await openPage(<Reader />);
  await press("Tap");
}
const told = () => document.querySelector("[aria-live]")!.textContent;

describe.each([
  ["a search", () => search("zzz"), "No results found"],
  ["a tap in the reader", tap, "No results for 「躊躇」"],
])("%s that finds nothing", (_, find, nothing) => {
  it.each([
    ["deferred", /once you are on Wi-Fi\.$/],
    ["pending", /is being downloaded\.$/],
    ["downloading", /is being downloaded\.$/],
    [undefined, /is still to come\.$/],
  ])("says what the full dictionary waits for: %s", async (state, next) => {
    setFull(state);
    await find();
    expect(screen.getByText(nothing)).toBeTruthy();
    expect(screen.getByText(NOTE).textContent).toMatch(next);
    expect(screen.queryByText("Try again")).toBeNull();
  });

  it("tells a screen reader both as one", async () => {
    setFull("deferred");
    await find();
    await settle(600);
    expect(told()).toMatch(
      /^No results.*\. Only the most common words are here so far\. .* once you are on Wi-Fi\.$/,
    );
  });

  it("offers to try again a download that failed", async () => {
    setFull("error");
    const retry = (databases().retryBackgroundDownloads = vi.fn());
    await find();
    expect(screen.getByText(NOTE).textContent).toMatch(/could not be downloaded\.$/);
    await pressKey(screen.getByRole("button", { name: "Try again" }), " ");
    expect(retry).toHaveBeenCalledOnce();
  });

  it("says nothing of it with the full dictionary", async () => {
    setFull();
    const { dictDb } = databases();
    const { getFirstAsync } = dictDb;
    dictDb.getFirstAsync = (sql: string, params?: unknown[]) =>
      sql.includes("common = 0") ? Promise.resolve({ found: 1 }) : getFirstAsync(sql, params);
    await find();
    expect(screen.getByText(nothing)).toBeTruthy();
    expect(screen.queryByText(NOTE)).toBeNull();
  });
});

it("tells a tap once, though the download goes on meanwhile", async () => {
  setFull("deferred");
  await tap();
  const first = told();
  expect(first).toMatch(/^No results for 「躊躇」\. Only .* once you are on Wi-Fi\.$/);
  const changes: string[] = [];
  const watch = new MutationObserver(() => changes.push(told()!));
  watch.observe(document.querySelector("[aria-live]")!, { childList: true });
  for (const state of ["downloading", "error"]) {
    setFull(state);
    await press("Hear from the download");
  }
  expect(screen.getByText(NOTE).textContent).toMatch(/could not be downloaded\.$/);
  expect(changes).toEqual([]);
  await press("Tap another word");
  expect(changes).toEqual([expect.stringMatching(/^No results for 「無鉄砲」\. Only/)]);
  watch.disconnect();
});

it("says that the names wait for Wi-Fi", async () => {
  Object.assign(databases(), { extendedDb: null });
  databases().backgroundStatus = [{ key: "extended", state: "deferred", progress: 0 }];
  act(() => useSearchStore.getState().setSearchMode("names"));
  await openPage(<SearchScreen />);
  expect(screen.getByText(/^Name search will be available once you are on Wi-Fi/)).toBeTruthy();
});
