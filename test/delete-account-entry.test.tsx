// @vitest-environment jsdom

/** Deleting the account from Settings. What it does to the cloud is in account-switch.test.tsx. */
import React from "react";
import { act, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  closePage,
  openDatabases,
  openPage,
  setAccountDeletion,
  settle,
  type UserDb,
} from "./real-pages";

vi.mock("@/lib/env", () => ({ env: { CLERK_PUBLISHABLE_KEY: "key" } }));
const said = vi.hoisted(() => {
  // jsdom lacks it, and React would then wait for the event under an old name.
  window.AnimationEvent ??= Event as unknown as typeof AnimationEvent;
  return { alert: vi.fn(), confirm: vi.fn(async () => false) };
});
vi.mock("@/lib/confirm", () => said);

import AsyncStorage from "@react-native-async-storage/async-storage";
import SettingsScreen from "@/app/(tabs)/settings";
import { isNothingElsewhere, noteNothingElsewhere } from "@/lib/nothing-elsewhere";

let db: UserDb;
const run = vi.fn(async () => {});
beforeEach(async () => {
  db = await openDatabases();
  run.mockReset().mockResolvedValue(undefined);
  said.alert.mockReset();
  setAccountDeletion({ check: async () => {}, run });
});
afterEach(closePage);

const button = (name: string) => screen.getByRole("button", { name });
const press = async (el: HTMLElement) => {
  await act(async () => void fireEvent.click(el));
  await settle();
  // jsdom runs no animation, and a dialog that fades waits for the end of it.
  for (const el of document.querySelectorAll("body > div > div")) fireEvent.animationEnd(el);
};
const dialog = () => within(document.querySelector<HTMLElement>('[role="dialog"]')!);
const lists = () => db.getAllAsync("SELECT id FROM lists");

it("has an entry of its own, which says what goes before anything is deleted", async () => {
  await openPage(<SettingsScreen />);
  await press(button("Delete Account"));
  expect(dialog().getByText(/deletes your account, all its data in the cloud/)).toBeTruthy();
  expect(run).not.toHaveBeenCalled();
  await press(dialog().getByText("Cancel"));
  expect(run).not.toHaveBeenCalled();
  expect(await lists()).toHaveLength(1);
});

it("deletes the account, the data here, that AI was allowed, and what is noted of its cloud", async () => {
  await noteNothingElsewhere("local");
  await openPage(<SettingsScreen />);
  await press(screen.getByRole("switch", { name: "Allow AI features" }));
  expect(await AsyncStorage.getItem("settings")).toContain('"aiAllowedUserIds":["local"]');
  await press(button("Delete Account"));
  await press(dialog().getByText("Delete Account", { selector: "button *" }));
  expect(run).toHaveBeenCalledOnce();
  expect(said.alert.mock.calls).toEqual([
    ["Account deleted", expect.stringContaining("and on this device")],
  ]);
  expect(await lists()).toEqual([]);
  expect(await AsyncStorage.getItem("settings")).toContain('"aiAllowedUserIds":[]');
  expect(await isNothingElsewhere("local")).toBe(false);
});

it("says so if it failed, and keeps the data here", async () => {
  run.mockRejectedValue(new Error("refused"));
  await openPage(<SettingsScreen />);
  await press(button("Delete Account"));
  await press(dialog().getByText("Delete Account", { selector: "button *" }));
  expect(said.alert).toHaveBeenCalledWith("Delete Error", expect.stringContaining("refused"));
  expect(await lists()).toHaveLength(1);
});

it("is no longer inside Delete Data", async () => {
  await openPage(<SettingsScreen />);
  await press(button("Delete Data"));
  expect(dialog().queryByText(/account/i)).toBeNull();
});

it("is not offered without an account", async () => {
  setAccountDeletion(undefined);
  await openPage(<SettingsScreen />);
  expect(screen.queryByText("Delete Account")).toBeNull();
});
