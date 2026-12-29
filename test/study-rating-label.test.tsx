// @vitest-environment jsdom

/** Where the rating that rises from its button starts, also below Android's status bar. */
import React from "react";
import { fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { closePage, openDatabases, openPage, settle } from "./real-pages";
import StudyScreen from "@/app/(tabs)/lists/study";

// What the page gets as "react-native".
const { Platform } = await vi.importActual<typeof import("react-native")>("react-native-web");

const STATUS_BAR = 24;

beforeEach(async () => void (await openDatabases()));
afterEach(() => {
  closePage();
  Object.assign(Platform, { OS: "web" });
  vi.restoreAllMocks();
});

it.each(["web", "ios", "android"])("rises from the middle of its button (%s)", async (os) => {
  await openPage(<StudyScreen />, { listId: "l" });
  fireEvent.click(screen.getByRole("button", { name: "Show answer" }));
  await settle();
  const button = screen.getByText("Fail").parentElement!;
  // `measureInWindow` goes by the first and `measure` by the others. Android's first one leaves
  // out the status bar.
  const top = os === "android" ? 600 - STATUS_BAR : 600;
  const seen = { left: 200, top, width: 160, height: 48 };
  vi.spyOn(button, "getBoundingClientRect").mockReturnValue(seen as DOMRect);
  const edges = { offsetLeft: 200, offsetTop: 600, offsetWidth: 160, offsetHeight: 48 };
  for (const [edge, value] of Object.entries(edges))
    Object.defineProperty(button, edge, { value, configurable: true });
  Object.assign(Platform, { OS: os });
  fireEvent.click(button);
  await settle();
  const label = screen.getAllByText("Fail").find((el) => !button.contains(el))!;
  const { left, width, top: start } = label.parentElement!.style;
  expect([left, width, start]).toEqual(["240px", "80px", "592px"]);
});
