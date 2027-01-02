// @vitest-environment jsdom

import React from "react";
import { fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { closePage, openDatabases, openPage, settle, type UserDb } from "@/test/real-pages";
import { recovery } from "@/db/phone-recovery";
import { useSync } from "@/db/sync-provider";
import { useBookmarkStore } from "@/stores/bookmarks";
import { DeleteDataModal } from "./DeleteDataModal";

const alert = vi.hoisted(() => vi.fn());
vi.mock("@/lib/confirm", () => ({ alert, confirm: async () => true }));

let userDb: UserDb;
beforeEach(async () => {
  alert.mockClear();
  userDb = await openDatabases();
});
afterEach(() => {
  closePage();
  recovery.phone = null;
  vi.restoreAllMocks();
});

async function deleteWithout(unwanted: string | null, onClose = () => {}) {
  await openPage(<DeleteDataModal visible onClose={onClose} />);
  fireEvent.click(screen.getByRole("switch", { name: "Select All" }));
  if (unwanted) fireEvent.click(screen.getByRole("switch", { name: unwanted }));
  await settle();
  fireEvent.click(screen.getByText("Delete"));
  await settle(200);
}

it("does all the rest if the copy of a reset cannot be deleted, and says so", async () => {
  const forget = vi.fn(() => {
    throw new Error("no such file");
  });
  recovery.phone = { forget } as never;
  const load = vi.spyOn(useBookmarkStore.getState(), "load");
  const onClose = vi.fn();
  await deleteWithout(null, onClose);
  expect(forget).toHaveBeenCalledOnce();
  expect(load).toHaveBeenCalledOnce();
  expect(await userDb.getAllAsync("SELECT id FROM books WHERE deleted_at IS NULL")).toEqual([]);
  expect(alert).toHaveBeenCalledExactlyOnceWith("Delete Error", "no such file");
  expect(onClose).not.toHaveBeenCalled();
});

it("asks for a sync without a connection to the cloud too, and does not wait for it", async () => {
  const ask = vi.spyOn(useSync(), "triggerSync").mockReturnValue(new Promise(() => {}));
  await deleteWithout("Books");
  expect(ask).toHaveBeenCalledOnce();
  expect(alert).toHaveBeenCalledExactlyOnceWith("Deleted", "The data that you chose is deleted.");
});

it("leaves the copy of a reset if only some of the data is deleted", async () => {
  const forget = vi.fn();
  recovery.phone = { forget } as never;
  await deleteWithout("Books");
  expect(alert).toHaveBeenCalledExactlyOnceWith("Deleted", "The data that you chose is deleted.");
  expect(forget).not.toHaveBeenCalled();
});
