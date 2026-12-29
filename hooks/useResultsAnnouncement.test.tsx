// @vitest-environment jsdom

/** Search pages in one stack, of which only the one on top has the focus. */
import React from "react";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const announce = vi.hoisted(() => vi.fn());
vi.mock("@/lib/announce", () => ({ announce }));
const Navigation = React.createContext<unknown>(null);
vi.mock("expo-router", () => ({ useNavigation: () => React.useContext(Navigation) }));

import { useResultsAnnouncement, type Told } from "./useResultsAnnouncement";

type Search = { query: string; count: number | null };

/** The pages by name, the last one on top. */
let stack: string[];
const onFocus: Record<string, () => void> = {};
const navigations: Record<string, object> = {};
const navigationOf = (name: string) =>
  (navigations[name] ??= {
    isFocused: () => stack.at(-1) === name,
    addListener: (_: "focus", listener: () => void) => {
      onFocus[name] = listener;
      return () => delete onFocus[name];
    },
  });
const SHARED: Told = { result: null };
const Page = ({ query, count, shared }: Search & { shared?: Told }) => {
  useResultsAnnouncement(query, count, shared);
  return null;
};

let view: ReturnType<typeof render>;
let shown: Search;
/** Both search pages read the same search; the page of a word has none. */
const draw = () => (
  <>
    {stack
      .filter((name) => name !== "word")
      .map((name) => (
        <Navigation.Provider key={name} value={navigationOf(name)}>
          <Page {...shown} shared={SHARED} />
        </Navigation.Provider>
      ))}
  </>
);
function open(...pages: string[]) {
  stack = pages;
  shown = { query: "", count: 0 };
  view = render(draw());
}
function search(query: string, count: number) {
  for (const next of [
    { query, count: null },
    { query, count },
  ]) {
    shown = next;
    view.rerender(draw());
  }
}
const wait = () => act(() => vi.advanceTimersByTime(600));
function goTo(...pages: string[]) {
  stack = pages;
  view.rerender(draw());
  act(() => onFocus[pages.at(-1)!]?.());
}
const told = () => announce.mock.calls.splice(0).map(([message]) => message);

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  announce.mockClear();
});

it("tells a result once, and again if it is searched again", () => {
  open("search");
  search("cat", 3);
  wait();
  goTo("search", "word");
  goTo("search");
  expect(told()).toEqual(["3 results"]);
  search("", 0);
  search("cat", 3);
  wait();
  expect(told()).toEqual(["3 results"]);
});

it("tells what was typed over the page of a word once the search page is back", () => {
  open("search", "word");
  search("cat", 0);
  wait();
  expect(told()).toEqual([]);
  goTo("search");
  expect(told()).toEqual(["No results"]);
  goTo("search", "word");
  goTo("search");
  expect(told()).toEqual([]);
});

it("tells a result of two search pages once, also on the way back to the lower one", () => {
  open("search", "word", "search above");
  search("cat", 1);
  wait();
  expect(told()).toEqual(["1 result"]);
  goTo("search", "word");
  goTo("search");
  expect(told()).toEqual([]);
});

it("tells it once, whatever a page of another search does meanwhile", () => {
  open("search", "word", "search above");
  search("cat", 3);
  wait();
  expect(told()).toEqual(["3 results"]);
  // A list in another tab, which opens without a search and then finds as many.
  const list = (query: string, count: number | null) => (
    <Navigation.Provider value={{ isFocused: () => true, addListener: () => () => {} }}>
      <Page query={query} count={count} />
    </Navigation.Provider>
  );
  const other = render(list("", null));
  goTo("search");
  expect(told()).toEqual([]);

  goTo("search", "word");
  search("dog", 2);
  wait();
  other.rerender(list("dog", 2));
  wait();
  expect(told()).toEqual(["2 results"]);
  goTo("search");
  expect(told()).toEqual(["2 results"]);
});

it("tells only the last of what changed under another page, and nothing once it is cleared", () => {
  open("search", "word");
  search("cat", 1);
  wait();
  search("dog", 2);
  wait();
  goTo("search");
  expect(told()).toEqual(["2 results"]);
  goTo("search", "word");
  search("bird", 4);
  wait();
  search("", 0);
  wait();
  goTo("search");
  expect(told()).toEqual([]);
});
