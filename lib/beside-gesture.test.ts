import { Platform } from "react-native";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { pointerTap, pressBesideGesture } from "./beside-gesture";

vi.mock("react-native-gesture-handler", () => ({
  Gesture: { Tap: () => ({ onEnd: (end: unknown) => end }) },
  PointerType: { MOUSE: 2, KEY: 3 },
}));
vi.mock("react-native-reanimated", () => ({ runOnJS: (run: unknown) => run }));

const press = vi.fn();
const previous = vi.fn();
const { OS } = Platform;
beforeEach(() => vi.clearAllMocks());
afterEach(() => {
  Platform.OS = OS;
});

/** What a double tap, or an action of the menu, comes to in react-native. */
const act = (props: ReturnType<typeof pressBesideGesture>, actionName: string) =>
  props.onAccessibilityAction!({ nativeEvent: { actionName } } as never);

// 3 is a key on the web, and on the phones what is no finger, pen or mouse.
it.each([
  ["web", 0],
  ["ios", 1],
  ["android", 1],
] as const)("tells a key from a tap (%s)", (os, taps) => {
  Platform.OS = os;
  const end = pointerTap(press) as unknown as (event: { pointerType: number }) => void;
  end({ pointerType: 3 });
  expect(press).toHaveBeenCalledTimes(taps);
  end({ pointerType: 2 });
  expect(press).toHaveBeenCalledTimes(taps + 1);
});

it.each(["ios", "android"] as const)("leaves the finger to the gesture on %s", (os) => {
  Platform.OS = os;
  expect(pressBesideGesture(press).onPress).toBeUndefined();
});

it("does the double tap of VoiceOver, and offers the rest by name", () => {
  Platform.OS = "ios";
  const props = pressBesideGesture(press, { "Previous card": previous });
  expect(props.accessibilityActions).toEqual([{ name: "Previous card", label: "Previous card" }]);
  props.onAccessibilityTap!();
  expect([press.mock.calls.length, previous.mock.calls.length]).toEqual([1, 0]);
  act(props, "Previous card");
  expect([press.mock.calls.length, previous.mock.calls.length]).toEqual([1, 1]);
});

it("does the double tap of TalkBack, and offers the rest by name", () => {
  Platform.OS = "android";
  const props = pressBesideGesture(press, { "Previous card": previous });
  expect(props.accessibilityActions!.map((action) => action.name)).toEqual([
    "activate",
    "Previous card",
  ]);
  act(props, "activate");
  act(props, "Previous card");
  expect([press.mock.calls.length, previous.mock.calls.length]).toEqual([1, 1]);
});
