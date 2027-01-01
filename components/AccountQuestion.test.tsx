// @vitest-environment jsdom

/** The account's question over the screens, as the website draws it. */
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ sync: {} as Record<string, unknown> }));
vi.mock("react-native", async () => ({ ...(await vi.importActual<object>("react-native-web")) }));
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0 }),
}));
vi.mock("@/db/sync-provider", () => ({ useSync: () => h.sync }));
vi.mock("@react-navigation/native", () => ({ useIsFocused: () => true }));
vi.mock("@/lib/confirm", () => ({ confirm: () => new Promise(() => {}) }));
vi.stubGlobal("React", React);

import { AccountQuestion } from "@/components/AccountQuestion";

const NOTHING = { needsReconciliation: false, needsFirstSyncChoice: false, answering: null };
const page = () => (
  <AccountQuestion>
    <button>A screen</button>
  </AccountQuestion>
);

afterEach(cleanup);

it.each([
  [
    "needsFirstSyncChoice",
    "Existing Local Data",
    ["Merge", "Use Cloud Data", "Sign Out, Change Nothing"],
  ],
  ["needsReconciliation", "Different account", ["Show the question"]],
  ["answering", "One moment", []],
])("keeps the screens out of reach while it is there (%s)", (state, title, buttons) => {
  h.sync = NOTHING;
  const { rerender } = render(page());
  const aScreen = screen.getByText("A screen");
  expect(aScreen.closest("[inert]")).toBeNull();
  expect(screen.queryByRole("heading")).toBeNull();

  h.sync = { ...NOTHING, [state]: state === "answering" ? "prepare" : true };
  rerender(page());
  expect(screen.getByRole("heading").textContent).toBe(title);
  expect(screen.getByRole("heading").closest("[inert]")).toBeNull();
  // The same one: the pages below must not be mounted anew.
  expect(screen.getByText("A screen")).toBe(aScreen);
  expect(aScreen.closest("[inert]")).not.toBeNull();
  const reachable = [...document.querySelectorAll("button")].filter((b) => !b.closest("[inert]"));
  expect(reachable.map((button) => button.textContent)).toEqual(buttons);

  h.sync = NOTHING;
  rerender(page());
  expect(aScreen.closest("[inert]")).toBeNull();
  expect(screen.queryByRole("heading")).toBeNull();
});
