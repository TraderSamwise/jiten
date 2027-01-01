// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ window: { width: 1180, height: 820 }, page: 1180 }));
vi.mock("react-native", () => ({
  Platform: { OS: "web" },
  Dimensions: { get: () => h.window },
  useWindowDimensions: () => h.window,
}));

import { useMenuButton } from "@/lib/menu-place";

/** A button at the right end of a column of 800 in the middle of the page. */
const view = {
  measureInWindow: (then: (...place: number[]) => void) =>
    then((h.page + 800) / 2 - 24, 100, 24, 24),
};

afterEach(() => void vi.useRealTimers());

it("follows the button of an open menu when the iPad is turned, and no other", () => {
  const { result, rerender } = renderHook(() => useMenuButton());
  Object.assign(result.current.ref, { current: view });
  const turn = (width: number, height: number) => {
    Object.assign(h, { window: { width, height }, page: width });
    rerender();
  };
  turn(820, 1180);
  expect(result.current.button).toBeUndefined();

  const open = vi.fn();
  act(() => result.current.measure(open));
  expect(open).toHaveBeenCalledOnce();
  expect(result.current.button).toEqual({ top: 100, bottom: 124, right: 10 });
  turn(1180, 820);
  expect(result.current.button?.right).toBe(190);
  expect(open).toHaveBeenCalledOnce();

  act(() => result.current.forget());
  turn(820, 1180);
  expect(result.current.button).toBeUndefined();
});

it("looks again once the page has followed the window", () => {
  vi.useFakeTimers();
  Object.assign(h, { window: { width: 820, height: 1180 }, page: 820 });
  const { result, rerender } = renderHook(() => useMenuButton());
  Object.assign(result.current.ref, { current: view });
  act(() => result.current.measure(() => {}));
  h.window = { width: 1180, height: 820 };
  rerender();
  expect(result.current.button?.right).toBe(370);
  h.page = 1180;
  act(() => void vi.runAllTimers());
  expect(result.current.button?.right).toBe(190);
});
