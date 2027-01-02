// @vitest-environment jsdom

/** Several words taken out of a list one right after the other, on its real page. */
import React from "react";
import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  closePage,
  databases,
  openDatabases,
  openPage,
  setFocused,
  settle,
  type UserDb,
} from "./real-pages";

vi.mock("@/lib/env", () => ({ env: { API_BASE_URL: "http://localhost" } }));
vi.mock("@/components/BuiltInLists", () => ({ withBuiltInLists: (Page: unknown) => Page }));

import ListScreen from "@/app/(tabs)/lists/[id]";
import { useListsStore } from "@/stores/lists";

let userDb: UserDb;
/** How often the page has read which words are in the list. */
let reads = 0;
/** What is refused, by a part of the statement's parameters. */
let refused: unknown = null;

beforeEach(async () => {
  userDb = await openDatabases(); // one list with 猫, 犬, 鳥 and 魚
  await userDb.runAsync(`UPDATE lists SET configured = 1, flashcard_mode = 'srs'`);
  refused = null;
  const { getAllAsync, runAsync } = userDb;
  userDb.getAllAsync = ((sql: string, params?: any) => {
    if (/SELECT entry_id, kanji_literal FROM list_entries/.test(sql)) reads++;
    return getAllAsync(sql, params);
  }) as typeof getAllAsync;
  userDb.runAsync = (async (sql: string, params?: any) => {
    if (refused !== null && /list_entries/.test(sql) && params?.includes(refused))
      throw new Error("disk I/O error");
    return runAsync(sql, params);
  }) as typeof runAsync;
  await useListsStore.getState().load(userDb);
  await openPage(<ListScreen />, { id: "l" });
  await settle(200);
  reads = 0;
});
afterEach(() => {
  closePage();
  useListsStore.setState(useListsStore.getInitialState());
  vi.restoreAllMocks();
});

const field = () => screen.getByLabelText<HTMLInputElement>("Search this list");
const says = () => [
  field().placeholder,
  screen.getByRole("button", { name: /^Study/ }).textContent,
  ["猫", "犬", "鳥", "魚"].filter((word) => screen.queryAllByText(word).length > 0).join(""),
];
const removeFirst = async (count: number) => {
  const buttons = screen.getAllByRole("button", { name: "Remove" }).slice(0, count);
  await act(async () => buttons.forEach((button) => fireEvent.click(button)));
  await settle(200);
};

it("reads the list again once, after the last of them", async () => {
  expect(says()).toEqual(["Search 4 words...", "Study (4 new)", "猫犬鳥魚"]);
  await removeFirst(3);
  expect(says()).toEqual(["Search 1 word...", "Study (1 new)", "魚"]);
  expect(reads).toBe(1);
  await removeFirst(1);
  expect(screen.getByText(/This list is empty/)).toBeDefined();
});

it("counts right also if the last one is refused, which stays", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const onRejection = vi.fn();
  process.on("unhandledRejection", onRejection);
  refused = 3;
  await removeFirst(3);
  expect(says()).toEqual(["Search 2 words...", "Study (2 new)", "鳥魚"]);
  process.off("unhandledRejection", onRejection);
});

it("searches what is left, for what was typed while they were on their way", async () => {
  const buttons = screen.getAllByRole("button", { name: "Remove" }).slice(0, 2);
  await act(async () => {
    buttons.forEach((button) => fireEvent.click(button));
    fireEvent.change(field(), { target: { value: "i" } });
  });
  await settle(600);
  // "bird" and "fish", and not "pig" or the like of what has gone.
  expect(says()[2]).not.toMatch(/猫|犬/);
  fireEvent.change(field(), { target: { value: "" } });
  await settle(400);
  expect(says()).toEqual(["Search 2 words...", "Study (2 new)", "鳥魚"]);
});

describe("a word that has gone is not in the results of a search made meanwhile", () => {
  /** The search begins before the words have gone, and ends after that. */
  async function removeAndSearch(taps: number[]) {
    const later = () => {
      let goOn!: () => void;
      const held = new Promise<void>((resolve) => (goOn = resolve));
      return { held, goOn: () => act(async () => goOn()) };
    };
    const [removal, search] = [later(), later()];
    const { runAsync } = userDb;
    userDb.runAsync = (async (sql: string, params?: any) => {
      await removal.held;
      return runAsync(sql, params);
    }) as typeof runAsync;
    const { dictDb } = databases();
    const { getAllAsync } = dictDb;
    dictDb.getAllAsync = async (sql: string, params?: unknown[]) => {
      const rows = await getAllAsync(sql, params);
      await search.held;
      return rows;
    };
    const buttons = screen.getAllByRole("button", { name: "Remove" });
    await act(async () => taps.forEach((at) => fireEvent.click(buttons[at])));
    fireEvent.change(field(), { target: { value: "ねこ" } });
    await settle(400);
    await removal.goOn();
    await settle(200);
    await search.goOn();
    await settle(500);
  }

  it("also if it was tapped twice", async () => {
    await removeAndSearch([0, 0]);
    expect(says()[2]).toBe("");
  });

  it("also if the last one is refused", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const onRejection = vi.fn();
    process.on("unhandledRejection", onRejection);
    refused = 2;
    await removeAndSearch([0, 1]);
    expect(says()[2]).toBe("");
    process.off("unhandledRejection", onRejection);
  });
});

it("a word does not come back with what was read before it had gone", async () => {
  let goOn!: () => void;
  const held = new Promise<void>((resolve) => (goOn = resolve));
  const { getAllAsync, runAsync } = userDb;
  // The list is read as the first word is still in it, which takes until after that has gone.
  userDb.getAllAsync = (async (sql: string, params?: any) => {
    const rows = await getAllAsync(sql, params);
    if (/SELECT entry_id, kanji_literal FROM list_entries/.test(sql)) await held;
    return rows;
  }) as typeof getAllAsync;
  setFocused(true);
  await settle();
  userDb.getAllAsync = getAllAsync;
  let letLastGo!: () => void;
  const last = new Promise<void>((resolve) => (letLastGo = resolve));
  userDb.runAsync = (async (sql: string, params?: any) => {
    if (params?.includes(2)) await last;
    return runAsync(sql, params);
  }) as typeof runAsync;
  await removeFirst(2);
  expect(says()[2]).toBe("犬鳥魚");
  await act(async () => goOn());
  await settle(200);
  expect(says()[2]).toBe("犬鳥魚");
  await act(async () => letLastGo());
  await settle(200);
  expect(says()).toEqual(["Search 2 words...", "Study (2 new)", "鳥魚"]);
});
