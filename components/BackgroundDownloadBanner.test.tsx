// @vitest-environment jsdom

import React from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { BackgroundDownloadBanner } from "@/components/BackgroundDownloadBanner";
import { setDataOwner } from "@/db/data-owner";
import { waitForLastAccount } from "@/db/last-account";
import { createTestDb } from "@/test/test-db";

type Children = { children?: React.ReactNode };
const h = vi.hoisted(() => ({
  db: null as unknown,
  segments: [] as string[],
  sync: { syncStatus: "disabled" } as object,
}));

vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  View: ({ children, style }: Children & { style?: { width?: string } }) => (
    <div data-width={style?.width}>{children}</div>
  ),
  Pressable: ({ children }: Children) => <div>{children}</div>,
}));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock("expo-router", () => ({ useRouter: () => ({}), useSegments: () => h.segments }));
vi.mock("@/components/ui/text", () => ({
  Text: ({ children }: Children) => <span>{children}</span>,
}));
vi.mock("@/lib/auth", () => ({ useAuth: () => ({ isLoaded: true, isSignedIn: false }) }));
vi.mock("@/db/user-provider", () => ({ useUserDb: () => h.db }));
vi.mock("@/db/provider", () => ({ useDatabase: () => ({ backgroundStatus: [] }) }));
vi.mock("@/db/sync-provider", () => ({ useSync: () => h.sync }));

afterEach(cleanup);

it("asks to sign in only where the data has an owner", async () => {
  h.db = createTestDb();
  const { unmount } = render(<BackgroundDownloadBanner />);
  await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
  expect(screen.queryByText(/Signed out/)).toBeNull();
  unmount();

  await setDataOwner(h.db as ReturnType<typeof createTestDb>, "ann");
  render(<BackgroundDownloadBanner />);
  expect(await screen.findByText(/Signed out/)).toBeTruthy();
});

it("says why a sync failed until another one starts", () => {
  h.db = null;
  const show = (syncStatus: string) => {
    h.sync = { syncStatus, syncProgress: 0, lastError: "no connection" };
    rerender(<BackgroundDownloadBanner />);
    return screen.queryByText(/Sync failed.*no connection/);
  };
  const { rerender } = render(<BackgroundDownloadBanner />);
  expect(show("error")).toBeTruthy();
  expect(show("syncing")).toBeNull();
  expect(show("error")).toBeTruthy();
  show("syncing");
  expect(show("idle")).toBeNull();
  h.sync = { syncStatus: "disabled" };
});

it.each([
  ["on a tab", ["(tabs)"], true],
  ["not over the sign-in form", ["sign-in"], false],
])("says that the data waits for the last account's work, %s", async (_, segments, isTold) => {
  h.db = null;
  h.segments = segments;
  render(<BackgroundDownloadBanner />);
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
    h.db = null;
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
