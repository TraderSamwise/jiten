// @vitest-environment jsdom

/** The list of the words on the page of a book, for who cannot point at one. */
import React from "react";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  closePage,
  openDatabases,
  openPage,
  settle,
  tellFromBook,
  toldToBook,
  tapPercentage,
} from "./real-pages";
import { heard } from "./heard";

const phone = vi.hoisted(() => ({ isOn: true, focused: [] as (string | null)[] }));
vi.mock("@/lib/screen-reader", () => ({
  useIsScreenReaderOn: () => phone.isOn,
  focusScreenReader: ({ current }: { current: HTMLElement | null }) =>
    void phone.focused.push(current!.getAttribute("aria-label") ?? current!.textContent),
}));
vi.mock("@/lib/env", () => ({ env: { API_BASE_URL: "http://localhost" } }));

import BookScreen from "@/app/(tabs)/reader/[bookId]";

beforeEach(async () => {
  Object.assign(phone, { isOn: true, focused: [] });
  vi.spyOn(console, "log").mockImplementation(() => {});
  await openDatabases();
});
afterEach(() => {
  vi.useRealTimers();
  closePage();
  vi.restoreAllMocks();
});

const TITLE = "Words on this page";
async function open() {
  await openPage(<BookScreen />, { bookId: "b" });
  // The list waits for the book, which has its first page by then.
  await waitFor(() => expect(screen.queryByText("Preparing the book")).toBeNull());
  await settle();
}
const button = (name: string) => screen.getByRole("button", { name });
const list = () => screen.queryByTestId("page-words");
const rows = () => heard(screen.getByTestId("page-words").lastElementChild!);
const isPopupOpen = () => screen.queryByRole("button", { name: "Bookmark" }) !== null;
const isBookRead = () => document.querySelector("article")!.closest("[aria-hidden=true]") === null;

const said = () => document.querySelector("[aria-live=polite]")!.textContent;

const PAGE = {
  html: "<p>猫、犬、猫</p>",
  runs: [
    { text: "猫", place: 70, from: 0, to: 1 },
    { text: "犬", place: 72, from: 0, to: 1 },
    { text: "猫", place: 74, from: 0, to: 1 },
  ],
};
const answer = (page: object = PAGE) => {
  const { request } = toldToBook("readPage").at(-1)!;
  return tellFromBook({ type: "pageText", request, ...page });
};
async function openList() {
  await open();
  fireEvent.click(button(TITLE));
  await answer();
  await settle(60);
}

it("is offered only while a screen reader runs, and asks for nothing before it is opened", async () => {
  phone.isOn = false;
  await open();
  expect(screen.queryByRole("button", { name: TITLE })).toBeNull();
  closePage();
  phone.isOn = true;
  await open();
  expect(button(TITLE)).toBeDefined();
  expect([list(), toldToBook("readPage")]).toEqual([null, []]);
});

it("has the words in their order, each with its reading and marked as Japanese", async () => {
  await openList();
  expect(rows()).toEqual(["猫, ねこ", "犬, いぬ", "猫, ねこ"]);
  const [cat] = within(list()!).getAllByRole("button", { name: "猫, ねこ" });
  expect(cat.lang).toBe("ja");
  // Seen too, for who hears and sees a little.
  expect(cat.textContent).toBe("猫ねこ");
  expect(isBookRead()).toBe(false);
  expect(phone.focused).toEqual([TITLE]);
  expect(said()).toBe("3 words");
});

it("opens the popup of a tap for a word, and is back on it once that is closed", async () => {
  await openList();
  fireEvent.click(within(list()!).getAllByRole("button", { name: "猫, ねこ" })[1]);
  expect(toldToBook("tapWord")).toEqual([{ type: "tapWord", place: 74, offset: 0 }]);
  const before = list();
  await tellFromBook({ type: "tap", text: "猫、犬、猫", tapOffset: 4, place: 74, x: 1, y: 1 });
  await settle(60);
  expect(isPopupOpen()).toBe(true);
  // Neither read out nor in the way of the book, where the word is marked.
  expect([list()!.getAttribute("aria-hidden"), list()!.style.opacity]).toEqual(["true", "0"]);

  fireEvent.click(button("Close"));
  await settle();
  expect(isPopupOpen()).toBe(false);
  expect(list()).toBe(before);
  expect([list()!.getAttribute("aria-hidden"), rows().length]).toEqual([null, 3]);
  expect(phone.focused).toEqual([TITLE, "猫, ねこ"]);
  // Nothing was asked or told that would move the book.
  expect(toldToBook("reloadContent").concat(toldToBook("scrollTo"))).toEqual([]);

  fireEvent.click(within(list()!).getByRole("button", { name: "Close" }));
  expect([list(), isBookRead()]).toEqual([null, true]);
});

it("says that there are no words, or that it failed, and then tries again", async () => {
  await open();
  fireEvent.click(button(TITLE));
  await answer({ html: "", runs: [] });
  expect(rows()).toEqual(["There are no Japanese words on this page."]);
  expect(said()).toBe("There are no Japanese words on this page.");
  fireEvent.click(within(list()!).getByRole("button", { name: "Close" }));

  vi.spyOn(console, "warn").mockImplementation(() => {});
  fireEvent.click(button(TITLE));
  await answer({ html: null, runs: [] });
  expect(rows()[0]).toBe("The words of this page could not be listed.");
  fireEvent.click(button("Try again"));
  await answer();
  await settle(60);
  expect(rows()).toHaveLength(3);
});

it("is back also from a word for which nothing was found", async () => {
  await openList();
  fireEvent.click(within(list()!).getByRole("button", { name: "犬, いぬ" }));
  await tellFromBook({ type: "error", message: "The word is no longer on the page" });
  expect(list()!.getAttribute("aria-hidden")).toBe("true");
  fireEvent.click(button("Close"));
  expect([list()!.getAttribute("aria-hidden"), rows().length]).toEqual([null, 3]);

  await tellFromBook({ type: "tap", text: "々", tapOffset: 0, place: 72, x: 1, y: 1 });
  await settle(60);
  expect(said()).toMatch(/^No results/);
  expect(list()!.getAttribute("aria-hidden")).toBe("true");
  fireEvent.click(button("Close"));
  expect([list()!.getAttribute("aria-hidden"), rows().length]).toEqual([null, 3]);
});

it("fails, instead of waiting for ever, if the book does not answer", async () => {
  await open();
  vi.useFakeTimers();
  fireEvent.click(button(TITLE));
  expect(rows()).toEqual(["Loading the words"]);
  act(() => void vi.advanceTimersByTime(5_000));
  vi.useRealTimers();
  expect(rows()[0]).toBe("The words of this page could not be listed.");
});

it("is not filled with an earlier page, and gives way to the settings", async () => {
  await open();
  fireEvent.click(button(TITLE));
  const { request } = toldToBook("readPage")[0];
  fireEvent.click(button(TITLE));
  expect(list()).toBeNull();
  fireEvent.click(button(TITLE));
  await act(() => tellFromBook({ type: "pageText", request, ...PAGE }));
  await settle(60);
  expect(rows()).toEqual(["Loading the words"]);
  fireEvent.click(button("Reader settings"));
  expect(list()).toBeNull();
});

it("takes the place of the slider for another place", async () => {
  await open();
  await tapPercentage();
  const isSliderOpen = () => screen.queryByRole("slider") !== null;
  expect(isSliderOpen()).toBe(true);
  fireEvent.click(button(TITLE));
  expect([isSliderOpen(), list() === null]).toEqual([false, false]);
});
