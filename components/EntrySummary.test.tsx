// @vitest-environment jsdom

import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EntrySummary } from "@/components/EntrySummary";
import type { DictEntry } from "@/db/types";

vi.mock("react-native", () => ({
  View: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
}));

vi.mock("@/components/ui/text", () => ({
  Text: ({ children }: { children?: React.ReactNode }) => <span>{children}</span>,
}));

vi.mock("@/components/ui/badge", () => ({
  Badge: ({ label }: { label: string }) => <span>{label}</span>,
}));

vi.mock("@/components/PitchAccent", () => ({
  PitchAccent: ({ accent }: { accent: { reading: string; pitchNumber: number } }) => (
    <span>{`PA:${accent.reading}:${accent.pitchNumber}`}</span>
  ),
}));

vi.mock("@/stores/bookmarks", () => ({
  useBookmarkStore: (selector: (state: { bookmarkedIds: Set<string> }) => unknown) =>
    selector({ bookmarkedIds: new Set() }),
}));

afterEach(() => {
  cleanup();
});

function makeEntry(overrides?: Partial<DictEntry>): DictEntry {
  return {
    id: 1,
    common: true,
    jlptLevel: 1,
    kanji: [{ text: "珍妙", common: true, tags: [] }],
    kana: [{ text: "ちんみょう", romaji: null, common: true, tags: [] }],
    senses: [
      {
        partOfSpeech: ["adj-na", "n"],
        glosses: [{ lang: "eng", text: "queer; odd; fantastic" }],
        field: null,
        misc: null,
        info: null,
      },
    ],
    pitchAccents: [{ reading: "ちんみょう", pitchNumber: 2 }],
    ...overrides,
  };
}

describe("EntrySummary", () => {
  it.each([
    ["いい天気", "いいてんき", "よいてんき"],
    ["良い天気", "よいてんき", "いいてんき"],
  ])("reads %s as the page writes it", (surface, first, second) => {
    const spelled = (text: string) => ({ text, common: false, tags: [] });
    const entry = makeEntry({
      kanji: ["良い天気", "よい天気", "いい天気"].map(spelled),
      kana: ["よいてんき", "いいてんき"].map((text) => ({ ...spelled(text), romaji: null })),
      pitchAccents: [],
    });
    const { container } = render(<EntrySummary entry={entry} surface={surface} />);
    const shown = [...container.querySelectorAll("span")].map(({ textContent }) => textContent);
    expect(shown.slice(0, 2)).toEqual([surface, first]);
    expect(shown).toContain(second);
  });

  it("calls the kind of a word what the word's page calls it", () => {
    const { container } = render(<EntrySummary entry={makeEntry()} />);
    expect(container.textContent).toContain("na-adjective, noun   queer; odd; fantastic");
  });

  it("renders all kana readings in the default summary variant", () => {
    const entry = makeEntry({
      kana: [
        { text: "ちんみょう", romaji: null, common: true, tags: [] },
        { text: "くじける", romaji: null, common: false, tags: [] },
      ],
      pitchAccents: [{ reading: "ちんみょう", pitchNumber: 2 }],
    });

    render(<EntrySummary entry={entry} />);

    expect(screen.getByText("珍妙")).toBeTruthy();
    expect(screen.getByText("PA:ちんみょう:2")).toBeTruthy();
    expect(screen.getByText("くじける")).toBeTruthy();
  });

  it("keeps the primary reading present while only stacking alternate readings", () => {
    const entry = makeEntry({
      kana: [
        { text: "あた", romaji: null, common: true, tags: [] },
        { text: "た", romaji: null, common: false, tags: [] },
      ],
      pitchAccents: [],
      kanji: [{ text: "咫", common: false, tags: [] }],
    });

    render(<EntrySummary entry={entry} />);

    expect(screen.getByText("咫")).toBeTruthy();
    expect(screen.getByText("あた")).toBeTruthy();
    expect(screen.getByText("た")).toBeTruthy();
  });

  it("marks a derogatory sense where it is asked to, before the meaning", () => {
    const sense = (text: string, misc: string | null) => ({
      partOfSpeech: ["n"],
      glosses: [{ lang: "eng", text }],
      field: null,
      misc,
      info: null,
    });
    const entry = makeEntry({ senses: [sense("dog", null), sense("loser", "derog, uk")] });

    const { container, rerender } = render(<EntrySummary entry={entry} showsMarks />);
    expect(container.textContent).toMatch(/1\. noun\s+dog2\. noun \(derogatory\)\s+loser$/);

    rerender(<EntrySummary entry={entry} />);
    expect(container.textContent).not.toContain("derogatory");
  });

  it("can render only the primary reading for search result summaries", () => {
    const entry = makeEntry({
      kana: [
        { text: "あた", romaji: null, common: true, tags: [] },
        { text: "た", romaji: null, common: false, tags: [] },
      ],
      pitchAccents: [],
      kanji: [{ text: "咫", common: false, tags: [] }],
    });

    render(<EntrySummary entry={entry} readingMode="primary-only" />);

    expect(screen.getByText("咫")).toBeTruthy();
    expect(screen.getByText("あた")).toBeTruthy();
    expect(screen.queryByText("た")).toBeNull();
  });

  it("deduplicates repeated visible kana readings in the summary variant", () => {
    const entry = makeEntry({
      kanji: [{ text: "名義", common: true, tags: [] }],
      kana: [
        { text: "めいぎ", romaji: null, common: true, tags: [] },
        { text: "めいぎ", romaji: null, common: false, tags: [] },
      ],
      pitchAccents: [{ reading: "めいぎ", pitchNumber: 0 }],
    });

    render(<EntrySummary entry={entry} />);

    expect(screen.getByText("名義")).toBeTruthy();
    expect(screen.getAllByText("PA:めいぎ:0")).toHaveLength(1);
  });

  describe("as a row of a list", () => {
    const row = (entry: DictEntry) => {
      const { container } = render(<EntrySummary entry={entry} variant="compact" />);
      return [...container.querySelectorAll("span")].map((span) => span.textContent);
    };
    const page = makeEntry({
      kanji: [{ text: "頁", common: true, tags: [] }],
      kana: [{ text: "ページ", romaji: null, common: true, tags: [] }],
      senses: [{ ...makeEntry().senses[0], misc: "uk" }],
    });

    it("has a word that is usually in kana so, with its kanji beside it", () => {
      expect(row(page).slice(0, 2)).toEqual(["ページ", "頁"]);
    });

    it("has any other word with kanji, and its reading beside it", () => {
      expect(row(makeEntry()).slice(0, 2)).toEqual(["珍妙", "ちんみょう"]);
    });

    it("shows no spelling that is only searched for", () => {
      const kanji = [{ text: "じゃ無い", common: false, tags: ["sK"] }];
      expect(row({ ...page, kanji })).not.toContain("じゃ無い");
    });
  });
});
