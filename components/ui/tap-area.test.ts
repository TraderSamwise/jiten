import { afterEach, expect, it, vi } from "vitest";

const phone = vi.hoisted(() => ({ OS: "android", hasKeyboard: false }));
vi.mock("react-native", () => ({
  Platform: phone,
  Keyboard: { isVisible: () => phone.hasKeyboard },
  View: () => null,
}));
vi.mock("react-native-gesture-handler", () => ({ GestureDetector: () => null }));
vi.mock("@/lib/beside-gesture", () => ({ pointerTap: () => null }));

import { focusField } from "./tap-area";

afterEach(() => void Object.assign(phone, { OS: "android", hasKeyboard: false }));

it.each([
  ["android", false, ["blur", "focus"]],
  ["android", true, ["focus"]],
  ["ios", false, ["focus"]],
  ["web", false, ["focus"]],
])("brings back a keyboard that Back has hidden (%s, shown: %s)", (OS, hasKeyboard, calls) => {
  Object.assign(phone, { OS, hasKeyboard });
  const made: string[] = [];
  const field = { blur: () => made.push("blur"), focus: () => made.push("focus") };
  focusField(field as unknown as Parameters<typeof focusField>[0]);
  expect(made).toEqual(calls);
});
