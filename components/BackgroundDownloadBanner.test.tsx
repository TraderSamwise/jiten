// @vitest-environment jsdom

import React from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { BackgroundDownloadBanner } from "@/components/BackgroundDownloadBanner";
import { setDataOwner } from "@/db/data-owner";
import { createTestDb } from "@/test/test-db";

type Children = { children?: React.ReactNode };
const h = vi.hoisted(() => ({ db: null as unknown, sync: { syncStatus: "disabled" } as object }));

vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  View: ({ children }: Children) => <div>{children}</div>,
  Pressable: ({ children }: Children) => <div>{children}</div>,
}));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock("expo-router", () => ({ useRouter: () => ({}), useSegments: () => [] }));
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
});
