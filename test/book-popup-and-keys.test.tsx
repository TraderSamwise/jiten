// @vitest-environment jsdom

/** What closes the popup of a book, and what its keys do there. */
import React from "react";
import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { closePage, openDatabases, openPage, setFocused, settle, tellFromBook } from "./real-pages";
import { allowAi } from "./ai-allowed";
vi.mock("@/lib/env", () => ({ env: { API_BASE_URL: "http://localhost" } }));

import BookScreen from "@/app/(tabs)/reader/[bookId]";
import { useAuth } from "@/lib/auth";
import { setLastUsedListId } from "@/lib/quick-bookmark";

beforeEach(async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  await openDatabases();
});
afterEach(() => {
  closePage();
  vi.unstubAllGlobals();
  vi.stubGlobal("React", React);
  vi.stubGlobal("__DEV__", false);
  vi.restoreAllMocks();
});

const ANSWER = {
  translation: "A cat.",
  summary: "About a cat.",
  grammar: [],
  vocabulary: [],
  notes: [],
};
const isPopupOpen = () => screen.queryByRole("button", { name: "Bookmark", hidden: true }) !== null;
const isToolbarOpen = () => screen.queryByText("Explain") !== null;
const areSettingsOpen = () => screen.queryByText("Reader Settings") !== null;
const book = () => document.querySelector("article")!;
const openSettings = () => fireEvent.click(screen.getByRole("button", { name: "Reader settings" }));

async function select(text: string) {
  await tellFromBook({ type: "selection", text, place: 0, selectionX: 200, selectionTop: 300 });
  await settle(60);
}

/** What react-native-web calls once the browser has laid the book out. */
async function layOutBook(width: number, height: number) {
  type LaidOut = HTMLElement & { __reactLayoutHandler?: (event: object) => void };
  let view = book().parentElement as LaidOut;
  while (!view.__reactLayoutHandler) view = view.parentElement as LaidOut;
  const layout = { x: 0, y: 0, width, height };
  await act(async () => view.__reactLayoutHandler!({ nativeEvent: { layout } }));
}

async function openPopup() {
  await openPage(<BookScreen />, { bookId: "b" });
  await select("猫");
  expect([isPopupOpen(), isToolbarOpen()]).toEqual([true, true]);
}

it.each(["ArrowLeft", "ArrowRight", "Escape"])(
  "is closed by %s pressed in the book",
  async (key) => {
    await openPopup();
    await tellFromBook({ type: "key", key });
    expect([isPopupOpen(), isToolbarOpen()]).toEqual([false, false]);
  },
);

it("is closed by Escape pressed beside the book", async () => {
  await openPopup();
  fireEvent.keyDown(document.body, { key: "Escape" });
  expect([isPopupOpen(), isToolbarOpen()]).toEqual([false, false]);
});

it("leaves Escape to a dialog that is open over it", async () => {
  setLastUsedListId(null); // else one tap saves it there, without the menu
  await openPopup();
  fireEvent.click(screen.getByRole("button", { name: "Bookmark" }));
  await settle(60);
  const isMenuOpen = document.querySelector("[aria-modal=true]") !== null;
  fireEvent.keyDown(document.body, { key: "Escape" });
  expect([isMenuOpen, isPopupOpen()]).toEqual([true, true]);
});

it("does not stay over the settings, which have the focus then", async () => {
  await openPopup();
  openSettings();
  expect([isPopupOpen(), isToolbarOpen(), areSettingsOpen()]).toEqual([false, false, true]);
  expect(document.activeElement!.textContent).toBe("Reader Settings");
});

it.each(["in", "beside"])("the settings are left by Escape pressed %s the book", async (where) => {
  await openPage(<BookScreen />, { bookId: "b" });
  openSettings();
  fireEvent.click(screen.getByRole("button", { name: "Larger text" }));
  expect(screen.getByText("23")).toBeDefined();
  if (where === "in") await tellFromBook({ type: "key", key: "Escape" });
  else fireEvent.keyDown(document.body, { key: "Escape" });
  expect(areSettingsOpen()).toBe(false);
  // As by "Cancel".
  openSettings();
  expect(screen.getByText("22")).toBeDefined();
});

it("keeps the popup when the book gets another size, without the toolbar beside the word", async () => {
  Object.assign(useAuth(), { getToken: async () => "token" });
  allowAi();
  vi.stubGlobal("fetch", async () => Response.json({ explanation: ANSWER }));
  await openPopup();
  await layOutBook(820, 1000);
  await select("猫");
  await act(async () => void fireEvent.click(screen.getByText("Explain")));
  await settle(60);
  expect(screen.queryByText(/About a cat/)).not.toBeNull();

  // Hidden behind the page of a word, and back.
  await layOutBook(0, 0);
  await layOutBook(820, 1000);
  expect(isToolbarOpen()).toBe(true);
  await layOutBook(1180, 640);
  expect([isPopupOpen(), isToolbarOpen()]).toEqual([true, false]);
  expect(screen.queryByText(/About a cat/)).not.toBeNull();
  await select("猫");
  expect(isToolbarOpen()).toBe(true);
});

it("gives an opened book the keys, unless a button has them or it is behind another tab", async () => {
  await openPage(<BookScreen />, { bookId: "b" });
  expect(document.activeElement).toBe(document.body);
  setFocused(false);
  await tellFromBook({ type: "ready" });
  expect(document.activeElement).toBe(document.body);

  setFocused(true);
  const back = screen.getByRole("button", { name: "Back" });
  // jsdom lays nothing out, so nothing else is in view.
  vi.spyOn(back, "getClientRects").mockReturnValue([{}] as unknown as DOMRectList);
  back.focus();
  await tellFromBook({ type: "ready" });
  expect(document.activeElement).toBe(back);

  // Hidden, as the library is behind the book.
  vi.mocked(back.getClientRects).mockReturnValue([] as unknown as DOMRectList);
  await tellFromBook({ type: "ready" });
  expect(document.activeElement).toBe(book());
});
