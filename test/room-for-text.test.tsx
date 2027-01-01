// @vitest-environment jsdom

/** What grows with the text of the system, which no browser here lays out: the sizes that are asked for. */
import React from "react";
import { screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { closePage, openDatabases, openPage } from "./real-pages";

// What the components get as "react-native".
const { Dimensions } = await vi.importActual<typeof import("react-native")>("react-native-web");
vi.mock("@/lib/env", () => ({ env: { API_BASE_URL: "http://localhost" } }));

import { useDatabase } from "@/db/provider";
import { FlashcardSettingsModal } from "@/components/FlashcardSettingsModal";
import { KanjiDetail } from "@/components/KanjiDetail";
import { buttonVariants } from "@/components/ui/button";

/** The largest size of iOS that is not one of its accessibility sizes. */
const LARGEST = 1.353;
const phoneWith = (fontScale: number) =>
  vi.spyOn(Dimensions, "get").mockReturnValue({ width: 320, height: 568, scale: 2, fontScale });

beforeEach(async () => {
  await openDatabases();
  const { dictDb } = useDatabase() as unknown as { dictDb: Record<string, unknown> };
  for (const method of ["getFirstAsync", "getAllAsync"]) {
    const read = dictDb[method] as (sql: string, params: unknown[]) => Promise<unknown>;
    dictDb[method] = async (sql: string, params: unknown[]) => {
      const found = await read(sql, params);
      for (const row of [found].flat() as Record<string, unknown>[])
        if (row && "readings_kun" in row) row.readings_kun = '["ねこ"]';
      return found;
    };
  }
});
afterEach(() => {
  closePage();
  vi.restoreAllMocks();
});

describe.each(["default", "sm", "lg"] as const)("a button of the size %s", (size) => {
  it("has a height that it grows from, and room above and below a second line", () => {
    const classes = buttonVariants({ size }).split(" ");
    expect(classes.filter((name) => /^h-/.test(name))).toEqual([]);
    expect(classes.some((name) => /^min-h-\d+$/.test(name))).toBe(true);
    expect(classes.some((name) => /^py-/.test(name))).toBe(true);
  });
});

describe("the names beside the readings of a kanji", () => {
  // Measured in the font of iOS: KUN'yomi takes 50 points, and 65 at the largest size.
  it.each([
    [1, ""],
    [LARGEST, `${56 * LARGEST}px`],
    [3, "112px"],
  ])("with text at %s have the width %s", async (fontScale, width) => {
    phoneWith(fontScale);
    await openPage(<KanjiDetail literal="猫" />);
    const label = screen.getByText("KUN'yomi");
    expect(label.style.width).toBe(width);
  });
});

describe("the modes in the flashcard settings", () => {
  it.each([1, LARGEST])(
    "ask for the room of their longest word with text at %s",
    async (fontScale) => {
      phoneWith(fontScale);
      await openPage(<FlashcardSettingsModal visible onClose={() => {}} listId="l" />);
      const widthOf = (name: string) =>
        parseFloat(screen.getByRole("button", { name }).style.minWidth);
      expect(widthOf("Sequential")).toBeCloseTo(66 * fontScale);
      expect(widthOf("Normal")).toBeCloseTo(44 * fontScale);
    },
  );
});
