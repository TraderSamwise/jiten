// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

const phone = vi.hoisted(() => ({
  answer: (_isOn: boolean) => {},
  listeners: new Set<(isOn: boolean) => void>(),
}));
vi.mock("react-native", () => ({
  AccessibilityInfo: {
    isScreenReaderEnabled: () => new Promise((resolve) => (phone.answer = resolve)),
    addEventListener: (name: string, listener: (isOn: boolean) => void) => {
      if (name === "screenReaderChanged") phone.listeners.add(listener);
      return { remove: () => phone.listeners.delete(listener) };
    },
  },
}));

import { useIsScreenReaderOn } from "./screen-reader.native";

afterEach(() => phone.listeners.clear());
const change = (isOn: boolean) => act(() => phone.listeners.forEach((tell) => tell(isOn)));

it("knows whether a screen reader runs, and hears of it as one is turned on or off", async () => {
  const { result, unmount } = renderHook(() => useIsScreenReaderOn());
  expect(result.current).toBe(false);
  await act(async () => phone.answer(true));
  expect(result.current).toBe(true);
  change(false);
  expect(result.current).toBe(false);
  change(true);
  expect(result.current).toBe(true);
  unmount();
  expect(phone.listeners.size).toBe(0);
});

it("goes by a change that comes before the answer to what was asked", async () => {
  const { result } = renderHook(() => useIsScreenReaderOn());
  change(true);
  await act(async () => phone.answer(false));
  expect(result.current).toBe(true);
});
