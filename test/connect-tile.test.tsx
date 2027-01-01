// @vitest-environment jsdom

/** The look of a word in the connect game, which has to be readable on a white page too. */
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { Bubble } from "@/lib/connect-game/types";

type Props = { children?: React.ReactNode; className?: string };
vi.mock("react-native", () => {
  const View = ({ children, className }: Props) => <div className={className}>{children}</div>;
  return { View, Text: View, Platform: { OS: "web" }, StyleSheet: {} };
});
vi.mock("react-native-reanimated", () => {
  const still = (value: unknown) => value;
  return {
    // Without its classes, as on the website.
    default: { View: ({ children }: Props) => <div>{children}</div> },
    useSharedValue: (value: unknown) => ({ value }),
    useAnimatedStyle: () => ({}),
    withTiming: still,
    withSpring: still,
    withSequence: still,
    withDelay: (_: number, value: unknown) => value,
    Easing: { out: still },
  };
});

import { BubbleView } from "@/components/connect-game/Bubble";

const WORD: Bubble = {
  ...{ id: "b", entryId: 1, kind: "kanji", text: "猫", x: 0.5, y: 0.5, vx: 0, vy: 0 },
  ...{ width: 60, height: 40, spawnedAt: 0, lifetime: 1000 },
  ...{ collected: false, matched: false, expired: false },
};

afterEach(cleanup);

it.each([
  ["waiting", {}, "bg-zinc-900/80"],
  ["swiped over", { collected: true }, "bg-yellow-950/80"],
  ["matched", { matched: true }, "bg-green-600"],
])("has its own ground and border while %s", (_, state, ground) => {
  render(<BubbleView bubble={{ ...WORD, ...state }} fieldWidth={300} fieldHeight={300} now={1} />);
  const tile = screen.getByText("猫").parentElement!;
  expect([...tile.classList]).toEqual(
    expect.arrayContaining([ground, "border", "rounded-xl", "items-center", "justify-center"]),
  );
});

it("has a border of its own shape over its own, which a wrong swipe shows in red", () => {
  render(<BubbleView bubble={WORD} fieldWidth={300} fieldHeight={300} now={1} invalidTick={1} />);
  const over = screen.getByText("猫").parentElement!.nextElementSibling!.firstElementChild!;
  expect([...over.classList]).toEqual(expect.arrayContaining(["border-red-500", "rounded-xl"]));
});
