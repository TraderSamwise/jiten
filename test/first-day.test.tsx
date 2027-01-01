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

const h = vi.hoisted(() => ({ answer: null as object | null }));
vi.mock("@/lib/word-examples", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/word-examples")>();
  const request = async (access: Parameters<typeof actual.requestWordExampleSentences>[0]) =>
    h.answer ?? actual.requestWordExampleSentences(access);
  return { ...actual, requestWordExampleSentences: request };
});

import BookScreen from "@/app/(tabs)/reader/[bookId]";
import FillBlankScreen from "@/app/(tabs)/lists/fill-blank";
import ContextGameScreen from "@/app/(tabs)/lists/context-game";
import SettingsScreen from "@/app/(tabs)/settings";
import { GamesModal } from "@/components/GamesModal";
import { WordDetail } from "@/components/WordDetail";

beforeEach(async () => void (await openDatabases()));
afterEach(() => {
  closePage();
  h.answer = null;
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

  it("leaves no error beside it if the answer that nobody is signed in comes late", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await openPage(<WordDetail entryId={1} />);
    signOut();
    fireEvent.click(screen.getByText("Generate"));
    await settle(60);
    expect(has("Sign In")).toBe(true);
    expect(has(/check your internet connection/)).toBe(false);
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

  it("is named in the choice of games, with what it needs", async () => {
    signOut();
    await openPage(<GamesModal visible onClose={() => {}} listId="l" />);
    expect(screen.getAllByText(/written by AI. Needs a free account/)).toHaveLength(2);
    closePage();
    await openPage(<GamesModal visible onClose={() => {}} listId="l" />);
    expect(screen.getAllByText("The sentences are written by AI.")).toHaveLength(2);
  });

  it.each([
    ["Fill in the Blank", FillBlankScreen],
    ["Read in Context", ContextGameScreen],
  ])("has a way to sign in where the game %s cannot start without", async (_name, Game) => {
    signOut();
    await openPage(<Game />, { listId: "l" });
    expect(has(/written by AI. That needs a free account/)).toBe(true);
    fireEvent.click(screen.getByText("Sign In"));
    expect(visited()).toEqual(["/sign-in"]);
  });

  it("keeps the sentences that are there, and the way to new ones", async () => {
    const example = { japanese: "猫だ。", reading: "ねこだ。", english: "It is a cat." };
    h.answer = { examples: [example] };
    await openPage(<WordDetail entryId={1} />);
    signOut();
    fireEvent.click(screen.getByText("Generate"));
    await settle(60);
    expect([has("It is a cat."), has("Regenerate"), has("Sign In")]).toEqual([true, true, false]);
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
  expect(version.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(version);
  expect([has("Downloaded Data"), has(/^Dict: /)]).toEqual([true, true]);
  expect(version.getAttribute("aria-expanded")).toBe("true");
  fireEvent.click(version);
  expect(has(/^Dict: /)).toBe(false);
});
