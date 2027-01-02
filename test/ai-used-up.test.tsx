// @vitest-environment jsdom

/** What each screen that asks the AI says when none is to be had, with the answers the server gives then. */
import React from "react";
import { fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { closePage, openDatabases, openPage, setCourse, settle, tellFromBook } from "./real-pages";
import { allowAi } from "./ai-allowed";

vi.mock("@/lib/env", () => ({ env: { API_BASE_URL: "http://localhost" } }));
vi.mock("@/db/rtk-frames", async (original) => ({
  ...(await original<object>()),
  loadUnitFrames: async () => [{ literal: "猫", index: 244, keyword: "cat", lesson: 10 }],
}));

import { AI_UNAVAILABLE, AI_USED_UP } from "@/lib/ai-errors";
import { useAuth } from "@/lib/auth";
import NodeScreen from "@/app/(tabs)/learn/node";
import ContextGameScreen from "@/app/(tabs)/lists/context-game";
import FillBlankScreen from "@/app/(tabs)/lists/fill-blank";
import BookScreen from "@/app/(tabs)/reader/[bookId]";
import { WordDetail } from "@/components/WordDetail";
import { useListsStore } from "@/stores/lists";

const resetAt = Date.UTC(2027, 0, 2) / 1000;
const refusal = (status: number, body: object) => async () => Response.json(body, { status });

const FAILURES: [string, () => Promise<Response>, string | RegExp][] = [
  [
    "the credit is used up",
    refusal(503, { error: AI_USED_UP, code: "ai_unavailable" }),
    "The AI is used up for now. Everything else works as usual.",
  ],
  [
    "the server has no key that works",
    refusal(503, { error: AI_UNAVAILABLE, code: "ai_unavailable" }),
    "The AI is not available at the moment. Everything else works as usual.",
  ],
  [
    "the user's own day is used up",
    refusal(429, { error: "", code: "quota_exceeded", quota: { resetAt } }),
    /^You have used up your AI for today\. It is back on .+\. Everything else works as usual\.$/,
  ],
  [
    "the day of all users is used up",
    refusal(429, { error: "", code: "global_quota_exceeded", resetAt }),
    /^Jiten's AI is used up for today\. It is back on .+\. Everything else works as usual\.$/,
  ],
  [
    "there is no connection",
    () => Promise.reject(new TypeError("Failed to fetch")),
    "Could not reach Jiten. Check your internet connection and try again.",
  ],
];

const press = async (name: string) => {
  fireEvent.click(screen.getByText(name));
  await settle(60);
};

/** Each page, what asks its AI, and what still can be pressed then. */
const PAGES: [string, () => Promise<unknown>, string, string][] = [
  ["the page of a word", () => openPage(<WordDetail entryId={1} />), "Generate", "Generate"],
  [
    "a frame of the course",
    async () => {
      setCourse(true);
      await openPage(<NodeScreen />, { unit: "10", node: "0" });
    },
    "Generate",
    "Write a story",
  ],
  [
    "a book",
    async () => {
      await openPage(<BookScreen />, { bookId: "b" });
      await tellFromBook({ type: "selection", text: "猫", selectionX: 10, selectionTop: 100 });
    },
    "Explain",
    "Copy",
  ],
  ["Read in Context", () => openPage(<ContextGameScreen />, { listId: "l" }), "Start", "Start"],
  ["Fill in the Blank", () => openPage(<FillBlankScreen />, { listId: "l" }), "Start", "Start"],
];

beforeEach(async () => {
  await useListsStore.getState().load(await openDatabases());
  Object.assign(useAuth(), { getToken: async () => "token" });
  allowAi();
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  closePage();
  vi.unstubAllGlobals();
  vi.stubGlobal("React", React);
  vi.stubGlobal("__DEV__", false);
  vi.restoreAllMocks();
});

describe.each(PAGES)("%s", (_name, open, ask, still) => {
  it.each(FAILURES)("says so when %s", async (_failure, answer, message) => {
    vi.stubGlobal("fetch", vi.fn(answer));
    await open();
    await press(ask);
    // On the page, and to a screen reader.
    const said = screen.getAllByText(message);
    expect(said.some((each) => each.closest("[aria-live]"))).toBe(true);
    expect(said.some((each) => !each.closest("[aria-live]"))).toBe(true);
    expect(screen.queryAllByRole("progressbar")).toEqual([]);
    expect(screen.getByText(still)).toBeTruthy();
  });
});
