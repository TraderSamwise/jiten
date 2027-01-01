// @vitest-environment jsdom

/** The pages of the built-in lists in a new profile, where these are yet to be made. */
import React from "react";
import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { closePage, openDatabases, openPage, settle, type UserDb } from "./real-pages";
import { useDatabase } from "@/db/provider";
import { useBookmarkStore } from "@/stores/bookmarks";
import { useListsStore } from "@/stores/lists";
import { forgetBuiltInLists } from "@/stores/built-in-lists";
import { deleteSelectedData, resetLocalUserData } from "@/db/sync-helpers";
import { withBuiltInLists } from "@/components/BuiltInLists";
import ConnectGameScreen from "@/app/(tabs)/lists/connect-game";
import ContextGameScreen from "@/app/(tabs)/lists/context-game";
import FillBlankScreen from "@/app/(tabs)/lists/fill-blank";
import ListScreen from "@/app/(tabs)/lists/[id]";
import ListsScreen from "@/app/(tabs)/lists/index";
import MarkedForReviewScreen from "@/app/(tabs)/lists/marked-for-review";
import StatsScreen from "@/app/(tabs)/lists/stats";
import StudyScreen from "@/app/(tabs)/lists/study";
import TypingGameScreen from "@/app/(tabs)/lists/typing-game";

const BUILT_IN = "default-jlpt-n5-words";
/** Without what is told to screen readers, which stays there for a while. */
const text = () =>
  [...document.body.children]
    .map((el) => (el.matches("[aria-live]") ? "" : el.textContent))
    .join("");

let userDb: UserDb;
/** Set to hold up the words that the built-in lists are made of. */
let words: Promise<void> | undefined;

beforeEach(async () => {
  userDb = await openDatabases();
  await userDb.runAsync("DELETE FROM lists");
  words = undefined;
  const { dictDb } = useDatabase() as any;
  const { getAllAsync } = dictDb;
  dictDb.getAllAsync = async (sql: string, params?: unknown[]) => {
    if (/kanji_characters WHERE grade/.test(sql)) return [];
    if (!/WHERE jlpt_level = \?/.test(sql) || !/FROM entries/.test(sql))
      return getAllAsync(sql, params);
    await words;
    return params![0] === 5 ? [1, 2, 3, 4].map((id) => ({ id })) : [];
  };
  forgetBuiltInLists({ areGone: true });
  useListsStore.setState({ lists: [], listsLoaded: false, scrollCache: {} });
  useBookmarkStore.setState({ bookmarkedIds: new Set() });
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  closePage();
  vi.restoreAllMocks();
});

function holdWords() {
  let release!: () => void;
  words = new Promise((resolve) => (release = resolve));
  return async () => {
    release();
    await settle(200);
  };
}

it("says that the lists are being prepared, and not that there are none", async () => {
  const release = holdWords();
  await openPage(<ListsScreen />);
  expect(text()).toContain("Preparing");
  expect(text()).not.toContain("No lists yet");
  await release();
  expect(text()).toContain("Default Lists (1)");
  expect(text()).not.toContain("Preparing");
});

it.each([
  ["the list", ListScreen, { id: BUILT_IN }, /4 entries|Study \(4/],
  ["its study session", StudyScreen, { listId: BUILT_IN }, /猫|cat/],
  ["its statistics", StatsScreen, { listId: BUILT_IN }, /JLPT N5 Words/],
  ["its flags", MarkedForReviewScreen, { listId: BUILT_IN }, /JLPT N5 Words/],
  ["the typing game", TypingGameScreen, { listId: BUILT_IN }, /All \(4\)/],
  ["the connect game", ConnectGameScreen, { listId: BUILT_IN }, /All \(4\)/],
  ["the reading game", ContextGameScreen, { listId: BUILT_IN }, /All \(4\)/],
  ["the blanks", FillBlankScreen, { listId: BUILT_IN }, /All \(4\)/],
] as [string, React.ComponentType, Record<string, string>, RegExp][])(
  "opens a link to %s",
  async (_, Page, params, shown) => {
    await openPage(<Page />, params);
    await settle(300);
    expect(text()).toMatch(shown);
  },
);

const tryAgain = async () => {
  fireEvent.click(screen.getByText("Try again"));
  await settle(200);
};
const countWords = async () =>
  (await userDb.getFirstAsync<{ n: number }>("SELECT COUNT(*) AS n FROM list_entries"))!.n;

it("says that a link's list is being prepared, and not that it does not exist", async () => {
  const release = holdWords();
  await openPage(<ListScreen />, { id: BUILT_IN });
  expect(text()).toContain("Preparing");
  expect(text()).not.toContain("does not exist");
  await release();
  expect(text()).toMatch(/Study \(4/);
});

it("says that there are no lists once that is certain", async () => {
  (useDatabase() as any).dictDb.getAllAsync = async () => [];
  await openPage(<ListsScreen />);
  await settle(100);
  expect(text()).toContain("No lists yet");
  expect(text()).not.toContain("Preparing");
});

it.each([
  ["the Lists page", ListsScreen, {}, "Default Lists (1)"],
  ["the page of a list", ListScreen, { id: BUILT_IN }, "Study (4"],
  ["a page with its own header", TypingGameScreen, { listId: BUILT_IN }, "All (4)"],
] as [string, React.ComponentType, Record<string, string>, string][])(
  "tells on %s that the lists could not be made, and tries again",
  async (_, Page, params, shown) => {
    words = Promise.reject(new Error("disk I/O error"));
    words.catch(() => {});
    await openPage(<Page />, params);
    await settle(100);
    expect(text()).toContain("The built-in lists could not be prepared: disk I/O error");
    expect(text()).not.toMatch(/No lists yet|does not exist|Preparing/);
    await tryAgain();
    expect(text()).toContain("could not be prepared");
    const release = holdWords();
    await tryAgain();
    expect(text()).toContain("Preparing");
    await release();
    expect(text()).toContain(shown);
    expect(text()).not.toMatch(/could not|Preparing/);
    expect(await countWords()).toBe(4);
  },
);

it("shows the user's own lists beside the failure", async () => {
  await userDb.runAsync(
    "INSERT INTO lists (id, name, created_at, updated_at) VALUES ('l', 'Animals', '', '')",
  );
  words = Promise.reject(new Error("disk I/O error"));
  words.catch(() => {});
  await openPage(<ListsScreen />);
  await settle(100);
  expect(text()).toContain("Animals");
  expect(text()).toContain("could not be prepared");
});

it("leaves a list that was deleted deleted, and says so", async () => {
  await openPage(<ListsScreen />);
  await settle(100);
  await userDb.runAsync("UPDATE lists SET deleted_at = '2026-01-02' WHERE id = ?", [BUILT_IN]);
  await useListsStore.getState().load(userDb);
  closePage();
  await openPage(<ListScreen />, { id: BUILT_IN });
  await settle(100);
  expect(text()).toContain("This list does not exist. It may have been deleted.");
  closePage();
  await openPage(<ListsScreen />);
  await settle(100);
  expect(text()).toContain("No lists yet");
});

it("says of a list there never was that it does not exist", async () => {
  await openPage(<ListScreen />, { id: "default-no-such-list" });
  await settle(200);
  expect(text()).toContain("This list does not exist");
});

it("makes the lists once for two pages that ask at the same time", async () => {
  const release = holdWords();
  await openPage(
    <>
      <ListsScreen />
      <ListScreen />
    </>,
    { id: BUILT_IN },
  );
  await release();
  expect(text()).toContain("Default Lists (1)");
  expect(text()).toMatch(/Study \(4/);
  expect(await countWords()).toBe(4);
});

it("does not open a list with only the words made before the app was closed", async () => {
  await userDb.runAsync(
    "INSERT INTO lists (id, name, is_default, created_at, updated_at) VALUES (?, ?, 1, '', '')",
    [BUILT_IN, "JLPT N5 Words"],
  );
  await userDb.runAsync(
    "INSERT INTO list_entries (id, list_id, entry_id, added_at, position) VALUES ('e', ?, 1, '', 0)",
    [BUILT_IN],
  );
  await useListsStore.getState().load(userDb);
  await openPage(<ListScreen />, { id: BUILT_IN });
  await settle(200);
  expect(text()).toMatch(/Study \(4/);
  expect(await countWords()).toBe(4);
});

it("does not wait for the built-in lists with a list of the user's own", async () => {
  await userDb.runAsync(
    "INSERT INTO lists (id, name, created_at, updated_at) VALUES ('l', 'Animals', '', '')",
  );
  holdWords();
  await openPage(<ListScreen />, { id: "l" });
  await settle(100);
  expect(text()).toContain("This list is empty");
  expect(await userDb.getAllAsync("SELECT id FROM lists")).toEqual([{ id: "l" }]);
});

it("makes them anew after Delete Data, on a page that stayed open and on one of a list", async () => {
  await openPage(<ListsScreen />);
  await settle(100);
  const release = holdWords();
  await act(() => deleteSelectedData(userDb, null, new Set(["lists"])));
  await settle(100);
  expect(text()).toContain("Preparing");
  expect(text()).not.toContain("No lists yet");
  await release();
  expect(text()).toContain("Default Lists (1)");
  closePage();
  await deleteSelectedData(userDb, null, new Set(["lists"]));
  await openPage(<ListScreen />, { id: BUILT_IN });
  await settle(200);
  expect(text()).toMatch(/Study \(4/);
});

it("looks again if they are deleted while they are being made", async () => {
  const { dictDb } = useDatabase() as any;
  const { getAllAsync } = dictDb;
  dictDb.getAllAsync = async (sql: string, params?: unknown[]) =>
    /kanji_characters WHERE jlpt_level/.test(sql) && params![0] === 5
      ? [{ literal: "猫" }]
      : getAllAsync(sql, params);
  const release = holdWords();
  await openPage(<ListsScreen />);
  // The kanji lists are made by now, and the word lists are not.
  expect(await countWords()).toBe(1);
  await deleteSelectedData(userDb, null, new Set(["lists"]));
  await release();
  await settle(200);
  expect(text()).toContain("Default Lists (2)");
  expect(await countWords()).toBe(5);
});

it("makes every list if they are deleted when some of a kind have been read", async () => {
  const { dictDb } = useDatabase() as any;
  const { getAllAsync } = dictDb;
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  dictDb.getAllAsync = async (sql: string, params?: unknown[]) => {
    if (!/FROM entries/.test(sql) || params![0] !== 4) return getAllAsync(sql, params);
    await held;
    return [{ id: 5 }];
  };
  await openPage(<ListsScreen />);
  await settle(100);
  await act(() => deleteSelectedData(userDb, null, new Set(["lists"])));
  release();
  await settle(200);
  expect(text()).toContain("Default Lists (2)");
  closePage();
  await openPage(<ListScreen />, { id: BUILT_IN });
  await settle(100);
  expect(text()).toMatch(/Study \(4/);
});

it("saves the place in an open study session after a refresh from the cloud", async () => {
  const rows = () => userDb.getAllAsync("SELECT id FROM list_entries ORDER BY position");
  const pass = async () => {
    // The label that rises from the button says the same.
    fireEvent.click(screen.getAllByText("Pass")[0]);
    await settle();
    // The next card is up only as that ends, and takes no press for a moment.
    await settle(350);
  };
  const place = async () =>
    (await userDb.getFirstAsync<{ study_position: number }>(
      "SELECT study_position FROM lists WHERE id = ?",
      [BUILT_IN],
    ))!.study_position;
  await openPage(<StudyScreen />, { listId: BUILT_IN });
  await settle(300);
  await pass();
  expect(await place()).toBe(1);
  const before = await rows();
  await act(async () => void (await resetLocalUserData(userDb)));
  await settle(200);
  await pass();
  await pass();
  expect(await place()).toBe(3);
  expect(await rows()).toEqual(before);
  closePage();
  await openPage(<ListScreen />, { id: BUILT_IN });
  await settle(200);
  expect(text()).toMatch(/Study \(/);
  expect(await rows()).toEqual(before);
});

it("draws an open page anew once the lists were deleted, and not if that failed", async () => {
  const Session = withBuiltInLists(
    () => {
      const [answers, setAnswers] = React.useState(0);
      return <button onClick={() => setAnswers(answers + 1)}>{`Answers: ${answers}`}</button>;
    },
    { param: "listId", hasHeader: false },
  );
  const deleteLists = () =>
    act(() => deleteSelectedData(userDb, null, new Set(["lists"])).catch(() => {}));
  await openPage(<Session />, { listId: BUILT_IN });
  await settle(100);
  fireEvent.click(screen.getByText("Answers: 0"));
  await userDb.runAsync(
    "CREATE TRIGGER refuse BEFORE DELETE ON app_flags BEGIN SELECT RAISE(ABORT, 'no'); END",
  );
  await deleteLists();
  await settle(100);
  expect(text()).toContain("Answers: 1");
  await userDb.runAsync("DROP TRIGGER refuse");
  await deleteLists();
  await settle(200);
  expect(text()).toContain("Answers: 0");
});

it.each([
  ["a word that it lacks", "list_entries", 3],
  // Nothing is missing, but it is still written that the lists are made.
  ["the note that they are made", "app_flags", 4],
])("still opens a list that is there if there is no room for %s", async (_, table, count) => {
  await openPage(<ListsScreen />);
  await settle(100);
  closePage();
  const place = () =>
    userDb.getFirstAsync("SELECT study_position FROM lists WHERE id = ?", [BUILT_IN]);
  await userDb.runAsync("UPDATE lists SET study_position = 2");
  await userDb.runAsync("DELETE FROM app_flags");
  forgetBuiltInLists({ areGone: false });
  const told = vi.spyOn(window, "alert").mockImplementation(() => {});
  // It is told again only some minutes later.
  const clock = Date.now;
  vi.spyOn(Date, "now").mockImplementation(() => clock() + count * 600_000);
  if (count === 3) await userDb.runAsync("DELETE FROM list_entries WHERE position = 3");
  await userDb.runAsync(
    `CREATE TRIGGER full BEFORE INSERT ON ${table}
     BEGIN SELECT RAISE(ABORT, 'database or disk is full'); END`,
  );
  await openPage(<ListScreen />, { id: BUILT_IN });
  await settle(200);
  expect(text()).toMatch(/Study \(/);
  expect(await countWords()).toBe(count);
  expect(told).toHaveBeenCalledWith(expect.stringContaining("Storage full"));
  closePage();
  await openPage(<StudyScreen />, { listId: BUILT_IN });
  await settle(200);
  expect(await place()).toEqual({ study_position: 2 });
  closePage();
  await openPage(<ListsScreen />);
  await settle(100);
  expect(text()).toContain("could not be prepared: database or disk is full");
  expect(text()).toContain("Default Lists (1)");
});

it("takes the failure back once another page has made them, for good", async () => {
  words = Promise.reject(new Error("disk I/O error"));
  words.catch(() => {});
  const Pages = () => {
    const [isLinkOpen, setIsLinkOpen] = React.useState(false);
    return (
      <>
        <ListsScreen />
        <button onClick={() => setIsLinkOpen(true)}>Open link</button>
        {isLinkOpen && <ListScreen />}
      </>
    );
  };
  await openPage(<Pages />, { id: BUILT_IN });
  await settle(100);
  expect(text()).toContain("could not be prepared");
  words = undefined;
  fireEvent.click(screen.getByText("Open link"));
  await settle(200);
  expect(text()).toContain("Default Lists (1)");
  expect(text()).not.toContain("could not be prepared");
  const release = holdWords();
  await act(() => deleteSelectedData(userDb, null, new Set(["lists"])));
  await settle(100);
  expect(text()).toContain("Preparing");
  expect(text()).not.toContain("could not be prepared");
  await release();
});

it("asks again if they are cleared while a failure is shown", async () => {
  words = Promise.reject(new Error("disk I/O error"));
  words.catch(() => {});
  await openPage(<ListsScreen />);
  await settle(100);
  expect(text()).toContain("could not be prepared");
  words = undefined;
  await act(async () => void (await resetLocalUserData(userDb)));
  await settle(200);
  expect(text()).toContain("Default Lists (1)");
  expect(text()).not.toMatch(/could not be prepared|Preparing/);
});

it("says that they are being prepared while only some are there", async () => {
  await userDb.runAsync(
    "INSERT INTO lists (id, name, is_default, created_at, updated_at) VALUES (?, ?, 1, '', '')",
    [BUILT_IN, "JLPT N5 Words"],
  );
  await useListsStore.getState().load(userDb);
  const release = holdWords();
  await openPage(<ListsScreen />);
  expect(text()).toContain("Preparing");
  await release();
  expect(text()).not.toContain("Preparing");
});

it("says that they wait for an unfinished update of the database", async () => {
  const { getFirstAsync } = userDb;
  userDb.getFirstAsync = async (sql: string, params?: any[]) =>
    sql === "PRAGMA user_version" ? ({ user_version: 1 } as any) : getFirstAsync(sql, params);
  await openPage(<ListsScreen />);
  await settle(100);
  expect(text()).toContain("The last update of the app is not finished");
  expect(text()).not.toContain("No lists yet");
});
