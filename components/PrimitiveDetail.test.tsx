/** @vitest-environment jsdom */
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ databases: {} as object, read: async (): Promise<unknown> => null }));
vi.mock("react-native", () => {
  const Box = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>;
  return {
    View: Box,
    ScrollView: Box,
    Pressable: Box,
    ActivityIndicator: () => <i>busy</i>,
    Platform: {},
    useWindowDimensions: () => ({ width: 400, height: 800 }),
  };
});
vi.mock("@/components/ui/text", () => ({
  Text: ({ children }: { children?: React.ReactNode }) => <span>{children}</span>,
}));
vi.mock("@/components/ui/card", () => ({}));
vi.mock("@/components/ui/button", () => ({
  Button: ({ label, onPress }: any) => <button onClick={onPress}>{label}</button>,
}));
vi.mock("@/components/PrimitiveGlyph", () => ({ PrimitiveGlyph: () => null }));
vi.mock("@/lib/navigation", () => ({ useTabRouter: () => ({}) }));
vi.mock("@/db/provider", () => ({ useDatabase: () => h.databases }));
vi.mock("@/db/kanji-search", () => ({
  getPrimitiveAsync: () => h.read(),
  getKanjiUsingPrimitiveAsync: async () => [],
}));

import { PrimitiveDetail } from "./PrimitiveDetail";

const retryBackgroundDownloads = vi.fn();
const databases = (db: object | null, state: string) => ({
  dictDb: {},
  course: db && { frames: new Map(), db },
  isReady: true,
  backgroundStatus: [{ key: "course", state }],
  retryBackgroundDownloads,
});
beforeEach(() => {
  h.databases = databases({}, "ready");
  h.read = async () => ({ keyword: "flowers" });
});
afterEach(cleanup);

it("says whether its data is still to come or could not be loaded", () => {
  h.databases = databases(null, "downloading");
  const page = render(<PrimitiveDetail primitiveId={7} />);
  expect(document.body.textContent).toContain("The course is being downloaded.");
  h.databases = databases(null, "error");
  page.rerender(<PrimitiveDetail primitiveId={7} />);
  expect(document.body.textContent).toContain("The course could not be downloaded.");
  fireEvent.click(screen.getByText("Try again"));
  expect(retryBackgroundDownloads).toHaveBeenCalledOnce();
});

it("tells one that could not be read from one that does not exist", async () => {
  h.read = async () => {
    throw new Error("disk I/O error");
  };
  render(<PrimitiveDetail primitiveId={7} />);
  await screen.findByText("The primitive could not be loaded: disk I/O error");
  h.read = async () => null;
  fireEvent.click(screen.getByText("Try again"));
  await screen.findByText("Primitive not found.");
  h.read = async () => ({ keyword: "flowers" });
  cleanup();
  render(<PrimitiveDetail primitiveId={7} />);
  await screen.findByText("flowers");
});
