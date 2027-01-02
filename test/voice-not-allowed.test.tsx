// @vitest-environment jsdom

/** What somebody reads who chooses Voice for a list and cannot have it, and where that leads. */
import React from "react";
import { fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { closePage, openDatabases, openPage, settle } from "./real-pages";

const h = vi.hoisted(() => ({
  isThere: true,
  isAllowed: false,
  opened: 0,
  alert: vi.fn(),
  confirm: vi.fn(async () => true),
}));
vi.mock("@/lib/confirm", () => ({ alert: h.alert, confirm: h.confirm }));
vi.mock("@/lib/voice-recognition", () => ({
  isVoiceRecognitionAvailable: () => h.isThere,
  requestVoicePermissions: async () => h.isAllowed,
}));

import { FlashcardSettingsModal } from "@/components/FlashcardSettingsModal";
import { useListsStore } from "@/stores/lists";

beforeEach(async () => {
  Object.assign(h, { isThere: true, isAllowed: false, opened: 0 });
  vi.clearAllMocks();
  // The website's has none.
  const { Linking } = await import("react-native");
  Linking.openSettings = async () => void h.opened++;
  await useListsStore.getState().load(await openDatabases());
  await openPage(<FlashcardSettingsModal visible onClose={() => {}} listId="l" />);
});
afterEach(closePage);

const choose = async () => {
  fireEvent.click(screen.getByRole("button", { name: "Voice" }));
  await settle();
};
const isChosen = () => screen.getByRole("button", { name: "Voice" }).ariaPressed;

it("leads to the settings of the device if it was refused, and only if that is wanted", async () => {
  h.confirm.mockResolvedValueOnce(false);
  await choose();
  expect(h.confirm).toHaveBeenCalledWith(
    "Voice is not allowed yet",
    expect.stringMatching(/microphone and speech recognition.*Open the settings now\?$/s),
  );
  expect(h.opened).toBe(0);
  await choose();
  expect(h.opened).toBe(1);
  expect(isChosen()).toBe("false");
});

it("says that it needs the app where nothing can listen", async () => {
  h.isThere = false;
  await choose();
  expect(h.alert).toHaveBeenCalledWith("Voice does not work here", expect.any(String));
  expect(h.confirm).not.toHaveBeenCalled();
});

it("is chosen without a word if it is allowed", async () => {
  h.isAllowed = true;
  await choose();
  expect(isChosen()).toBe("true");
  expect([h.alert, h.confirm].map((each) => each.mock.calls.length)).toEqual([0, 0]);
});
