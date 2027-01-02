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
  setUserDb,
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
import { SignInError } from "@/lib/clerk-errors";
import { OldSignInError, type OwnerCheck } from "@/lib/delete-account";
import { isNothingElsewhere, noteNothingElsewhere } from "@/lib/nothing-elsewhere";

let db: UserDb;
const run = vi.fn(async () => {});
const check = vi.fn(async (_hasProved?: boolean) => {});
const owner = {
  ways: [] as OwnerCheck["ways"],
  email: "a**@x.org",
  sendCode: vi.fn(async () => {}),
  prove: vi.fn(async (_way: string, _secret: string) => {}),
};
/** The sign-in is too old until the owner has shown who they are. */
const wantProof = () =>
  check.mockImplementation(async (hasProved) => {
    if (!hasProved) throw new OldSignInError();
  });
beforeEach(async () => {
  db = await openDatabases();
  run.mockReset().mockResolvedValue(undefined);
  said.alert.mockReset();
  check.mockReset().mockResolvedValue(undefined);
  owner.sendCode.mockReset().mockResolvedValue(undefined);
  owner.prove.mockReset().mockResolvedValue(undefined);
  owner.ways = ["password", "code"];
  setAccountDeletion({ check, run, askOwner: async () => ({ ...owner }) });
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

const confirmDeletion = () => press(dialog().getByText("Delete Account", { selector: "button *" }));
const type = (label: string, text: string) =>
  act(
    async () => void fireEvent.change(dialog().getByLabelText(label), { target: { value: text } }),
  );

it("asks for the password on the spot if the sign-in is not recent, and goes on", async () => {
  wantProof();
  await openPage(<SettingsScreen />);
  await press(button("Delete Account"));
  await confirmDeletion();
  expect(run).not.toHaveBeenCalled();
  expect(said.alert).not.toHaveBeenCalled();
  expect(await lists()).toHaveLength(1);

  await type("Password", "secret");
  await confirmDeletion();
  expect(owner.prove.mock.calls).toEqual([["password", "secret"]]);
  expect(owner.sendCode).not.toHaveBeenCalled();
  expect(run).toHaveBeenCalledOnce();
  expect(said.alert.mock.calls).toEqual([["Account deleted", expect.any(String)]]);
  expect(await lists()).toEqual([]);
});

it("deletes nothing after a wrong password, and takes the next one", async () => {
  wantProof();
  owner.prove.mockRejectedValueOnce(new SignInError("That password is not right."));
  await openPage(<SettingsScreen />);
  await press(button("Delete Account"));
  await confirmDeletion();
  await type("Password", "wrong");
  await confirmDeletion();
  expect(dialog().getByText("That password is not right.")).toBeTruthy();
  expect(check.mock.calls).toEqual([[false]]);
  expect(run).not.toHaveBeenCalled();
  expect(await lists()).toHaveLength(1);
  await type("Password", "right");
  await confirmDeletion();
  expect(run).toHaveBeenCalledOnce();
});

it("sends a code at once to an account without a password", async () => {
  wantProof();
  owner.ways = ["code"];
  await openPage(<SettingsScreen />);
  await press(button("Delete Account"));
  await confirmDeletion();
  expect(owner.sendCode).toHaveBeenCalledOnce();
  expect(dialog().getByText("We sent a code to a**@x.org")).toBeTruthy();
  expect(dialog().queryByText(/my password/)).toBeNull();
  await press(dialog().getByText("Resend code"));
  expect(dialog().getByText("We sent a new code to a**@x.org")).toBeTruthy();
  await type("Verification code", "123456");
  await confirmDeletion();
  expect(owner.prove.mock.calls).toEqual([["code", "123456"]]);
  expect(run).toHaveBeenCalledOnce();
});

it("offers the code to someone who forgot the password", async () => {
  wantProof();
  await openPage(<SettingsScreen />);
  await press(button("Delete Account"));
  await confirmDeletion();
  expect(owner.sendCode).not.toHaveBeenCalled();
  await type("Password", "old");
  await press(dialog().getByText("Send me a code instead"));
  expect(owner.sendCode).toHaveBeenCalledOnce();
  expect(dialog().getByLabelText<HTMLInputElement>("Verification code").value).toBe("");
});

it("forgets it all if the dialog is closed instead", async () => {
  wantProof();
  await openPage(<SettingsScreen />);
  await press(button("Delete Account"));
  await confirmDeletion();
  await type("Password", "secret");
  await press(dialog().getByText("Cancel"));
  await press(button("Delete Account"));
  expect(dialog().getByText(/deletes your account, all its data in the cloud/)).toBeTruthy();
  expect(dialog().queryByLabelText("Password")).toBeNull();
  expect(run).not.toHaveBeenCalled();
  expect(await lists()).toHaveLength(1);
});

it("deletes only the account that was asked about, whoever is signed in by then", async () => {
  wantProof();
  await openPage(<SettingsScreen />);
  await press(button("Delete Account"));
  await confirmDeletion();
  const other = { check: vi.fn(async () => {}), run: vi.fn(async () => {}) };
  setAccountDeletion({ ...other, askOwner: async () => owner });
  // Draws the page again, as an account that changes does.
  await setUserDb(null);
  await setUserDb(db);
  await type("Password", "secret");
  await confirmDeletion();
  expect(other.check).not.toHaveBeenCalled();
  expect(other.run).not.toHaveBeenCalled();
  expect(check).toHaveBeenLastCalledWith(true);
});

it("stays as it is while the password is looked at, whatever is pressed", async () => {
  wantProof();
  let accept = () => {};
  owner.prove.mockImplementation(() => new Promise<void>((resolve) => (accept = resolve)));
  await openPage(<SettingsScreen />);
  await press(button("Delete Account"));
  await confirmDeletion();
  await type("Password", "secret");
  const field = dialog().getByLabelText("Password");
  await act(async () => void fireEvent.keyDown(field, { key: "Enter" }));
  expect(owner.prove).toHaveBeenCalledOnce();

  for (const name of ["Cancel", "Please wait...", "Send me a code instead"])
    expect(dialog().getByRole<HTMLButtonElement>("button", { name }).disabled).toBe(true);
  await act(async () => void fireEvent.keyUp(document, { key: "Escape" }));
  await act(async () => void fireEvent.keyDown(field, { key: "Enter" }));
  await settle();
  expect(dialog().getByLabelText("Password")).toBeTruthy();
  expect(owner.prove).toHaveBeenCalledOnce();
  expect(run).not.toHaveBeenCalled();
  await act(async () => accept());
  await settle();
  expect(run).toHaveBeenCalledOnce();
});

it("does not ask twice if the proof did not help, and says what does", async () => {
  check.mockRejectedValue(new OldSignInError());
  await openPage(<SettingsScreen />);
  await press(button("Delete Account"));
  await confirmDeletion();
  await type("Password", "secret");
  await confirmDeletion();
  expect(said.alert.mock.calls).toEqual([
    ["Delete Error", expect.stringMatching(/sign out, sign in again/)],
  ]);
  expect(dialog().queryByLabelText("Password")).toBeNull();
  expect(run).not.toHaveBeenCalled();
});

it("says so if the library is not open, and keeps the password to itself", async () => {
  wantProof();
  await openPage(<SettingsScreen />);
  await press(button("Delete Account"));
  await confirmDeletion();
  await type("Password", "secret");
  await setUserDb(null);
  const field = dialog().getByLabelText("Password");
  await act(async () => void fireEvent.keyDown(field, { key: "Enter" }));
  await settle();
  expect(owner.prove).not.toHaveBeenCalled();
  expect(dialog().getByText(/library is not open/)).toBeTruthy();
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
