// @vitest-environment jsdom
import React from "react";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  OS: "ios",
  width: 375,
  outer: {} as any,
  inner: {} as any,
  column: {} as any,
}));
vi.mock("react-native", () => ({
  Platform: {
    get OS() {
      return h.OS;
    },
  },
  useWindowDimensions: () => ({ width: h.width, height: 667 }),
  View: (props: any) => ((h.column = props), props.children),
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

it("stays clear of the bars of Android, which has no sheet, and settles there once it was turned", async () => {
  await show("android");
  expect(h.outer).toMatchObject({ behavior: "padding", keyboardVerticalOffset: 0 });
  expect(h.inner.contentContainerStyle.paddingVertical).toBeGreaterThan(48);
});

it("takes a tap on a button while the keyboard is open", async () => {
  await show("ios");
  expect(h.inner.keyboardShouldPersistTaps).toBe("handled");
});

it("is a column of 500 on a tablet, where iOS shows it in a sheet narrower than the window", async () => {
  await show("ios");
  expect(h.column.style).toBeUndefined();
  cleanup();
  h.width = 744;
  await show("ios");
  expect(h.column.style).toEqual({ width: "100%", maxWidth: 500, alignSelf: "center" });
  h.width = 375;
});
