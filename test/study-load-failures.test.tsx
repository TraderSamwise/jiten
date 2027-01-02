// @vitest-environment jsdom

/** What the pages of the flashcards say when their cards cannot be read or a session not begun. */
import React from "react";
import { fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  comeBack,
  has,
  holdDictionary,
  holdUserDb,
  leaveStudy,
  LIST,
  onGoBack,
  openBench,
  openScreen,
  openStudy,
  press,
  shown,
  storedList,
  studyList,
  swapDictionary,
  useStudyClock,
  wait,
  type StudyBench,
} from "./study-screen";
import * as search from "@/db/search";
import MarkedForReview from "@/app/(tabs)/lists/marked-for-review";
import { SmartReviewModal } from "@/components/SmartReviewModal";
import { useListsStore } from "@/stores/lists";

const alerts = vi.fn();
beforeEach(() => {
  useStudyClock("2026-03-10T10:00:00Z");
  alerts.mockClear();
  vi.spyOn(window, "alert").mockImplementation(alerts);
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(async () => {
  await leaveStudy();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const hasRating = () => has(/^(Pass|Fail|Good|Again)/);

describe.each(["srs", "simple_srs", "add_order"] as const)("a session (%s)", (mode) => {
  const failDictionary = () =>
    vi.spyOn(search, "getEntries").mockRejectedValue(new Error("disk I/O error"));

  it("that cannot be loaded says why, and begins with Try again", async () => {
    await openBench({ mode, words: 3 });
    const failure = failDictionary();
    await openStudy();
    expect(has("The list could not be loaded: disk I/O error")).toBe(true);
    expect(hasRating()).toBe(false);
    await press("Try again");
    expect(has("The list could not be loaded: disk I/O error")).toBe(true);
    failure.mockRestore();
    await press("Try again");
    expect(has(/could not be loaded/)).toBe(false);
    expect(shown()).toBe(1);
    expect(alerts).not.toHaveBeenCalled();
  });

  it("shows no card that the new mode cannot rate if its own cannot be loaded", async () => {
    const bench = await openBench({ mode, words: 3 });
    await openStudy();
    const failure = failDictionary();
    await press("Settings");
    await press("Options");
    await press(mode === "add_order" ? "FSRS" : "Sequential");
    await press("Save");
    expect(has("The list could not be loaded: disk I/O error")).toBe(true);
    expect(hasRating()).toBe(false);
    for (const key of ["1", "2", "3", " "]) {
      fireEvent.keyDown(document.body, { key });
      await wait(400);
    }
    expect(await bench.db.getAllAsync("SELECT * FROM practice_events")).toEqual([]);
    failure.mockRestore();
    await press("Try again");
    expect(shown()).toBe(1);
    expect(alerts).not.toHaveBeenCalled();
  });

  it("begins by itself as another dictionary comes", async () => {
    await openBench({ mode, words: 3 });
    const failure = failDictionary();
    await openStudy();
    expect(has(/could not be loaded/)).toBe(true);
    failure.mockRestore();
    await swapDictionary();
    expect(has(/could not be loaded/)).toBe(false);
    expect(shown()).toBe(1);
  });

  it("keeps waiting for cards that are on their way", async () => {
    const bench = await openBench({ mode, words: 3 });
    bench.failReads((sql) => /list_entries|srs_cards/.test(sql), new Error("Null connection"));
    await openStudy();
    expect([has("Loading study session..."), hasRating()]).toEqual([true, false]);
    bench.failReads(null);
    await holdUserDb(false);
    await holdUserDb(true);
    expect(shown()).toBe(1);
  });
});

it.each([
  ["the database", holdUserDb],
  ["the dictionary", holdDictionary],
])("a session that waits for %s can be left after two seconds", async (_what, hold) => {
  const goBack = vi.fn();
  onGoBack(goBack);
  await openBench({ mode: "srs", words: 3 });
  await hold(false);
  await openStudy();
  const close = () => screen.queryByRole("button", { name: "Close" });
  expect([has("Loading study session..."), close()]).toEqual([true, null]);
  await wait(2_000);
  expect(has("Loading study session...")).toBe(true);
  fireEvent.click(close()!);
  expect(goBack).toHaveBeenCalledOnce();

  await hold(true);
  expect(shown()).toBe(1);
});

it.each(["srs", "simple_srs"] as const)(
  "a session (%s) goes on with the card in view if it only cannot be loaded anew",
  async (mode) => {
    const bench = await openBench({ mode, words: 3 });
    await openStudy();
    await bench.db.runAsync("UPDATE srs_cards SET reps = 9 WHERE id = 'card2'");
    bench.failReads((sql) => /deleted_at IS NULL/.test(sql));
    await comeBack(); // finds an answer that was given elsewhere
    bench.failReads(null);
    expect(alerts).toHaveBeenCalledOnce();
    expect(alerts.mock.calls[0][0]).toContain("The list could not be loaded: disk I/O error");
    expect(shown()).toBe(1);
    await press(/^Pass/);
    expect(await bench.db.getAllAsync("SELECT entry_id FROM practice_events")).toHaveLength(1);
  },
);

describe("a list that is not known yet", () => {
  const openUnknown = async () => {
    const bench = await openBench({ mode: "srs", words: 3 });
    useListsStore.setState({ lists: [] });
    return bench;
  };

  it("can be read again", async () => {
    const bench = await openUnknown();
    bench.failReads((sql) => /FROM lists/.test(sql));
    await openStudy();
    expect(has("The list could not be loaded: disk I/O error")).toBe(true);
    bench.failReads(null);
    await press("Try again");
    expect(shown()).toBe(1);
  });

  it("is waited for while another window has the database", async () => {
    const bench = await openUnknown();
    bench.failReads(() => true, new Error("Null connection"));
    await openStudy();
    expect(has("Loading study session...")).toBe(true);
    bench.failReads(null);
    await holdUserDb(false);
    await holdUserDb(true);
    expect(shown()).toBe(1);
  });

  it("is named missing only if it is", async () => {
    await openUnknown();
    studyList("none");
    await openStudy();
    expect(has("That study session could not be opened.")).toBe(true);
  });
});

async function flag({ db }: StudyBench, ...ids: number[]) {
  for (const id of ids)
    await db.runAsync(
      "INSERT INTO review_marks (id, entry_id, list_id, marked_at) VALUES (?, ?, ?, ?)",
      [`mark${id}`, id, LIST, new Date(Date.now() - 60_000).toISOString()],
    );
}

describe("the marked cards", () => {
  it("say why they cannot be read, and are read again", async () => {
    const bench = await openBench({ mode: "srs", words: 3 });
    await flag(bench, 1);
    bench.failReads((sql) => /review_marks/.test(sql));
    await openScreen(MarkedForReview);
    expect(has("The marked cards could not be loaded: disk I/O error")).toBe(true);
    bench.failReads(null);
    await press("Try again");
    expect(has("Last 7 days")).toBe(true);
  });

  it("say why they cannot be studied", async () => {
    const bench = await openBench({ mode: "srs", words: 3 });
    await flag(bench, 1);
    await openScreen(MarkedForReview);
    bench.refuse((sql) => /INSERT/.test(sql));
    await press("Study");
    expect(alerts).toHaveBeenCalledOnce();
    expect(alerts.mock.calls[0][0]).toContain("could not be opened: Write refused");
    expect(has("Study")).toBe(true);
  });
});

describe("Smart Review", () => {
  const open = () =>
    openScreen(() => <SmartReviewModal visible onClose={() => {}} sourceList={storedList()} />);

  it("does not say that nothing is flagged if it could not count", async () => {
    const bench = await openBench({ mode: "srs", words: 3 });
    await flag(bench, 1);
    bench.failReads((sql) => /review_marks/.test(sql));
    await open();
    expect(has(/^No flagged cards/)).toBe(false);
    expect(has("The flagged cards could not be counted: disk I/O error")).toBe(true);
    bench.failReads(null);
    await press("Try again");
    expect(has(/^1 flagged card/)).toBe(true);
  });

  it("says why it could not be started", async () => {
    const bench = await openBench({ mode: "srs", words: 3 });
    await flag(bench, 1);
    await open();
    bench.refuse((sql) => /INSERT/.test(sql));
    await press("Start");
    expect(has("The review could not be started: Write refused. Try again.")).toBe(true);
    expect(has("Start")).toBe(true);
  });
});
