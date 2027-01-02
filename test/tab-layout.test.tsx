// @vitest-environment jsdom
/** Where the notices lie among the tabs, and what fits into the bar of the website. */
import React from "react";
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ OS: "ios", width: 390, options: {} as any }));
vi.mock("react-native", () => ({
  Platform: {
    get OS() {
      return h.OS;
    },
  },
  useWindowDimensions: () => ({ width: h.width }),
  View: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("expo-router", () => ({
  Tabs: Object.assign(
    ({ tabBar, screenOptions }: any) => {
      const bar = tabBar({});
      h.options = screenOptions;
      return screenOptions.tabBarPosition === "top" ? <>{bar} pages </> : <> pages {bar}</>;
    },
    { Screen: () => null },
  ),
  useRouter: () => ({}),
}));
vi.mock("@react-navigation/native", () => ({ useIsFocused: () => true }));
vi.mock("@react-navigation/bottom-tabs", () => ({ BottomTabBar: () => " tabs " }));
vi.mock("@/components/LateLibraryNotice", () => ({ LateLibraryNotice: () => " late " }));
vi.mock("@/components/FirstSyncNotice", () => ({ FirstSyncNotice: () => " first " }));
vi.mock("@/components/SignedOutNotice", () => ({ SignedOutNotice: () => " notice " }));
vi.mock("@/components/BackgroundDownloadBanner", () => ({
  BackgroundDownloadBanner: ({ inRow }: { inRow?: boolean }) => (inRow ? " row " : " over "),
}));
vi.mock("@/components/SyncButton", () => ({ SyncButton: () => null }));
vi.mock("@/components/ErrorBoundary", () => ({ ErrorBoundary: () => null }));
vi.mock("@/db/user-provider", () => ({ useUserDb: () => null }));
vi.mock("@/lib/hydrate-user-stores", () => ({ hydrateUserStores: async () => {} }));
vi.mock("@/lib/navigation", () => ({ webHeaderStyle: undefined }));
vi.mock("@/lib/sentry", () => ({ captureException() {} }));
vi.mock("@/lib/icons", () => {
  const Sign = () => null;
  return { Search: Sign, BookOpen: Sign, BookText: Sign, GraduationCap: Sign, Settings: Sign };
});
vi.mock("@/stores/flags", () => ({ useFeature: () => true }));
vi.mock("nativewind", () => ({ useColorScheme: () => ({}) }));

vi.stubGlobal("React", React); // for the files that leave its import to the bundler
beforeEach(() => void vi.resetModules());
afterEach(cleanup);

it.each([
  ["ios", "pages late first notice row tabs"],
  ["android", "pages late first notice row tabs"],
  ["web", "tabs pages late first notice row"],
])("is at the bottom, and above the tabs of a phone (%s)", async (OS, order) => {
  h.OS = OS;
  const { default: TabLayout } = await import("@/app/(tabs)/_layout");
  const { container } = render(<TabLayout />);
  expect(container.textContent!.trim().split(/\s+/).join(" ")).toBe(order);
});

it("has room for the names under the signs on a narrow website, in a bar of the same height", async () => {
  h.OS = "web";
  const { default: TabLayout } = await import("@/app/(tabs)/_layout");
  const barAt = (width: number) => {
    h.width = width;
    cleanup();
    render(<TabLayout />);
    return h.options;
  };
  const { tabBarStyle, tabBarIconStyle } = barAt(767);
  const { borderWidth, paddingTop, paddingBottom, ...bar } = tabBarStyle;
  // The height of the bar and the padding of a tab are those of @react-navigation/bottom-tabs.
  const inside = 49 - 2 * borderWidth - paddingTop - paddingBottom - 2 * 5;
  const NAME = 13;
  expect(inside).toBeGreaterThanOrEqual(tabBarIconStyle.height + NAME);
  // Below it a line says what is being downloaded, and every page begins at the same place.
  expect(barAt(768).tabBarStyle).toMatchObject(bar);
  expect(bar).not.toHaveProperty("height");
});
