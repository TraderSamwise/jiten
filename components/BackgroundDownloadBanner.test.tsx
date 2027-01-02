// @vitest-environment jsdom

import React from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BackgroundDownloadBanner } from "@/components/BackgroundDownloadBanner";
import { waitForLastAccount } from "@/db/last-account";

type Children = { children?: React.ReactNode };
const h = vi.hoisted(() => ({
  segments: ["(tabs)", "lists"],
  os: "ios",
  homeBar: 34,
  sync: { syncStatus: "disabled" } as object,
  files: [] as { key: string; label: string; state: string; progress: number }[],
}));

vi.mock("react-native", () => ({
  Platform: {
    get OS() {
      return h.os;
    },
  },
  View: ({ children, style }: Children & { style?: { width?: string; marginTop?: number } }) => (
    <div data-width={style?.width} data-margin={style?.marginTop}>
      {children}
    </div>
  ),
}));
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ bottom: h.homeBar }),
}));
vi.mock("expo-router", () => ({ useSegments: () => h.segments }));
vi.mock("@/components/ui/text", () => ({
  Text: ({ children, numberOfLines }: Children & { numberOfLines?: number }) => (
    <span data-lines={numberOfLines}>{children}</span>
  ),
}));
vi.mock("@/db/provider", () => ({ useDatabase: () => ({ backgroundStatus: h.files }) }));
vi.mock("@/db/sync-provider", () => ({ useSync: () => h.sync }));

afterEach(() => {
  cleanup();
  h.files = [];
  h.segments = ["(tabs)", "lists"];
  h.sync = { syncStatus: "disabled" };
  Object.assign(h, { os: "ios", homeBar: 34 });
});

it("speaks of one download, however many files there are, and of the course by itself", () => {
  const file = (key: string, state: string, progress = 0) => ({ key, label: key, state, progress });
  const view = render(<BackgroundDownloadBanner />);
  const told = (...files: typeof h.files) => {
    h.files = files;
    view.rerender(<BackgroundDownloadBanner />);
    return view.container.textContent;
  };
  const course = file("course", "pending");
  expect(told(course, file("full-dict", "downloading", 0.5), file("strokes", "pending"))).toBe(
    "Downloading the rest of the dictionary... 25%",
  );
  expect(told(course, file("full-dict", "error"), file("strokes", "importing", 0.5))).toBe(
    "Importing the rest of the dictionary... 75%",
  );
  // Asked for on mobile data, where the others wait.
  expect(told(file("full-dict", "downloading", 0.99), file("strokes", "deferred"))).toBe(
    "Downloading the rest of the dictionary... 99%",
  );
  expect(told(file("course", "downloading", 0.1), file("strokes", "pending"))).toBe(
    "Downloading the course... 10%",
  );
});

it("says why a sync failed until another one starts", () => {
  const show = (syncStatus: string) => {
    h.sync = {
      syncStatus,
      syncProgress: 0,
      lastError: "no connection",
      isErrorShown: syncStatus === "error",
    };
    rerender(<BackgroundDownloadBanner inRow />);
    return screen.queryByText(/Sync failed.*no connection/);
  };
  const { rerender } = render(<BackgroundDownloadBanner inRow />);
  expect(show("error")).toBeTruthy();
  expect(show("syncing")).toBeNull();
  expect(show("error")).toBeTruthy();
  show("syncing");
  expect(show("idle")).toBeNull();
  h.sync = { syncStatus: "disabled" };
});

it.each([
  ["on a tab", ["(tabs)", "lists"], true],
  ["not over the sign-in form", ["sign-in"], false],
])("says that the data waits for the last account's work, %s", async (_, segments, isTold) => {
  h.segments = segments;
  render(<BackgroundDownloadBanner inRow />);
  const told = () => screen.queryByText(/work of the last account/) !== null;
  let close!: () => void;
  const waiting = waitForLastAccount(new Promise((resolve) => (close = resolve)));
  expect(told()).toBe(false);
  await act(() => new Promise((resolve) => setTimeout(resolve, 600)));
  expect(told()).toBe(isTold);
  close();
  await act(() => waiting);
  expect(told()).toBe(false);
  h.segments = [];
});

it.each([0.7, 0.75, 0.85])("is full within half a second of the end, from %s", (progress) => {
  vi.useFakeTimers();
  try {
    const show = (syncProgress: number, ms: number) => {
      h.sync = { syncStatus: "syncing", syncProgress, syncLabel: "" };
      rerender(<BackgroundDownloadBanner />);
      act(() => void vi.advanceTimersByTime(ms));
      return container.querySelector("[data-width]")!.getAttribute("data-width");
    };
    const { container, rerender } = render(<BackgroundDownloadBanner />);
    expect(show(progress, 2000)).toBe(`${progress * 100}%`);
    // The provider hides it then.
    expect(show(1, 490)).toBe("100%");
  } finally {
    vi.useRealTimers();
    h.sync = { syncStatus: "disabled" };
  }
});

describe("covers nothing", () => {
  const LINE = /Downloading the rest/;
  const FAILED = {
    syncStatus: "error",
    syncProgress: 0,
    lastError: "no connection",
    isErrorShown: true,
  };
  /** Where the label is: in the free strip, in a row of its own, or nowhere. */
  const placesOf = (label: RegExp) =>
    [false, true].map((inRow) => {
      const { unmount } = render(<BackgroundDownloadBanner inRow={inRow} />);
      const lines = screen.queryByText(label)?.dataset.lines;
      const place = screen.queryByText(label) ? `up to ${lines ?? "any"}` : "";
      unmount();
      return place;
    });
  const load = () => {
    h.files = [{ key: "full-dict", label: "", state: "downloading", progress: 0.5 }];
  };

  it.each([
    ["an iPhone with a home bar", "ios", 34, ["up to 1", ""]],
    ["an iPhone with a home button", "ios", 0, ["", "up to any"]],
    ["Android, whose own buttons are down there", "android", 48, ["", "up to any"]],
    ["the website", "web", 0, ["up to 1", ""]],
  ])("with a download on %s", (_, os, homeBar, places) => {
    Object.assign(h, { os, homeBar });
    load();
    expect(placesOf(LINE)).toEqual(places);
  });

  it.each(["ios", "web"])("with a reason of any length on %s", (os) => {
    Object.assign(h, { os, sync: FAILED });
    expect(placesOf(/Sync failed/)).toEqual(["", "up to any"]);
  });

  it("and leaves a book its room, but for an error", () => {
    Object.assign(h, { homeBar: 0, segments: ["(tabs)", "reader", "[bookId]"] });
    load();
    expect(placesOf(LINE)).toEqual(["", ""]);
    const { container } = render(<BackgroundDownloadBanner inRow />);
    // One pixel high, and it takes none.
    expect(container.querySelector("[data-margin='-1'] [data-width]")).not.toBeNull();
    cleanup();
    h.sync = FAILED;
    expect(placesOf(/Sync failed/)).toEqual(["", "up to any"]);
  });
});
