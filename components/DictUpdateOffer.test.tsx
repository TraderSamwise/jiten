/** @vitest-environment jsdom */
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  downloadStatus: {} as object,
  backgroundStatus: [] as object[],
  isDictOutdated: false,
  startDownload: vi.fn(),
}));
vi.mock("react-native", async () => ({
  ...(await vi.importActual<object>("@/test/__mocks__/react-native")),
  View: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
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
vi.mock("@/db/provider", () => ({ useDatabase: () => db }));
vi.mock("expo-file-system/legacy", () => ({
  documentDirectory: "",
  getInfoAsync: async () => ({ exists: true, size: 1 }),
}));

import AsyncStorage from "@react-native-async-storage/async-storage";
import { DictUpdateOffer } from "./DictUpdateOffer";

const MB = 1024 * 1024;
const offer = (version: number, audioVersion?: number) => {
  const sizes = { sizeBytes: 114 * MB, miniSizeBytes: 31 * MB, audioSizeBytes: 189 * MB };
  const manifest = { version, url: "full", ...sizes, audioVersion };
  return { state: "needs-download", manifest, update: manifest };
};
const text = () => document.body.textContent;

beforeEach(() => {
  db.downloadStatus = offer(26);
  db.backgroundStatus = [];
  db.isDictOutdated = false;
});
afterEach(cleanup);

it("says that the app needs the update, which then cannot be put off", () => {
  const needed = /^This version of Jiten needs a newer dictionary .* are not affected\./;
  db.downloadStatus = offer(25);
  render(<DictUpdateOffer isDismissible />);
  fireEvent.click(screen.getByText("Not now"));
  cleanup();
  db.isDictOutdated = true;
  render(<DictUpdateOffer isDismissible />);
  expect(text()).toMatch(needed);
  expect(screen.getByText(/^Update/)).toBeTruthy();
  expect(screen.queryByText("Not now")).toBeNull();
  cleanup();

  // Without a connection nothing is known of an update.
  db.downloadStatus = { state: "ready" };
  render(<DictUpdateOffer isDismissible />);
  expect(text()).toMatch(needed);
  expect(text()).toContain("You can download it once there is a connection.");
  expect(screen.queryByRole("button")).toBeNull();
});

it("names the size of all that the update brings, with the audio only if that is newer", async () => {
  await AsyncStorage.setItem("audio-db-version", "23");
  const page = render(<DictUpdateOffer />);
  fireEvent.click(await screen.findByText("Update (114 MB)"));
  expect(db.startDownload).toHaveBeenCalledOnce();
  db.downloadStatus = offer(28, 24);
  page.rerender(<DictUpdateOffer />);
  await screen.findByText("Update (303 MB)");
  // Without any, it comes by itself.
  await AsyncStorage.removeItem("audio-db-version");
  db.downloadStatus = offer(28, 24);
  page.rerender(<DictUpdateOffer />);
  await screen.findByText("Update (114 MB)");
});

it("leaves the start page once it was not wanted, but not the settings, until the next one", () => {
  const page = render(<DictUpdateOffer isDismissible />);
  fireEvent.click(screen.getByText("Not now"));
  expect(text()).toBe("");
  render(<DictUpdateOffer />);
  expect(text()).toContain("A dictionary update is available.");
  cleanup();

  db.downloadStatus = offer(27);
  page.unmount();
  render(<DictUpdateOffer isDismissible />);
  expect(text()).toContain("A dictionary update is available.");
});

it("says why an update failed", () => {
  const { update } = offer(28);
  db.downloadStatus = { state: "error", message: "There is not enough room.", update };
  render(<DictUpdateOffer />);
  expect(text()).toContain("You can go on with the installed one.There is not enough room.");
  expect(screen.getByText("Try again")).toBeTruthy();
});

it("says that an update waits for the next start", () => {
  db.downloadStatus = { state: "ready", opensAtNextStart: true };
  render(<DictUpdateOffer isDismissible />);
  expect(text()).toContain("opens the next time you start");
});

it("offers nothing while the full dictionary brings the update by itself", () => {
  db.backgroundStatus = [{ key: "full-dict", state: "downloading" }];
  render(<DictUpdateOffer />);
  expect(text()).toBe("");
});
