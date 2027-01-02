// @vitest-environment jsdom
/** Where the notices lie among the tabs, and what fits into the bar of the website. */
import React from "react";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  OS: "ios",
  options: {} as any,
  signs: [] as any[],
}));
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
    ({ tabBar, screenOptions, children }: any) => {
      const bar = tabBar({});
      h.options = screenOptions;
      h.signs = React.Children.toArray(children).map(({ props }: any) => props.options.tabBarIcon);
      return screenOptions.tabBarPosition === "top" ? <>{bar} pages </> : <> pages {bar}</>;
    },
    { Screen: () => null },
  ),
  useRouter: () => ({}),
}));
vi.mock("@react-navigation/native", () => ({ useIsFocused: () => true }));
vi.mock("@react-navigation/bottom-tabs", () => ({ BottomTabBar: () => " tabs " }));
vi.mock("@/components/LateLibraryNotice", () => ({ LateLibraryNotice: () => " late " }));
vi.mock("@/components/LostLibraryNotice", () => ({ LostLibraryNotice: () => null }));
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
/** The window of the browser, by which its media queries go. */
let size = { width: 390, height: 844 };
const turned = new Set<() => void>();
vi.stubGlobal("matchMedia", (query: string) => ({
  get matches() {
    const [, most, turn] = /^\(max-width: ([\d.]+)px\) and \(orientation: (\w+)\)$/.exec(query)!;
    return (
      size.width <= Number(most) && turn === (size.height >= size.width ? "portrait" : "landscape")
    );
  },
  addEventListener: (_: string, tell: () => void) => turned.add(tell),
  removeEventListener: (_: string, tell: () => void) => turned.delete(tell),
}));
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

describe("the names of the tabs", () => {
  const open = async (OS: string, width: number, height: number) => {
    h.OS = OS;
    size = { width, height };
    const { default: TabLayout } = await import("@/app/(tabs)/_layout");
    render(<TabLayout />);
    // The library asks for signs of 25.
    const sizes = h.signs.map((draw) => draw({ color: "red", size: 25 }).props.size);
    return { ...h.options, sizes };
  };
  const ALL = (size: number) => Array(5).fill(size);

  it.each([
    [320, 568],
    [600, 600],
    [767, 1000],
  ])("are under smaller signs on the website at %i x %i, and fit into the bar", async (...at) => {
    const { tabBarStyle, tabBarLabelStyle, sizes, ...options } = await open("web", ...at);
    expect(options.tabBarLabelPosition).toBe("below-icon");
    expect(sizes).toEqual(ALL(options.tabBarIconStyle.height));
    // The height of the bar and the padding of a tab are those of @react-navigation/bottom-tabs.
    const { borderWidth, paddingTop, paddingBottom } = tabBarStyle;
    const inside = 49 - 2 * borderWidth - paddingTop - paddingBottom - 2 * 5;
    expect(inside).toBeGreaterThanOrEqual(sizes[0] + 1.3 * tabBarLabelStyle.fontSize);
  });

  it.each([
    [667, 375],
    [700, 600],
    [768, 1024],
  ])("are beside the signs on the website at %i x %i", async (...at) => {
    const { tabBarStyle, sizes, ...options } = await open("web", ...at);
    expect([options.tabBarLabelPosition, options.tabBarLabelStyle.fontSize]).toEqual([
      "beside-icon",
      13,
    ]);
    expect(sizes).toEqual(ALL(25));
    expect(tabBarStyle).toMatchObject({ paddingTop: 10, paddingBottom: 10 });
  });

  it("go beside the signs when the phone is turned, and back", async () => {
    await open("web", 390, 844);
    const turnTo = (width: number, height: number) => {
      size = { width, height };
      act(() => turned.forEach((tell) => tell()));
      return h.options.tabBarLabelPosition;
    };
    expect(turnTo(667, 375)).toBe("beside-icon");
    expect(turnTo(375, 667)).toBe("below-icon");
    cleanup();
    expect(turned.size).toBe(0);
  });

  it("leave the bar of the website as high, and every page where it is", async () => {
    const around = ({ tabBarStyle: { height, marginTop, marginBottom } }: any) => [
      height,
      marginTop,
      marginBottom,
    ];
    const upright = around(await open("web", 390, 844));
    cleanup();
    expect(upright).toEqual(around(await open("web", 1024, 768)));
  });

  it("are as the system has them in the app", async () => {
    const { sizes, ...options } = await open("ios", 390, 844);
    // A phone has no media queries to listen to.
    expect(turned.size).toBe(0);
    expect(sizes).toEqual(ALL(25));
    expect(Object.keys(options).sort()).toEqual([
      "freezeOnBlur",
      "headerShown",
      "tabBarActiveTintColor",
    ]);
  });
});
