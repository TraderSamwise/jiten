// @vitest-environment jsdom

/** "Check for Updates" in Settings on a phone, with a query of a database still at work. */
import React from "react";
import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { closePage, openDatabases, openPage, settle } from "./real-pages";

const { Platform } = await vi.importActual<typeof import("react-native")>("react-native-web");
const reload = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("expo-updates", () => ({
  checkForUpdateAsync: async () => ({ isAvailable: true }),
  fetchUpdateAsync: async () => {},
  reloadAsync: reload,
}));
vi.mock("@/lib/env", () => ({ env: { API_BASE_URL: "http://localhost" } }));
vi.mock("@/lib/confirm", () => ({ alert: () => {}, confirm: () => {} }));

import SettingsScreen from "@/app/(tabs)/settings";
import { noteRunning } from "@/db/quiet";

beforeEach(async () => void (await openDatabases()));
afterEach(() => {
  closePage();
  Platform.OS = "web";
});

it("starts the newer version once the query has ended", async () => {
  Platform.OS = "ios";
  await openPage(<SettingsScreen />);
  let end = () => {};
  void noteRunning(new Promise<void>((resolve) => (end = resolve)));
  fireEvent.click(screen.getByRole("button", { name: "Check for Updates" }));
  // It tells of the restart for a second first.
  await settle(1_300);
  expect(reload).not.toHaveBeenCalled();
  await act(async () => end());
  await settle();
  expect(reload).toHaveBeenCalledOnce();
});
