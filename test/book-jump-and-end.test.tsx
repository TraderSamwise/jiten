// @vitest-environment jsdom

/** The way back after a jump in a book, its end, and what the library says of it. */
import React from "react";
import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  closePage,
  openDatabases,
  openPage,
  settle,
  tapPercentage,
  tellFromBook,
  type UserDb,
} from "./real-pages";
import BookScreen from "@/app/(tabs)/reader/[bookId]";
import LibraryScreen from "@/app/(tabs)/reader/index";

const LENGTH = 340_000;
const PLACE = 41_990;
let userDb: UserDb;

beforeEach(async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  userDb = await openDatabases();
  const paragraph = "吾輩は猫である。".repeat(50);
  await userDb.runAsync(
    `UPDATE books SET source = 'import', html_content = NULL, raw_content = ?, char_offset = ?,
       total_chars = ?, created_at = '2026-01-01', updated_at = '2026-01-01'`,
    [
      Array(LENGTH / 400)
        .fill(paragraph)
        .join("\n"),
      PLACE,
      LENGTH,
    ],
  );
});
afterEach(() => {
  closePage();
  vi.restoreAllMocks();
});

const place = async () =>
  (await userDb.getFirstAsync<{ char_offset: number }>("SELECT char_offset FROM books"))!
    .char_offset;
const wayBack = () => screen.queryByRole("button", { name: /^Back to / });

/** Moves the slider by so many steps of its keys, and goes there. */
async function jump(steps: number) {
  await tapPercentage();
  const slider = screen.getByRole("slider");
  for (let i = 0; i < Math.abs(steps); i++)
    fireEvent.keyDown(slider, { key: steps > 0 ? "ArrowLeft" : "ArrowRight" });
  await act(async () => void fireEvent.keyDown(slider, { key: "Enter" }));
  await settle(400);
}

describe("a jump in a long book", () => {
  it("has a way back to the very place, also if the slider was only touched", async () => {
    await openPage(<BookScreen />, { bookId: "b" });
    expect(wayBack()).toBeNull();
    await jump(0);
    // One percent is 3,400 letters.
    expect(await place()).not.toBe(PLACE);
    expect(wayBack()!.textContent).toBe("12.3%");
    await act(async () => void fireEvent.click(wayBack()!));
    await settle(400);
    expect(await place()).toBe(PLACE);
    expect(wayBack()).toBeNull();
  });

  it("goes back past a second jump to where the book was read", async () => {
    await openPage(<BookScreen />, { bookId: "b" });
    await jump(2);
    await jump(3);
    await act(async () => void fireEvent.click(wayBack()!));
    await settle(400);
    expect(await place()).toBe(PLACE);
  });
});

describe("the library", () => {
  it.each([
    ["99%", LENGTH - 800, 0],
    ["100%", LENGTH - 200, 1],
  ])("says %s of a book at %i of its letters, read to the end: %i", async (said, at, isRead) => {
    await userDb.runAsync("UPDATE books SET char_offset = ?, read_complete = ?", [at, isRead]);
    await openPage(<LibraryScreen />);
    expect(screen.getByText(new RegExp(`^${said}`))).toBeTruthy();
  });
});

it("says that the book has ended when somebody tries to go on", async () => {
  await openPage(<BookScreen />, { bookId: "b" });
  expect(screen.queryByText("End of the book")).toBeNull();
  await tellFromBook({ type: "pastEnd", sliceId: 1 });
  expect(screen.getAllByText("End of the book").length).toBeGreaterThan(0);
});
