// @vitest-environment jsdom
import React from "react";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ OS: "ios", outer: {} as any, inner: {} as any }));
vi.mock("react-native", () => ({
  Platform: {
    get OS() {
      return h.OS;
    },
  },
  useWindowDimensions: () => ({ height: 667 }),
  KeyboardAvoidingView: (props: any) => ((h.outer = props), props.children),
  ScrollView: (props: any) => ((h.inner = props), props.children),
}));
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 24, bottom: 48 }),
}));
vi.mock("@/components/PageLinks", () => ({ PageLinks: () => null }));
vi.mock("@/components/ui/button", () => ({ Button: () => null }));
vi.mock("@/components/ui/text", () => ({ Text: () => null }));
vi.mock("@/lib/navigation", () => ({ useSafeGoBack: () => () => {} }));

afterEach(() => {
  cleanup();
  vi.resetModules();
});

async function show(OS: string) {
  h.OS = OS;
  const { AuthPage } = await import("./AuthPage");
  render(<AuthPage title="Jiten">form</AuthPage>);
}

it("counts where the sheet of iOS begins, or that much would stay under the keyboard", async () => {
  await show("ios");
  act(() => h.outer.onLayout({ nativeEvent: { layout: { height: 637 } } }));
  expect(h.outer).toMatchObject({ behavior: "padding", keyboardVerticalOffset: 30 });
});

it("stays clear of the bars of Android, which has no sheet", async () => {
  await show("android");
  expect(h.outer).toMatchObject({ behavior: "height", keyboardVerticalOffset: 0 });
  expect(h.inner.contentContainerStyle.paddingVertical).toBeGreaterThan(48);
});

it("takes a tap on a button while the keyboard is open", async () => {
  await show("ios");
  expect(h.inner.keyboardShouldPersistTaps).toBe("handled");
});
