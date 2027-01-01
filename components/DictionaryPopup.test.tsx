// @vitest-environment jsdom
/** A long selection is explained in part, and the popup has to say so. */
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

const box = vi.hoisted(
  () =>
    ({ children }: { children?: any }) =>
      children ?? null,
);
vi.mock("react-native", () => ({
  ActivityIndicator: box,
  Dimensions: { get: () => ({ width: 400, height: 800 }) },
  Platform: { OS: "web" },
  Pressable: box,
  ScrollView: box,
  View: box,
  useWindowDimensions: () => ({ width: 400, height: 800 }),
}));
vi.mock("react-native-reanimated", () => ({
  default: { View: box },
  runOnJS: (fn: unknown) => fn,
  useAnimatedStyle: () => ({}),
  useSharedValue: (value: unknown) => ({ value }),
  withSpring: (value: unknown) => value,
  withTiming: (value: unknown) => value,
}));
vi.mock("react-native-gesture-handler", () => {
  const gesture: any = new Proxy({}, { get: () => () => gesture });
  return { Gesture: gesture, GestureDetector: box };
});
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock("expo-router", () => ({ useRouter: () => ({}) }));
vi.mock("@/lib/auth", () => ({ useIsSignedOut: () => false }));
vi.mock("@/components/SignInButton", () => ({ SignInButton: () => null }));
vi.mock("@/components/ui/text", () => ({
  Text: ({ children }: { children?: React.ReactNode }) => <span>{children}</span>,
}));
vi.mock("@/components/EntrySummary", () => ({
  EntrySummary: ({ inlineMeta }: { inlineMeta?: React.ReactNode }) => inlineMeta ?? null,
}));
vi.mock("@/components/BookmarkPopover", () => ({ BookmarkPopover: box }));
vi.mock("@/hooks/useSmallDictionary", () => ({ useSmallDictionary: () => null }));
vi.mock("@/lib/icons", () => ({ Bookmark: box, ChevronLeft: box, ChevronRight: box, X: box }));
vi.mock("@/stores/bookmarks", () => ({ useBookmarkStore: () => new Set() }));
vi.mock("@/hooks/useQuickBookmark", () => ({ useQuickBookmark: () => ({}) }));

import { DictionaryPopup } from "./DictionaryPopup";

afterEach(cleanup);

const show = (length: number) =>
  render(
    <DictionaryPopup
      visible
      onClose={() => {}}
      results={[]}
      explanation={{ status: "loading", selectedText: "猫".repeat(length) }}
    />,
  );

it("says that only the first part of a long selection is explained", () => {
  show(501);
  expect(screen.getByText(/Only its first 500 characters are explained/)).toBeTruthy();
});

it("says nothing of the kind about a selection that is explained whole", () => {
  show(500);
  expect(screen.getByText("Explanation")).toBeTruthy();
  expect(screen.queryByText(/Only its first/)).toBeNull();
});

const years = {
  id: 1294940,
  common: true,
  jlptLevel: 3,
  kanji: [{ text: "歳", common: true, tags: [] }],
  kana: [{ text: "さい", common: true, tags: [] }],
  senses: [],
  pitchAccents: [],
};
const showWord = (matchedText: string, countReading?: string) =>
  render(
    <DictionaryPopup
      visible
      onClose={() => {}}
      results={[{ matchedText, entries: [years], deinflectReasons: [], countReading }] as any}
    />,
  );

it("reads a count beside its counter", () => {
  showWord("18歳", "じゅうはっさい");
  expect(screen.getByText("18歳 じゅうはっさい")).toBeTruthy();
});

it("has no chip where the page writes the entry", () => {
  showWord("歳");
  expect(screen.queryByText(/^歳 |written/)).toBeNull();
});
