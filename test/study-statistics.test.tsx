// @vitest-environment jsdom

/** The due cards, the statistics and the flags, on a local user database. */
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { AppState } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb } from "./test-db";
import type { WrappedUserDb } from "@/db/user-db";

const h = vi.hoisted(() => ({
  userDb: null as unknown,
  dictDb: {} as object | null,
  listId: undefined as string | undefined,
  lastSyncAt: null as string | null,
  /** Lookups in the dictionary, each waiting to be let through. */
  lookups: [] as { ids: number[]; answer: (has?: number[]) => void }[],
}));

vi.mock("react-native", async () => {
  const { AppState } = await vi.importActual<any>("./__mocks__/react-native");
  const Box = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>;
  return {
    AppState,
    View: Box,
    ScrollView: Box,
    ActivityIndicator: () => <span>loading</span>,
    Platform: { OS: "web" },
    Pressable: ({ children, onPress }: { children?: React.ReactNode; onPress?: () => void }) => (
      <div role="button" onClick={onPress}>
        {children}
      </div>
    ),
    useWindowDimensions: () => ({ width: 400, height: 800 }),
  };
});
vi.mock("nativewind", () => ({ useColorScheme: () => ({ colorScheme: "light" }) }));
vi.mock("react-native-svg", () => ({ default: () => null, Rect: () => null }));
vi.mock("expo-router", () => ({
  useLocalSearchParams: () => ({ listId: h.listId }),
  useRouter: () => ({}),
}));
vi.mock("jotai", async (original) => ({
  ...(await original<object>()),
  useAtomValue: () => RESET_HOUR,
}));
vi.mock("@/stores/settings", () => ({ dayResetHourAtom: {} }));
vi.mock("@/lib/icons", () => {
  const names = ["ChevronLeft", "ChevronRight", "ChevronDown", "Check", "X"];
  return Object.fromEntries(names.map((name) => [name, () => <i>{name}</i>]));
});
vi.mock("@/lib/navigation", () => ({ useTabRouter: () => ({}), useSafeGoBack: () => () => {} }));
vi.mock("@/components/CustomHeaderScreen", () => ({
  CustomHeaderScreen: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  useWebBackdrop: () => ({ insets: { bottom: 0 } }),
}));
vi.mock("@/components/ui/text", () => ({
  Text: ({ children }: { children?: React.ReactNode }) => <span>{children}</span>,
}));
vi.mock("@/components/ui/card", () => ({
  Card: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock("@/components/ui/button", () => ({
  Button: ({ label, onPress }: { label: string; onPress: () => void }) => (
    <button onClick={onPress}>{label}</button>
  ),
}));
vi.mock("@/components/EntrySummary", () => ({
  EntrySummary: ({ entry }: { entry: { id: number } }) => <span>{`word${entry.id}`}</span>,
}));
vi.mock("@/db/user-provider", () => ({ useUserDb: () => h.userDb }));
vi.mock("@/db/provider", () => ({ useDatabase: () => ({ dictDb: h.dictDb }) }));
vi.mock("@/db/sync-provider", () => ({ useSync: () => ({ lastSyncAt: h.lastSyncAt }) }));
vi.mock("@/db/search", () => ({
  getEntries: (_db: unknown, ids: number[]) =>
    new Promise((resolve) =>
      h.lookups.push({
        ids,
        answer: (has = ids) => resolve(has.map((id) => ({ id, kanji: [], kana: [], senses: [] }))),
      }),
    ),
}));

import MarkedForReviewScreen from "@/app/(tabs)/lists/marked-for-review";
import StatsScreen from "@/app/(tabs)/lists/stats";
import { DueCardsSection } from "@/components/DueCardsSection";
import { loadSimpleQueuePools } from "@/db/simple-queue";
import { singleList } from "@/lib/list-scope";
import { dateToSrsEpochDays } from "@/stores/simple-srs";

const RESET_HOUR = 3;
let db: WrappedUserDb & { close: () => void };

function at(zone: string, local: string) {
  vi.stubEnv("TZ", zone);
  vi.useFakeTimers({ now: new Date(local), toFake: ["Date"] });
}
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 20)));
const text = () => document.body.textContent!;

beforeEach(async () => {
  db = createTestDb();
  h.userDb = db;
  h.listId = undefined;
  h.dictDb = {};
  h.lookups = [];
  h.lastSyncAt = null;
  await db.runAsync(
    "INSERT INTO lists (id, name, created_at, updated_at) VALUES ('l', '', '', '')",
  );
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  db.close();
});

describe("the days of the due cards", () => {
  /** As many cards for each time as its place in the row, from one on. */
  async function dueAt(...local: string[]) {
    for (const [i, time] of local.entries())
      for (let n = 0; n <= i; n++) {
        const due = new Date(time);
        await db.runAsync(
          `INSERT INTO srs_cards (id, entry_id, list_id, due, stability, difficulty, elapsed_days,
             scheduled_days, reps, lapses, state, simple_stage, simple_n, created_at, updated_at)
           VALUES (?, ?, 'l', ?, 1, 1, 1, 1, 1, 0, 2, 1, ?, '', '')`,
          [`${i}-${n}`, i * 100 + n + 1, due.toISOString(), dateToSrsEpochDays(due)],
        );
      }
  }
  async function days(mode: "srs" | "simple_srs") {
    render(<DueCardsSection listId="l" flashcardMode={mode} showHeader={false} />);
    await settle();
    const rows = text().split("ChevronRight").filter(Boolean);
    return rows.map((row) => row.replace(/(\d+)$/, " $1")).join(", ");
  }

  describe.each(["srs", "simple_srs"] as const)("(%s)", (mode) => {
    it("are named as the study days they are, also after midnight", async () => {
      at("Asia/Tokyo", "2026-12-16T01:30:00"); // a Wednesday, whose study day begins at 3
      await dueAt("2026-12-16T02:00:00", "2026-12-16T12:00:00", "2026-12-17T12:00:00");
      expect(await days(mode)).toBe(
        "Today 1, Tomorrow 2, Thursday 3, Friday, Saturday, Sunday, Monday, Tuesday+",
      );
    });

    it.each([
      // Clocks go forward in the night before the 8th, and back in the one before the 1st.
      ["2026-03-07T12:00:00", "2026-03-08T01:30:00", "2026-03-08T03:30:00", "2026-03-09T02:30:00"],
      ["2026-10-31T12:00:00", "2026-11-01T02:30:00", "2026-11-01T03:30:00", "2026-11-02T02:30:00"],
      ["2026-10-30T12:00:00", "2026-10-31T02:30:00", "2026-10-31T03:30:00", "2026-11-01T02:30:00"],
    ])("begin at the reset hour, also when the clocks change (%s)", async (now, ...due) => {
      at("America/Los_Angeles", now);
      await dueAt(...due);
      expect(await days(mode)).toMatch(/^Today 1, Tomorrow 5, [A-Z][a-z]+, /);
    });

    it("take in what is overdue at the start and all that is far off at the end", async () => {
      at("Asia/Tokyo", "2026-12-16T12:00:00");
      await dueAt("2026-11-01T12:00:00", "2026-12-22T12:00:00", "2026-12-23T12:00:00");
      await db.runAsync("UPDATE srs_cards SET due = ?, simple_n = ? WHERE id = '2-0'", [
        "2027-06-01T00:00:00.000Z",
        dateToSrsEpochDays(new Date("2027-06-01")),
      ]);
      expect(await days(mode)).toBe(
        "Today 1, Tomorrow, Friday, Saturday, Sunday, Monday, Tuesday 2, Wednesday+ 3",
      );
    });
  });

  it("leave the new words of one day to a row of their own", async () => {
    at("Europe/Berlin", "2026-05-14T09:00:00"); // a Thursday
    await db.runAsync("UPDATE lists SET flashcard_mode = 'srs', new_per_session = 4");
    for (let id = 1; id <= 30; id++)
      await db.runAsync(
        `INSERT INTO list_entries (id, list_id, entry_id, added_at) VALUES (?, 'l', ?, '')`,
        [`e${id}`, id],
      );
    expect(await days("srs")).toMatch(/^Today, Tomorrow, Saturday, .*\+, New today 4$/);
    cleanup();
    await dueAt("2026-05-14T12:00:00", "2026-05-15T12:00:00"); // of three words
    await db.runAsync("UPDATE srs_cards SET last_review = ?, elapsed_days = 0", [
      new Date().toISOString(),
    ]);
    expect(await days("srs")).toMatch(/^Today 1, Tomorrow 2, Saturday, .*\+, New today 1$/);
  });

  it("have a card finished today under tomorrow, as the session does", async () => {
    at("Europe/Berlin", "2026-05-14T09:00:00"); // a Thursday
    await dueAt("2026-05-15T00:12:00", "2026-05-15T00:12:00");
    // The first one was answered now, the other two on the day before.
    await db.runAsync("UPDATE srs_cards SET simple_interval = simple_n - ? + (id > '1') * 0.5", [
      dateToSrsEpochDays(),
    ]);
    expect(await days("simple_srs")).toMatch(/^Today 2, Tomorrow 1, Saturday, /);
    const { dueRows } = await loadSimpleQueuePools({
      query: (sql, args) => db.getAllAsync(sql, args as any[]),
      scope: singleList("l"),
      dayResetHour: RESET_HOUR,
      newCap: 10,
    });
    expect(dueRows.map((row) => row.id)).toEqual(["1-0", "1-1"]);
  });
});

describe("a page left open overnight", () => {
  const evening = "2026-05-14T21:00:00";
  /** The app comes back to the front the next morning, and nothing gives way to a spinner. */
  async function comeBack() {
    vi.setSystemTime(new Date("2026-05-15T08:00:00"));
    act(() => (AppState as any)._simulateChange("active"));
    expect(text()).not.toMatch(/loading/i);
    await settle();
  }

  it("shows the statistics of the new day", async () => {
    at("Europe/Berlin", evening);
    await db.runAsync(
      `INSERT INTO practice_events (id, entry_id, practice_mode, correct, reviewed_at)
       VALUES ('e', 1, 'flashcard', 1, ?)`,
      [new Date("2026-05-14T20:00:00").toISOString()],
    );
    render(<StatsScreen />);
    await settle();
    expect(text()).toContain("Today1reviews");
    await comeBack();
    expect(text()).toContain("Today0reviews");
  });

  it("counts the cards that are due on it", async () => {
    at("Europe/Berlin", evening);
    await db.runAsync(
      `INSERT INTO srs_cards (id, entry_id, list_id, due, stability, difficulty, elapsed_days,
         scheduled_days, reps, lapses, state, created_at, updated_at)
       VALUES ('c', 1, 'l', ?, 1, 1, 1, 1, 1, 0, 2, '', '')`,
      [new Date("2026-05-15T20:00:00").toISOString()],
    );
    render(<DueCardsSection listId="l" flashcardMode="srs" showHeader={false} />);
    await settle();
    expect(text()).toContain("TodayChevronRightTomorrow1");
    await comeBack();
    expect(text()).toContain("Today1ChevronRightTomorrowChevronRight");
  });

  it("has the flags under their days", async () => {
    at("Europe/Berlin", evening);
    h.dictDb = null;
    await db.runAsync(
      "INSERT INTO review_marks (id, entry_id, list_id, marked_at) VALUES ('m', 1, 'l', ?)",
      [new Date("2026-05-14T20:00:00").toISOString()],
    );
    render(<MarkedForReviewScreen />);
    await settle();
    expect([text().includes("Today1"), text().includes("Yesterday1")]).toEqual([true, false]);
    await comeBack();
    expect([text().includes("Today1"), text().includes("Yesterday1")]).toEqual([false, true]);
  });
});

it("a flagged word that the dictionary lacks is called so, and not by its number", async () => {
  await db.runAsync(
    "INSERT INTO review_marks (id, entry_id, list_id, marked_at) VALUES ('m', 29, 'l', ?)",
    [new Date().toISOString()],
  );
  const view = render(<MarkedForReviewScreen />);
  await settle();
  h.lookups.at(-1)!.answer([]);
  await settle();
  fireEvent.click(screen.getByText("Today").parentElement!.parentElement!); // the row
  await settle();
  expect(text()).toContain("Unknown wordIt is not in the dictionary on this device.");
  expect(text()).not.toContain("#29");

  // Another window has the dictionary as the next one comes.
  h.dictDb = null;
  await db.runAsync(
    "INSERT INTO review_marks (id, entry_id, list_id, marked_at) VALUES ('n', 30, 'l', ?)",
    [new Date().toISOString()],
  );
  view.rerender(<MarkedForReviewScreen />);
  await settle();
  expect(text()).toContain("…");
  expect(text().split("Unknown word")).toHaveLength(2);
});

describe("the statistics screen", () => {
  it("has what was right after help in no percentage, and says so for the day", async () => {
    vi.setSystemTime(new Date("2026-05-14T20:00:00"));
    const store = async (id: string, session: string, correct: number, assisted: number) =>
      db.runAsync(
        `INSERT INTO practice_events (id, entry_id, list_id, practice_mode, correct, assisted, session_id, reviewed_at)
         VALUES (?, 1, 'l', 'typing_game', ?, ?, ?, ?)`,
        [id, correct, assisted, session, new Date().toISOString()],
      );
    const summarise = (session: string, mode: string, total: number, right: number) =>
      db.runAsync(
        `INSERT INTO practice_sessions (id, session_id, list_id, practice_mode, started_at, duration_ms, total_items, correct_count)
         VALUES (?, ?, 'l', ?, ?, 5000, ?, ?)`,
        [session, session, mode, new Date().toISOString(), total, right],
      );
    const openToday = async () => {
      fireEvent.click(screen.getByText("reviews"));
      await settle();
      for (const lookup of h.lookups.splice(0)) lookup.answer();
      await settle();
    };
    await store("a", "helped", 1, 1);
    await summarise("helped", "typing_game", 0, 0);
    render(<StatsScreen />);
    await settle();
    expect(text()).toContain("Today1reviews—accuracy");
    expect(text()).toContain("Typing—5s");
    await openToday();
    expect(text()).toMatch(/1 review · .*1 with help/);
    cleanup();

    await store("b", "mixed", 1, 1);
    await store("c", "mixed", 1, 0);
    await summarise("mixed", "connect_game", 2, 1);
    render(<StatsScreen />);
    await settle();
    expect(text()).toContain("Today3reviews100%accuracy");
    expect(text()).toContain("Connect100%5s");
    await openToday();
    expect(text()).toContain("3 reviews · 100%");
    expect(text()).toContain("1/1 (100%) · 1 with help");
  });

  const answered = (entryId: number, daysAgo: number) =>
    db.runAsync(
      `INSERT INTO practice_events (id, entry_id, list_id, practice_mode, correct, reviewed_at)
       VALUES (?, ?, 'l', 'flashcard', 1, ?)`,
      [String(entryId), entryId, new Date(Date.now() - daysAgo * 86_400_000).toISOString()],
    );
  /** The database fails at each statement this is true for. */
  function failAt(when: (sql: string) => boolean) {
    const failing = <A extends [sql: string, ...unknown[]], R>(run: (...args: A) => Promise<R>) =>
      vi.fn(async (...args: A) => {
        if (when(args[0])) throw new Error("disk I/O error");
        return run(...args);
      });
    h.userDb = {
      ...db,
      getAllAsync: failing(db.getAllAsync as any),
      getFirstAsync: failing(db.getFirstAsync as any),
    };
  }
  const previousDay = async () => {
    fireEvent.click(screen.getAllByText("ChevronLeft").at(-1)!);
    await settle();
  };
  async function openToday() {
    render(<StatsScreen />);
    await settle();
    fireEvent.click(screen.getByText("reviews"));
    await settle();
  }

  it("shows a day that was studied on another device, and where its words are", async () => {
    at("Asia/Tokyo", "2026-05-14T12:00:00");
    await answered(111, 0);
    const before = Date.parse("2026-05-14T01:00:00.000Z") / 1000;
    await db.runAsync(
      `INSERT INTO practice_sessions (id, session_id, list_id, practice_mode, started_at,
         duration_ms, total_items, correct_count, days)
       VALUES ('s', 's', 'l', 'typing_game', '2026-05-14T01:00:00.000Z', 60000, 3, 2, ?)`,
      [JSON.stringify([[360, before, before + 60, 4, 2, 1, 50_000]])],
    );
    await openToday();
    for (const lookup of h.lookups.splice(0)) await act(async () => lookup.answer());
    await settle();
    expect(text()).toContain("Today5reviews75%accuracy");
    expect(text()).toContain("5 reviews · 75%");
    expect(text()).toContain("2/3 (67%) · 1 with help");
    expect(text()).toContain("Studied on another device, where you can see the words.");
    expect(text()).toContain("word111");
  });

  it("names the words of the day it shows, whichever lookup is done last", async () => {
    at("Asia/Tokyo", "2026-05-14T12:00:00");
    await answered(111, 1);
    await answered(222, 2);
    await openToday();
    await previousDay();
    await previousDay();
    const [slow, fast] = h.lookups;
    expect([slow.ids, fast.ids]).toEqual([[111], [222]]);
    await act(async () => fast.answer());
    await act(async () => slow.answer());
    await settle();
    expect(text()).toContain("word222");
    expect(text()).not.toContain("111");
  });

  it.each([
    ["2026-05-13T23:20:00", 300_000, "Today TIME"],
    ["2026-05-13T02:20:00", 300_000, "Yesterday TIME"],
    ["2026-05-11T12:00:00", 300_000, "2d ago"],
    // From a clock that was ahead, and one that was set back during the session.
    ["2026-05-17T12:00:00", 300_000, "DATE"],
    ["2026-05-13T12:00:00", -7_184_000, "Today TIME"],
  ])("tells when a session was, at 00:40 (%s)", async (start, duration, label) => {
    at("Europe/Berlin", "2026-05-14T00:40:00"); // the study day is still the 13th
    await answered(1, 0);
    await db.runAsync(
      `INSERT INTO practice_sessions
         (id, session_id, list_id, practice_mode, started_at, duration_ms, total_items, correct_count)
       VALUES ('s', 's', 'l', 'flashcard', ?, ?, 10, 10)`,
      [new Date(start).toISOString(), duration],
    );
    render(<StatsScreen />);
    await settle();
    // As the language of the machine writes them.
    const when = new Date(start);
    const expected = label
      .replace("TIME", when.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }))
      .replace("DATE", when.toLocaleDateString([], { month: "short", day: "numeric" }));
    const shown = text();
    expect(shown.slice(shown.indexOf("Recent Sessions"))).toContain(expected);
    expect(shown).not.toMatch(/-\d+(s|m|d ago)/);
  });

  it("says that they could not be loaded, and loads them on another try", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    at("Asia/Tokyo", "2026-05-14T12:00:00");
    let isBroken = true;
    failAt((sql) => isBroken && sql.includes("confusion_events"));
    render(<StatsScreen />);
    await settle();
    expect(text()).not.toContain("Loading");
    expect(text()).toContain("The statistics could not be loaded: disk I/O error");
    isBroken = false;
    fireEvent.click(screen.getByText("Try again"));
    await settle();
    expect(text()).toContain("No activity yet");
  });

  it("shows the rest before the leeches, and stays as it is while it loads again", async () => {
    at("Asia/Tokyo", "2026-05-14T12:00:00");
    h.listId = "l";
    await db.runAsync(
      "INSERT INTO list_entries (id, list_id, entry_id, added_at) VALUES ('e', 'l', 7, '')",
    );
    const fail = (n: number) =>
      db.runAsync(
        `INSERT INTO practice_events (id, entry_id, list_id, practice_mode, correct, reviewed_at)
         VALUES (?, 7, 'l', 'flashcard', 0, ?)`,
        [`${n}`, new Date(Date.now() - n * 60_000).toISOString()],
      );
    for (let n = 0; n < 8; n++) await fail(n);
    // The query for the leeches waits to be let through.
    let letThrough = () => {};
    const hold = () => new Promise<void>((resolve) => (letThrough = resolve));
    let held = hold();
    h.userDb = {
      ...db,
      getAllAsync: async (sql: string, params?: any[]) => {
        if (sql.includes("totalAttempts")) await held;
        return db.getAllAsync(sql, params);
      },
    };
    const view = render(<StatsScreen />);
    await settle();
    expect(text()).toContain("8reviews");
    expect(text()).not.toContain("Leeches");
    expect(text()).not.toContain("No trouble spots");
    letThrough();
    await settle();
    for (const { answer } of h.lookups) answer();
    await settle();
    expect(text()).toContain("Leeches#70% (8 tries)");

    held = hold();
    await fail(8);
    h.lastSyncAt = "2026-05-14T03:00:00.000Z";
    view.rerender(<StatsScreen />);
    expect(text()).toContain("8reviews");
    expect(text()).toContain("Leeches#70% (8 tries)");
    await settle();
    expect(text()).toContain("9reviews");
    expect(text()).toContain("Leeches#70% (8 tries)");
    letThrough();
    await settle();
    for (const { answer } of h.lookups) answer();
    await settle();
    expect(text()).toContain("Leeches#70% (9 tries)");

    // Of another list nothing is shown but its own.
    held = hold();
    fireEvent.click(screen.getByText("All Lists"));
    expect(text()).toContain("Loading stats...");
    await settle();
    expect(text()).toContain("9reviews");
    expect(text()).not.toContain("Leeches");
  });

  it("says that the due cards could not be counted, and counts them on another try", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    let isBroken = true;
    failAt((sql) => isBroken && sql.includes("srs_cards"));
    render(<DueCardsSection listId="l" flashcardMode="srs" />);
    await settle();
    expect(text()).toContain("The cards could not be counted: disk I/O error");
    // Nothing was counted yet that could stay on the screen meanwhile.
    act(() => (AppState as any)._simulateChange("active"));
    expect(text()).toBe("loading");
    await settle();
    expect(text()).toContain("could not be counted");
    isBroken = false;
    fireEvent.click(screen.getByText("Try again"));
    await settle();
    expect(text()).toContain("DUE CARDS");
  });

  it("says that a day could not be loaded, and loads only that on another try", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    at("Asia/Tokyo", "2026-05-14T12:00:00");
    let isBroken = false;
    failAt((sql) => isBroken && sql.includes("typed_answer"));
    await openToday();
    isBroken = true;
    await previousDay();
    expect(text()).toContain("This day could not be loaded: disk I/O error");
    expect(text()).not.toContain("No reviews on this day");
    await previousDay();
    expect(text()).toContain("This day could not be loaded");
    isBroken = false;
    fireEvent.click(screen.getByText("Try again"));
    expect(text()).not.toContain("Loading stats");
    await settle();
    expect(text()).toContain("No reviews on this day");
    expect(text()).not.toContain("could not be loaded");
  });
});
