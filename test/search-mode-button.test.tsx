// @vitest-environment jsdom

/** The button beside the search field, on the first page of the dictionary and on a word's. */
import React from "react";
import { fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it } from "vitest";
import { closePage, openDatabases, openPage, visited } from "./real-pages";
import { DictionaryHeader } from "@/components/DictionaryHeader";
import { useSearchStore } from "@/stores/search";

const open = (name: string) => {
  const header = { options: {}, route: { name, key: "1" } } as unknown;
  return openPage(
    <DictionaryHeader {...(header as React.ComponentProps<typeof DictionaryHeader>)} />,
  );
};
const button = () => screen.getByRole("button", { name: /^Search mode/ });
const hint = () => screen.queryByRole("textbox")?.getAttribute("placeholder");

beforeEach(async () => void (await openDatabases()));
afterEach(() => {
  closePage();
  useSearchStore.setState({ searchMode: "normal", query: "" });
});

it("names the mode in the field, and keeps what was typed", async () => {
  useSearchStore.setState({ query: "neko" });
  await open("index");
  const hints = Array.from({ length: 5 }, () => {
    const shown = hint();
    fireEvent.click(button());
    return shown;
  });
  expect(hints).toEqual([
    "Search words",
    "Search kanji",
    undefined, // the radicals are tapped
    "Search names",
    "Search counters",
  ]);
  expect(useSearchStore.getState().query).toBe("neko");
  expect(visited()).toEqual([]);
});

it("opens the search from the page of a word, which has nothing to search in", async () => {
  await open("word/[id]");
  fireEvent.click(button());
  expect(useSearchStore.getState().searchMode).toBe("kanji");
  expect(visited()).toEqual(["/dictionary"]);
});

it("the page of a kanji leads back to the radicals that it was found by", async () => {
  useSearchStore.setState({ searchMode: "radical", selectedRadicals: ["艹"] });
  await open("kanji/[literal]");
  fireEvent.click(screen.getByText("Back to the radicals"));
  expect(visited()).toEqual(["/dictionary"]);
  expect(useSearchStore.getState()).toMatchObject({
    searchMode: "radical",
    selectedRadicals: ["艹"],
  });
});
