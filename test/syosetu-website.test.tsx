// @vitest-environment jsdom

/** Syosetu on the website, which it refuses the pages of its novels but not a search. */
import React from "react";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { stubXhr } from "@/test/xhr-over-fetch";

vi.hoisted(() => ((globalThis as any).__DEV__ = false));

type Box = { children?: React.ReactNode };
vi.mock("react-native", () => ({
  Platform: { OS: "web" },
  View: ({ children }: Box) => <div>{children}</div>,
  ActivityIndicator: () => null,
  SectionList: ({ ListEmptyComponent }: any) => ListEmptyComponent,
}));
vi.mock("@shopify/flash-list", () => ({ FlashList: () => null }));
vi.mock("@/components/ui/text", () => ({ Text: ({ children }: Box) => <p>{children}</p> }));
vi.mock("@/components/ui/input", () => ({ Input: () => null }));
vi.mock("@/components/ui/button", () => ({ Button: () => null }));
vi.mock("@/components/ui/card", () => ({}));
vi.mock("@/components/SwipeableRow", () => ({}));
vi.mock("@/lib/icons", () => ({}));
vi.mock("@/hooks/useDownloadedBooks", () => {
  const books = { copies: new Map(), downloading: new Set(), lookUp: () => {} };
  return { useDownloadedBooks: () => books };
});
vi.mock("expo-router", () => {
  const router = { setParams: () => {}, push: () => {} };
  return { useRouter: () => router, useLocalSearchParams: () => ({ ncode: "n1", title: "山" }) };
});

import BrowseSyosetuScreen from "@/app/(tabs)/reader/browse-syosetu";
import NovelSyosetuScreen from "@/app/(tabs)/reader/novel-syosetu";

const REFUSED = /Syosetu does not let the website open its novels\. .* Jiten app on your phone\./;

beforeEach(() => {
  stubXhr();
  vi.stubGlobal("fetch", async () => new Response(null, { status: 403 }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("says so where novels are searched for", () => {
  render(<BrowseSyosetuScreen />);
  expect(screen.getByText(REFUSED)).toBeTruthy();
});

it("says so when one is opened all the same", async () => {
  render(<NovelSyosetuScreen />);
  await waitFor(() => expect(screen.getByText(REFUSED)).toBeTruthy());
});
