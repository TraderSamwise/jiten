// @vitest-environment jsdom

/** What somebody who has just installed the app is told beforehand, and what is kept from them. */
import React from "react";
import { fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  closePage,
  openDatabases,
  openPage,
  settle,
  signOut,
  tellFromBook,
  visited,
} from "./real-pages";

vi.mock("@/lib/env", () => ({
  env: { API_BASE_URL: "http://localhost", CLERK_PUBLISHABLE_KEY: "pk_test_x" },
}));

import BookScreen from "@/app/(tabs)/reader/[bookId]";
import SettingsScreen from "@/app/(tabs)/settings";
import { WordDetail } from "@/components/WordDetail";

beforeEach(async () => void (await openDatabases()));
afterEach(() => {
  closePage();
  vi.restoreAllMocks();
});

// What is announced stands on the page twice, and the second time it stays there.
const has = (text: string | RegExp) => screen.queryAllByText(text).length > 0;

describe("what the AI writes", () => {
  const explain = async () => {
    await openPage(<BookScreen />, { bookId: "b" });
    await tellFromBook({ type: "selection", text: "猫", selectionX: 10, selectionTop: 100 });
    fireEvent.click(screen.getByText("Explain"));
    await settle(60);
  };

  it("has a way to sign in on the page of a word, and says why, for who is signed out", async () => {
    signOut();
    await openPage(<WordDetail entryId={1} />);
    expect(has("Generated with AI. Needs a free account.")).toBe(true);
    expect(has("Generate")).toBe(false);
    fireEvent.click(screen.getByText("Sign In"));
    expect(visited()).toEqual(["/sign-in"]);
  });

  it("has one in a book as well, in the place of an error", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    signOut();
    await explain();
    expect(has("Explanations are written by AI and need a free account.")).toBe(true);
    expect(has(/check your internet connection/)).toBe(false);
    fireEvent.click(screen.getByText("Sign In"));
    expect(visited()).toEqual(["/sign-in"]);
  });

  it("says nothing of an account to who has one, and gives the reason if it fails", async () => {
    await openPage(<WordDetail entryId={1} />);
    expect(["Generate", "Generated with AI", "Sign In"].map(has)).toEqual([true, true, false]);
    closePage();
    await openDatabases();
    await explain();
    expect([has(/check your internet connection/), has("Sign In")]).toEqual([true, false]);
  });
});

it("Settings keep what support may ask for behind the version", async () => {
  await openPage(<SettingsScreen />);
  expect([has("Downloaded Data"), has(/^Dict: /)]).toEqual([false, false]);
  const version = screen.getByRole("button", { name: /^Version \d/ });
  fireEvent.click(version);
  expect([has("Downloaded Data"), has(/^Dict: /)]).toEqual([true, true]);
  fireEvent.click(version);
  expect(has(/^Dict: /)).toBe(false);
});
