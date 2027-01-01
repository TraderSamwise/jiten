// @vitest-environment jsdom

/** A new letter size in the book's settings, and the place that was read on another device. */
import React from "react";
import type Database from "better-sqlite3";
import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { closePage, openDatabases, openPage, settle, type UserDb } from "./real-pages";
import { connect, createSyncServer } from "./sync-server";
import { createTestDb } from "./test-db";
import BookScreen from "@/app/(tabs)/reader/[bookId]";
import { createJitenReaderBookSource } from "@/app/(tabs)/reader/book-source";
import { setDataOwner } from "@/db/data-owner";
import { sync } from "@/db/sync-engine";

let server: Database.Database;
let tablet: UserDb;
let phone: UserDb;

const syncOn = async (db: UserDb) => {
  const result = await sync(db, connect(server), { userId: "me" });
  expect(result).toMatchObject({ ok: true });
};
const bookOn = (db: UserDb) =>
  db.getFirstAsync("SELECT char_offset, font_size FROM books WHERE id = 'b'");

beforeEach(async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  server = createSyncServer();
  tablet = await openDatabases();
  await tablet.runAsync("UPDATE books SET created_at = '2026-01-01', updated_at = '2026-01-01'");
  phone = createTestDb();
  for (const db of [tablet, phone]) {
    await setDataOwner(db, "me");
    await syncOn(db);
  }
});
afterEach(() => {
  closePage();
  vi.restoreAllMocks();
});

it("leaves the book at the place read elsewhere, and takes the size there", async () => {
  await createJitenReaderBookSource(phone, () => {}).saveProgress({ bookId: "b", charOffset: 5 });
  await syncOn(phone);

  await openPage(<BookScreen />, { bookId: "b" });
  await act(async () => void fireEvent.click(screen.getByLabelText("Reader settings")));
  await act(async () => void fireEvent.click(screen.getByLabelText("Larger text")));
  await act(async () => void fireEvent.click(screen.getByText("Save")));
  await settle();
  expect(await bookOn(tablet)).toMatchObject({ font_size: 23 });

  await syncOn(tablet);
  await syncOn(phone);
  for (const db of [tablet, phone])
    expect(await bookOn(db)).toEqual({ char_offset: 5, font_size: 23 });
});
