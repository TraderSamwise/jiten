// @vitest-environment jsdom

/** The number of due cards on the pages of the lists, beside the one a session then shows. */
import React from "react";
import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { closePage, openDatabases, openPage, settle, type UserDb } from "./real-pages";

vi.mock("@/lib/env", () => ({ env: { API_BASE_URL: "http://localhost" } }));
vi.mock("@/components/BuiltInLists", () => ({
  withBuiltInLists: (Page: unknown) => Page,
  PreparingLists: () => null,
}));

import ListScreen from "@/app/(tabs)/lists/[id]";
import ListsScreen from "@/app/(tabs)/lists/index";
import StudyScreen from "@/app/(tabs)/lists/study";
import { DueCardsSection } from "@/components/DueCardsSection";
import { useListsStore } from "@/stores/lists";
import { dateToSrsEpochDays } from "@/stores/simple-srs";

let db: UserDb;

beforeEach(async () => {
  vi.stubEnv("TZ", "Europe/Berlin");
  vi.useFakeTimers({ now: new Date("2026-05-14T09:00:00"), toFake: ["Date"] });
  db = await openDatabases();
});
afterEach(() => {
  closePage();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

/** A graduated card, due at a local time and so many days after its last answer. */
const graduated = (due: string, interval = 4) => ({
  simple_stage: 1,
  simple_n: due, // read in makeList(), by the clock of the test
  simple_interval: interval,
});
const LEARNING = { simple_stage: 0, simple_n: 0, simple_interval: 1 / 3 };
const YESTERDAY = "2026-05-13T12:00:00";

type Card = Record<string, string | number>;

/** The list has four words, and these cards for the first of them. */
async function makeList(mode: "srs" | "simple_srs", perSession: number | null, cards: Card[]) {
  await db.runAsync(
    "UPDATE lists SET flashcard_mode = ?, configured = 1, new_per_session = ? WHERE id = 'l'",
    [mode, perSession],
  );
  for (const [i, card] of cards.entries()) {
    await db.runAsync(
      `INSERT INTO srs_cards (id, entry_id, list_id, due, stability, difficulty, elapsed_days,
         scheduled_days, reps, lapses, state, front_mode, back_mode, created_at, updated_at)
       VALUES (?, ?, 'l', '2026-05-01T00:00:00.000Z', 1, 5, 1, 1, 1, 0, 0, 'kanji', 'english', ?, ?)`,
      [`c${i + 1}`, i + 1, ...Array(2).fill(new Date(YESTERDAY).toISOString())],
    );
    for (const [column, value] of Object.entries(card))
      await db.runAsync(`UPDATE srs_cards SET ${column} = ? WHERE id = ?`, [
        typeof value === "string" ? dateToSrsEpochDays(new Date(value)) : value,
        `c${i + 1}`,
      ]);
  }
}
async function openList() {
  await useListsStore.getState().load(db);
  await openPage(<ListScreen />, { id: "l" });
}
const button = () => screen.getByRole("button", { name: /^Study/ }) as HTMLButtonElement;
const label = () => button().textContent;
async function comeBackAt(time: string) {
  vi.setSystemTime(new Date(time));
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  fireEvent(document, new Event("visibilitychange"));
  await settle();
}
/** What the session counts at its top, or what it says instead. */
async function startSession() {
  closePage();
  await openPage(<StudyScreen />, { listId: "l" });
  const text = document.body.textContent!.replaceAll("\u00a0", " ");
  return text.match(/0 \/ \d+ (due|new)( · 0 \/ \d+ new)?|Nothing to study!/)?.[0];
}

describe("the Study button of a list in the simple mode", () => {
  const overdue = graduated(YESTERDAY);
  const later = graduated("2026-05-20T12:00:00");

  it.each([
    ["all that are due", null, [overdue, overdue, overdue, LEARNING], "Study (4 due)", "0 / 4 due"],
    [
      "the new words that come after them",
      1,
      [overdue, later],
      "Study (1 due, 1 new)", // of two that are left
      "0 / 1 due · 0 / 1 new",
    ],
    [
      "of those in learning only as many as the session takes",
      1,
      [LEARNING, LEARNING, LEARNING, LEARNING],
      "Study (3 due)",
      "0 / 3 due",
    ],
    [
      "those due tonight, without the one finished this morning",
      null,
      [graduated("2026-05-15T02:30:00"), graduated("2026-05-14T23:00:00", 0.6), later, later],
      "Study (1 due)",
      "0 / 1 due",
    ],
    ["only new words", 3, [later], "Study (3 new)", "0 / 3 new"],
    ["nothing", null, [later, later, later, later], "Study", "Nothing to study!"],
  ])("counts %s", async (_, perSession, cards, text, top) => {
    await makeList("simple_srs", perSession, cards);
    await openList();
    expect([label(), button().disabled]).toEqual([text, text === "Study"]);
    expect(await startSession()).toBe(top);
  });

  it("leaves out a word that was removed, though its card lives on", async () => {
    await makeList("simple_srs", null, [overdue, overdue, later, later]);
    await db.runAsync("UPDATE list_entries SET deleted_at = 'x' WHERE entry_id = 1");
    await openList();
    expect(label()).toBe("Study (1 due)");
    expect(await startSession()).toBe("0 / 1 due");
  });

  it("counts again on a new study day, and for another limit of new words", async () => {
    await makeList("simple_srs", null, [graduated("2026-05-15T12:00:00"), later]);
    await openList();
    expect(label()).toBe("Study (2 new)");
    await comeBackAt("2026-05-15T02:59:00");
    expect(label()).toBe("Study (2 new)");
    await comeBackAt("2026-05-15T03:00:00");
    expect(label()).toBe("Study (1 due, 2 new)");
    await db.runAsync("UPDATE lists SET new_per_session = 1");
    act(() => useListsStore.getState().updateList("l", { newPerSession: 1 }));
    await settle();
    expect(label()).toBe("Study (1 due, 1 new)");
  });

  it("agrees with the statistics, also on a list that was never opened", async () => {
    await makeList("simple_srs", 3, []);
    await openList();
    expect(label()).toBe("Study (3 new)");
    closePage();
    await openPage(<DueCardsSection listId="l" flashcardMode="simple_srs" showHeader={false} />);
    expect(document.body.textContent).toMatch(/^TodayTomorrow.*New in a session3$/);
  });

  it("has no limit for flagged words, as their session has none", async () => {
    await db.runAsync(
      `INSERT INTO lists (id, name, flashcard_mode, new_per_session, created_at, updated_at)
       VALUES ('_marked_1', 'Marked', 'simple_srs', 3, '', '')`,
    );
    await db.runAsync("UPDATE list_entries SET list_id = '_marked_1'");
    await openPage(
      <DueCardsSection listId="_marked_1" flashcardMode="simple_srs" showHeader={false} />,
    );
    expect(document.body.textContent).toMatch(/New in a session4$/);
  });
});

describe("the Lists page", () => {
  const openLists = async () => {
    await useListsStore.getState().load(db);
    await openPage(<ListsScreen />);
  };
  const isNamed = (name: string) => screen.queryByRole("button", { name }) !== null;
  const shown = () => document.body.textContent!.match(/\d+ due/g);
  const DUE = { state: 2, simple_stage: 1, simple_n: YESTERDAY, simple_interval: 4 };
  const LATER = { ...DUE, simple_n: "2026-05-20T12:00:00" };

  it.each(["srs", "simple_srs"] as const)(
    "has beside a list the number that its session shows (%s)",
    async (mode) => {
      await makeList(mode, null, [DUE, DUE, DUE, LATER]);
      await db.runAsync("UPDATE srs_cards SET due = '2026-05-20T12:00:00.000Z' WHERE id = 'c4'");
      await openLists();
      expect([shown(), isNamed("Animals, 3 due")]).toEqual([["3 due"], true]);
      // Told once, with the name.
      const box = screen.getByText("3 due").parentElement!; // the phones do not hide a text
      expect(box.getAttribute("aria-hidden")).toBe("true");
      expect(await startSession()).toBe("0 / 3 due");
    },
  );

  it("has it beside a built-in list too", async () => {
    await makeList("srs", null, [DUE]);
    await db.runAsync("UPDATE lists SET is_default = 1");
    await openLists();
    // They open by themselves, as there are no others.
    await screen.findByRole("button", { name: "Animals, 1 due" });
  });

  it("has nothing where nothing is due, until a new study day begins", async () => {
    await makeList("simple_srs", null, [{ ...DUE, simple_n: "2026-05-15T12:00:00" }]);
    await openLists();
    expect([shown(), isNamed("Animals")]).toEqual([null, true]);
    await comeBackAt("2026-05-15T02:59:00");
    expect(shown()).toBe(null);
    await comeBackAt("2026-05-15T03:00:00");
    expect(shown()).toEqual(["1 due"]);
  });

  it("counts again once an answer is saved that was under way as the page came into view", async () => {
    await makeList("srs", null, [{ state: 2 }, { state: 2 }]);
    await useListsStore.getState().load(db);
    await openPage(<ListsScreen />);
    await screen.findByText("2 due");
    // As the session does that was left meanwhile.
    await db.runAsync("UPDATE srs_cards SET due = '2026-06-01T00:00:00.000Z' WHERE id = 'c1'");
    await act(() => useListsStore.getState().loadProgress(db));
    await settle();
    expect(screen.queryByText("1 due")).not.toBeNull();
  });

  it("says that it could not count, and shows the lists all the same", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await makeList("srs", null, [DUE]);
    await useListsStore.getState().load(db);
    const read = db.getAllAsync;
    db.getAllAsync = async (sql, params) => {
      if (sql.includes("AS due")) throw new Error("disk I/O error");
      return read(sql, params);
    };
    await openPage(<ListsScreen />);
    const reason = "The due cards could not be counted: disk I/O error";
    expect(screen.getAllByText(reason)).not.toEqual([]); // also announced
    expect([shown(), isNamed("Animals")]).toEqual([null, true]);
    // Gone while it tries, and there again as that fails too.
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(isNamed("Try again")).toBe(false);
    await settle();
    db.getAllAsync = read;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await settle();
    expect([shown(), isNamed("Try again")]).toEqual([["1 due"], false]);
  });
});
