// @vitest-environment jsdom

import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BookCard } from "@/components/BookCard";
import type { Book } from "@/db/types";

type Children = { children?: React.ReactNode };

vi.mock("react-native", () => ({
  View: ({ children }: Children) => <div>{children}</div>,
  Image: () => null,
}));

vi.mock("@/components/ui/card", () => ({
  PressableCard: ({ children }: Children) => <div>{children}</div>,
  CardTitle: ({ children }: Children) => <span>{children}</span>,
  CardDescription: ({ children }: Children) => <span>{children}</span>,
}));

afterEach(cleanup);

function show(book: Partial<Book>) {
  const row = { id: "b1", title: "本", author: "", source: "aozora", charOffset: 0, totalChars: 0 };
  render(<BookCard book={{ ...row, readComplete: 0, ...book } as Book} onPress={() => {}} />);
}

describe("BookCard progress", () => {
  it("shows how far into its length a book has been read", () => {
    show({ charOffset: 2500, totalChars: 10000 });
    expect(screen.getByText("25% ≈ 5 / 20 pages")).toBeTruthy();
  });

  it("claims no progress for a place in a book whose length is not known yet", () => {
    show({ charOffset: 2500 });
    expect(screen.queryByText(/%/)).toBeNull();
  });

  it("shows a finished book as finished, whatever its length", () => {
    show({ readComplete: 1 });
    expect(screen.getByText("100%")).toBeTruthy();
  });
});

it.each([
  ["aozora", "Aozora Bunko"],
  ["import", "Your file"],
] as const)("BookCard says where a book is from (%s)", (source, words) => {
  show({ source });
  expect(screen.getByText(words)).toBeTruthy();
});
