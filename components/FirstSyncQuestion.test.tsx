// @vitest-environment jsdom

/** What a screen reader is told of the question, and Android's back button on its second page. */
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ back: new Set<() => boolean>(), announce: vi.fn() }));
vi.mock("react-native", async () => {
  const web = await vi.importActual<any>("react-native-web");
  return {
    ...web,
    Platform: { ...web.Platform, OS: "android" },
    BackHandler: {
      addEventListener: (_: string, listener: () => boolean) => {
        h.back.add(listener);
        return { remove: () => h.back.delete(listener) };
      },
    },
  };
});
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0 }),
}));
vi.mock("@/lib/announce", () => ({ announce: h.announce }));
vi.stubGlobal("React", React);

import { FirstSyncQuestion } from "./FirstSyncQuestion";

const title = () => screen.getByRole("heading").textContent;

beforeEach(() => {
  h.announce.mockClear();
  render(<FirstSyncQuestion onChoice={() => {}} error={null} />);
});
afterEach(cleanup);

it("is told with what is at stake, each page as one", () => {
  fireEvent.click(screen.getByRole("button", { name: "Use Cloud Data" }));
  expect(h.announce.mock.calls).toEqual([
    [expect.stringMatching(/^Existing Local Data\. You have data on this device\./)],
    [expect.stringMatching(/^Delete the data on this device\? All lists, .* are deleted/)],
  ]);
});

it("goes back to the first page with Android's button, and only from the second", () => {
  expect(h.back.size).toBe(0);
  fireEvent.click(screen.getByRole("button", { name: "Use Cloud Data" }));
  expect(title()).toBe("Delete the data on this device?");
  act(() => h.back.forEach((press) => expect(press()).toBe(true)));
  expect(title()).toBe("Existing Local Data");
  expect(h.back.size).toBe(0);
});
