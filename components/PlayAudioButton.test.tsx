// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NotFetchedError, type Recordings } from "@/lib/recordings";

vi.stubGlobal("React", React);
const h = vi.hoisted(() => ({ recordings: null as unknown }));
vi.mock("react-native", async () => ({ ...(await vi.importActual<object>("react-native-web")) }));
vi.mock("@/db/provider", () => ({ useDatabase: () => ({ recordings: h.recordings }) }));
vi.mock("@/db/dict-download", () => ({}));
vi.mock("@/lib/audio-player", () => ({ playSound: async () => true }));
vi.mock("@/lib/icons", () => ({ Volume2: () => <i>on</i>, VolumeX: () => <i>off</i> }));
const alert = vi.hoisted(() => vi.fn());
vi.mock("@/lib/confirm", () => ({ alert }));

import { PlayAudioButton } from "@/components/PlayAudioButton";

let isOnline = true;
beforeEach(() => {
  isOnline = true;
  vi.spyOn(console, "warn").mockImplementation(() => {});
  h.recordings = {
    has: async (id) => id !== 9,
    read: async () => {
      if (!isOnline) throw new NotFetchedError("offline");
      return new ArrayBuffer(1);
    },
    prepare() {},
  } satisfies Recordings;
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
const show = (entryId: number) =>
  act(async () => void render(<PlayAudioButton entryId={entryId} />));
const tap = () => act(async () => void fireEvent.click(screen.getByRole("button")));

it("is there for a word with a recording, and for no other", async () => {
  await show(1);
  expect(screen.getByLabelText("Play audio")).toBeTruthy();
  cleanup();
  await show(9);
  expect(screen.queryByRole("button")).toBeNull();
});

it("shows each time that the recording could not be fetched, and says it once", async () => {
  await show(1);
  isOnline = false;
  await tap();
  await tap();
  expect(alert).toHaveBeenCalledTimes(1);
  expect(screen.getByText("off")).toBeTruthy();
  expect(screen.getByLabelText(/not available without a connection/)).toBeTruthy();
  isOnline = true;
  await tap();
  expect(screen.getByText("on")).toBeTruthy();
});
