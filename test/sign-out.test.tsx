// @vitest-environment jsdom

/** "Sign Out" in Settings, and what it says if it cannot. */
import React from "react";
import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { closePage, openDatabases, openPage, setSession, settle } from "./real-pages";

vi.mock("@/lib/env", () => ({ env: { CLERK_PUBLISHABLE_KEY: "key" } }));
const said = vi.hoisted(() => ({ alert: vi.fn(), confirm: vi.fn() }));
vi.mock("@/lib/confirm", () => said);

import SettingsScreen from "@/app/(tabs)/settings";

const getToken = vi.fn<() => Promise<string | null>>();
const signOut = vi.fn(async () => {});
beforeEach(async () => {
  await openDatabases();
  said.alert.mockReset();
  getToken.mockReset().mockResolvedValue("token");
  signOut.mockReset().mockResolvedValue(undefined);
  setSession({ getToken, signOut });
  await openPage(<SettingsScreen />);
});
afterEach(closePage);

const button = (name: string) => screen.queryByRole<HTMLButtonElement>("button", { name });
const press = async (name: string) => {
  await act(async () => void fireEvent.click(button(name)!));
  await settle();
};
const NO_CONNECTION = ["Not signed out", expect.stringContaining("you are still signed in")];

it("says that it is at work, and takes no second tap", async () => {
  let isGone = () => {};
  signOut.mockImplementation(() => new Promise((resolve) => (isGone = resolve)));
  await press("Sign Out");
  expect(button("Signing out...")!.ariaDisabled).toBe("true");
  expect(button("Sign Out")).toBeNull();
  await act(async () => isGone());
  expect(signOut).toHaveBeenCalledOnce();
  expect(said.alert).not.toHaveBeenCalled();
});

it("does not end a session on the device only, which the next start would bring back", async () => {
  getToken.mockResolvedValue(null); // as Clerk does on a phone without a connection
  await press("Sign Out");
  expect(signOut).not.toHaveBeenCalled();
  expect(said.alert.mock.calls).toEqual([NO_CONNECTION]);
  expect(button("Sign Out")!.ariaDisabled).not.toBe("true");
});

it.each(["the question before it", "the sign-out"])(
  "says so if %s does not get through",
  async (at) => {
    const lost = new Error('ClerkJS: Network error at "/v1" - TypeError: Failed to fetch.');
    (at === "the sign-out" ? signOut : getToken).mockRejectedValue(lost);
    await press("Sign Out");
    expect(said.alert.mock.calls).toEqual([NO_CONNECTION]);
  },
);

it("does not call one a failure that gets through late", async () => {
  vi.useFakeTimers();
  let isGone = () => {};
  signOut.mockImplementation(() => new Promise((resolve) => (isGone = resolve)));
  await act(async () => void fireEvent.click(button("Sign Out")!));
  await act(async () => void (await vi.advanceTimersByTimeAsync(60_000)));
  expect(signOut).toHaveBeenCalledOnce();
  expect(button("Signing out...")).not.toBeNull();
  await act(async () => isGone());
  expect(said.alert).not.toHaveBeenCalled();
  vi.useRealTimers();
});

it("waits no longer than ten seconds for the first answer", async () => {
  vi.useFakeTimers();
  getToken.mockImplementation(() => new Promise(() => {}));
  await act(async () => void fireEvent.click(button("Sign Out")!));
  await act(async () => void (await vi.advanceTimersByTimeAsync(10_000)));
  expect(said.alert.mock.calls).toEqual([NO_CONNECTION]);
  expect(signOut).not.toHaveBeenCalled();
  vi.useRealTimers();
});

it("goes on if the session has ended elsewhere", async () => {
  getToken.mockRejectedValue(Object.assign(new Error("gone"), { status: 401 }));
  await press("Sign Out");
  expect(signOut).toHaveBeenCalledOnce();
  expect(said.alert).not.toHaveBeenCalled();
});
