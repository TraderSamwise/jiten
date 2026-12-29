// @vitest-environment jsdom

/** The menu of a list, for a keyboard and a screen reader. */
import React from "react";
import { fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { closePage, openDatabases, openPage, pressKey, settle, visited } from "./real-pages";
import { router } from "expo-router";
import ListScreen from "@/app/(tabs)/lists/[id]";
import { useListsStore } from "@/stores/lists";

vi.hoisted(() => {
  // jsdom lacks it, and React would then wait for the event under an old name.
  window.AnimationEvent ??= Event as unknown as typeof AnimationEvent;
});

// Its native half does not load here.
vi.mock("@/components/SwipeableRow", () => ({
  SwipeableRow: ({ children }: { children: React.ReactNode }) => children,
}));

// What the page gets as "react-native".
const { Dimensions, Platform } =
  await vi.importActual<typeof import("react-native")>("react-native-web");

const opener = () => screen.getByRole("button", { name: "List menu" });
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
const nameOf = (el: Element | null) => el?.getAttribute("aria-label");
const escape = async () => {
  fireEvent.keyUp(document.activeElement!, { key: "Escape" });
  await settle();
};
/** jsdom runs no animation, and a dialog that fades waits for the end of it. */
const endAnimations = async () => {
  for (const el of document.querySelectorAll("body > div > div")) fireEvent.animationEnd(el);
  await settle();
};
const scrolls = (el: Element) => getComputedStyle(el).overflowY === "auto";

beforeEach(async () => {
  await useListsStore.getState().load(await openDatabases());
  await openPage(<ListScreen />, { id: "l" });
  // As Chrome does with what scrolls, once its content is taller than itself.
  const focus = HTMLElement.prototype.focus;
  vi.spyOn(HTMLElement.prototype, "focus").mockImplementation(function (this: HTMLElement) {
    if (scrolls(this)) this.tabIndex = -1;
    focus.call(this);
  });
});
afterEach(() => {
  closePage();
  Object.assign(Platform, { OS: "web" });
  vi.restoreAllMocks();
});

const openMenu = async () => {
  await pressKey(opener(), "Enter");
  await settle();
};

it("takes the focus to its title, and has nothing pressable around its entries", async () => {
  await openMenu();
  expect(nameOf(dialog())).toBe("List menu");
  expect(document.activeElement!.textContent).toBe("List menu");
  const entries = [...dialog()!.querySelectorAll("button")];
  expect(entries.map((el) => el.textContent)).toContain("Export List");
  for (const entry of entries)
    expect(entry.parentElement!.closest("[tabindex], button")).toBeNull();
});

it("gives the focus back to its button, with Escape and beside its entries", async () => {
  await openMenu();
  expect(opener().getAttribute("aria-expanded")).toBe("true");
  await escape();
  expect([dialog(), document.activeElement]).toEqual([null, opener()]);
  expect(opener().getAttribute("aria-expanded")).toBe("false");
  await openMenu();
  await pressKey(screen.getByRole("button", { name: "Close" }), "Enter");
  expect([dialog(), document.activeElement]).toEqual([null, opener()]);
});

it("is gone before an entry opens a dialog, which then gives the focus back", async () => {
  await openMenu();
  await pressKey(screen.getByRole("button", { name: "Flashcard Settings" }), "Enter");
  await endAnimations();
  expect(document.querySelectorAll('[aria-modal="true"]')).toHaveLength(1);
  expect(nameOf(dialog())).toBe("Flashcard Settings");
  await escape();
  await endAnimations();
  expect([dialog(), document.activeElement]).toEqual([null, opener()]);
});

it("opens a page once", async () => {
  await openMenu();
  await pressKey(screen.getByRole("button", { name: "Review Statistics" }), "Enter");
  await openMenu();
  await escape();
  expect(visited()).toEqual(["/lists/stats?listId=l"]);
});

it("does not wait on Android, which never tells that it has gone", async () => {
  await openMenu();
  let isMenuThere = false;
  const push = vi.spyOn(router, "push").mockImplementation(() => {
    isMenuThere = dialog() !== null;
  });
  Object.assign(Platform, { OS: "android" });
  fireEvent.click(screen.getByRole("button", { name: "Review Statistics" }));
  await settle();
  expect(push).toHaveBeenCalledTimes(1);
  expect(isMenuThere).toBe(true);
});

it("ends inside a low window", async () => {
  const page = { x: 0, y: 300, left: 0, top: 300, width: 375, height: 350 } as DOMRect;
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(page);
  vi.spyOn(Dimensions, "get").mockReturnValue({ width: 375, height: 650, scale: 1, fontScale: 1 });
  await openMenu();
  const scroller = [...dialog()!.querySelectorAll("*")].find(scrolls) as HTMLElement;
  const top = parseFloat(scroller.parentElement!.style.top);
  expect(top).toBe(304);
  expect(top + parseFloat(scroller.style.maxHeight)).toBeLessThanOrEqual(650 - 8);
});
