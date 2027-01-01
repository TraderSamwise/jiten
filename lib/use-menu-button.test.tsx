// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ window: { width: 1180, height: 820 } }));
vi.mock("react-native", () => ({
  Platform: { OS: "web" },
  Dimensions: { get: () => h.window },
  useWindowDimensions: () => h.window,
}));

import { useMenuButton } from "@/lib/menu-place";

/** A button at the right end of a column of 800 in the middle of the window. */
const view = {
  measureInWindow: (then: (...place: number[]) => void) =>
    then((h.window.width + 800) / 2 - 24, 100, 24, 24),
};

it("follows the button of an open menu when the iPad is turned, and no other", () => {
  const { result, rerender } = renderHook(() => useMenuButton());
  Object.assign(result.current.ref, { current: view });
  const turn = (width: number, height: number) => {
    h.window = { width, height };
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
