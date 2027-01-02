// @vitest-environment jsdom
/** Where the notice of an expired sign-in lies among the tabs. */
import React from "react";
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ OS: "ios" }));
vi.mock("react-native", () => ({
  Platform: {
    get OS() {
      return h.OS;
    },
  },
  View: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("expo-router", () => ({
  Tabs: Object.assign(
    ({ tabBar, screenOptions }: any) => {
      const bar = tabBar({});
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
vi.mock("@/lib/icons", () => ({}));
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
