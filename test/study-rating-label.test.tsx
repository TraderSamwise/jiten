// @vitest-environment jsdom

/** Where the rating that rises from its button starts, also below Android's status bar. */
import React from "react";
import { fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { closePage, openDatabases, openPage, settle, type UserDb } from "./real-pages";
import StudyScreen from "@/app/(tabs)/lists/study";

// What the page gets as "react-native".
const { Platform } = await vi.importActual<typeof import("react-native")>("react-native-web");

const STATUS_BAR = 24;

let userDb: UserDb;
beforeEach(async () => void (userDb = await openDatabases()));
afterEach(() => {
  closePage();
  Object.assign(Platform, { OS: "web" });
  vi.restoreAllMocks();
});

/** Those that rise, by where they start, with the buttons one beside the other. */
const rising = () =>
  [...document.querySelectorAll<HTMLElement>("[style*=fixed]")]
    .filter((each) => /^(Fail|Hard|Pass|Easy!)$/.test(each.textContent!))
    .map((each) => [each.textContent, parseFloat(each.style.left)]);

it.each([
  ["Again", "Fail", 0],
  ["Hard", "Hard", 100],
  ["Good", "Pass", 200],
  ["Easy", "Easy!", 300],
])("rises from its own of four buttons (%s)", async (name, label, left) => {
  await userDb.runAsync("UPDATE lists SET flashcard_mode = 'srs'");
  await userDb.runAsync(
    `INSERT INTO srs_cards (id, entry_id, list_id, due, stability, difficulty, elapsed_days,
       scheduled_days, reps, lapses, state, last_review, created_at, updated_at)
     VALUES ('c', 1, 'l', '2026-01-02', 5, 5, 0, 3, 5, 0, 2, '2026-01-01', '', '')`,
  );
  await openPage(<StudyScreen />, { listId: "l" });
  const buttons = ["Again", "Hard", "Good", "Easy"].map((each) => screen.getByText(each));
  for (const [i, { parentElement }] of buttons.entries())
    vi.spyOn(parentElement!, "getBoundingClientRect").mockReturnValue({
      ...{ left: i * 100, top: 600, width: 80, height: 48 },
    } as DOMRect);
  await settle(320);
  fireEvent.click(screen.getByText(name).parentElement!);
  await settle();
  expect(rising()).toEqual([[label, left]]);
});

it("rises from Pass, held down for Easy, where there are two buttons", async () => {
  await openPage(<StudyScreen />, { listId: "l" });
  await settle(320);
  const pass = screen.getByText("Pass").parentElement!;
  vi.spyOn(pass, "getBoundingClientRect").mockReturnValue({
    ...{ left: 200, top: 600, width: 80, height: 48 },
  } as DOMRect);
  fireEvent.mouseDown(pass);
  await settle(700);
  fireEvent.mouseUp(pass);
  fireEvent.click(pass);
  await settle();
  expect(rising()).toEqual([["Easy!", 200]]);
});

it("rises once when the rating of an earlier card is changed", async () => {
  await openPage(<StudyScreen />, { listId: "l" });
  await settle(320);
  fireEvent.click(screen.getByText("Fail").parentElement!);
  // Its label is only drawn at the end of a wait, and then goes after 900 ms.
  await settle();
  await settle(1000);
  fireEvent.click(screen.getByRole("button", { name: "Previous card" }));
  await settle(320);
  expect(rising()).toEqual([]);
  fireEvent.click(screen.getByText("Pass").parentElement!);
  await settle(200);
  expect(rising().map(([label]) => label)).toEqual(["Pass"]);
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
