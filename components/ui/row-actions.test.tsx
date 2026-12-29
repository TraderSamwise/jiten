// @vitest-environment jsdom

/** On the phones a swipe is out of reach of a screen reader, so the buttons of a row offer it too. */
import React from "react";
import { render } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

const drawn = vi.hoisted(() => ({ props: [] as any[] }));
vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  Pressable: (props: any) => {
    drawn.props.push(props);
    return props.children ?? null;
  },
  Text: ({ children }: any) => children,
  View: ({ children }: any) => children,
}));

import { Pressable } from "./pressable";
import { RowActions } from "./row-actions";

const remove = vi.fn();
const actions = [
  { label: "Rename", onPress: () => {} },
  { label: "Remove", onPress: remove },
];
beforeEach(() => {
  drawn.props = [];
  remove.mockClear();
});

it("a button in a row offers what a swipe does", () => {
  render(<RowActions.Provider value={actions} children={<Pressable />} />);
  const [{ accessibilityActions, onAccessibilityAction }] = drawn.props;
  expect(accessibilityActions.map((each: { label: string }) => each.label)).toEqual([
    "Rename",
    "Remove",
  ]);
  onAccessibilityAction({ nativeEvent: { actionName: "Remove" } });
  expect(remove).toHaveBeenCalledTimes(1);
});

it("an area that only takes taps offers nothing, and neither does a button elsewhere", () => {
  render(<RowActions.Provider value={actions} children={<Pressable pressedBy="pointer" />} />);
  render(<Pressable />);
  expect(drawn.props.map((props) => props.accessibilityActions)).toEqual([undefined, undefined]);
});
