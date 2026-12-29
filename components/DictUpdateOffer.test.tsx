/** @vitest-environment jsdom */
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  downloadStatus: {} as object,
  backgroundStatus: [] as object[],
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

import { DictUpdateOffer } from "./DictUpdateOffer";

const MB = 1024 * 1024;
const offer = (version: number) => {
  const manifest = { version, url: "full", sizeBytes: 114 * MB, miniSizeBytes: 31 * MB };
  return { state: "needs-download", manifest, update: manifest };
};
const text = () => document.body.textContent;

beforeEach(() => {
  db.downloadStatus = offer(26);
  db.backgroundStatus = [];
});
afterEach(cleanup);

it("names the size of the file that is fetched", () => {
  render(<DictUpdateOffer />);
  fireEvent.click(screen.getByText("Update (31 MB)"));
  expect(db.startDownload).toHaveBeenCalledOnce();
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
