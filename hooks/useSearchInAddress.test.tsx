// @vitest-environment jsdom

/** On a phone, where a link can come at any time. For a browser see test/web-navigation.test.ts. */
import React, { useState } from "react";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useSearchInAddress } from "./useSearchInAddress";

const h = vi.hoisted(() => ({
  route: { name: "index", params: undefined as { q?: string | string[] } | undefined },
  written: [] as string[],
  os: "ios",
  draw: () => {},
}));
vi.mock("react-native", () => ({
  Platform: {
    get OS() {
      return h.os;
    },
  },
}));
vi.mock("@react-navigation/native", () => ({ useRoute: () => h.route }));
vi.mock("expo-router", async () => {
  const { useEffect } = await import("react");
  const navigation = {
    setParams: (params: { q: string }) => {
      h.written.push(params.q);
      h.route = { ...h.route, params };
      h.draw();
    },
  };
  return {
    useNavigation: () => navigation,
    // It decodes what it gives.
    useLocalSearchParams: () => {
      const { q } = h.route.params ?? {};
      return typeof q === "string" ? { q: decodeURIComponent(q) } : { q };
    },
    useFocusEffect: (effect: () => void) => useEffect(effect, [effect]),
  };
});

const page = { search: "", type: (_: string) => {}, opened: [] as string[] };
function Page() {
  const [search, setSearch] = useState("");
  const [, draw] = useState({});
  h.draw = () => draw({});
  Object.assign(page, { search, type: setSearch });
  useSearchInAddress(search, (words) => {
    page.opened.push(words);
    setSearch(words);
  });
  return null;
}
const link = (q?: string | string[]) =>
  act(async () => {
    h.route = { ...h.route, params: q === undefined ? undefined : { q } };
    h.draw();
  });
const type = (text: string) => act(async () => page.type(text));
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

beforeEach(() => {
  vi.useFakeTimers();
  h.route = { name: "index", params: undefined };
  Object.assign(h, { written: [], os: "ios" });
  page.opened = [];
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("opens the words of a link, and of the same one again", async () => {
  render(<Page />);
  for (const words of ["水", "水", "火"]) await link(words);
  expect(page.opened).toEqual(["水", "水", "火"]);
  await pass(1_000);
  expect([page.search, h.written]).toEqual(["火", []]);
});

it("opens them in a page that is made for them, and not again as that is made anew", async () => {
  for (const _ of [1, 2]) {
    await link("水");
    render(<Page />).unmount();
    // As for another account: the page is another one, and its address is the same.
    render(<Page />).unmount();
  }
  expect(page.opened).toEqual(["水", "水"]);
});

it.each(["ios", "web"])("leaves text alone that looks encoded: %s", async (os) => {
  h.os = os;
  render(<Page />);
  for (const text of ["50%25", "%E6%B0%B4", "100%20"]) {
    await type(text);
    await pass(1_000);
    expect([page.search, page.opened]).toEqual([text, []]);
  }
});

it("takes the first of two searches in an address", async () => {
  await link(["水", "火"]);
  render(<Page />);
  expect(page.opened).toEqual(["水"]);
});

it("does not take what was typed for a link, however fast", async () => {
  render(<Page />);
  for (const text of ["c", "ca", "cat"]) {
    await type(text);
    await pass(200);
    // The next letter comes before anything else.
    await type(`${text}s`);
    expect(page.search).toBe(`${text}s`);
  }
  await pass(1_000);
  expect([page.opened, h.written]).toEqual([[], ["c", "ca", "cat", "cats"]]);
});

it("does not write what was being typed over a link", async () => {
  render(<Page />);
  await type("cat");
  await pass(100);
  await link("水");
  await pass(1_000);
  expect([page.search, h.route.params, h.written]).toEqual(["水", { q: "水" }, []]);
});

it("keeps the search if a link has no words", async () => {
  render(<Page />);
  await type("cat");
  await pass(200);
  await link();
  await pass(200);
  expect([page.search, page.opened, h.written]).toEqual(["cat", [], ["cat", "cat"]]);
});

it("is not misled in a browser by an address that the page had", async () => {
  h.os = "web";
  render(<Page />);
  await type("cat");
  await pass(200);
  await link("cat");
  expect(page.opened).toEqual([]);
  await link("dog");
  expect(page.opened).toEqual(["dog"]);
});
