import { beforeEach, expect, it, vi } from "vitest";
import { noteUserDbError } from "@/db/db-errors";
import { reportStorageFull } from "@/db/storage-full";
import { tellNotSaved } from "./not-saved";

const alert = vi.hoisted(() => vi.fn());
vi.mock("@/lib/confirm", () => ({ alert }));
vi.mock("@/lib/sentry", () => ({ captureException() {} }));

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  alert.mockClear();
});
const tell = (err: Error, since = Date.now()) =>
  tellNotSaved("Book not deleted", "Again", err, since);

it("tells of a write that was refused, and of no error that the database tells itself", () => {
  tell(new Error("Write refused"));
  expect(alert).toHaveBeenCalledExactlyOnceWith("Book not deleted", "Again");
  for (const message of ["no such table: books", "Null connection"]) {
    const error = new Error(message);
    noteUserDbError(error);
    tell(error);
  }
  expect(alert).toHaveBeenCalledOnce();
});

it("tells of a full device once for each tap", () => {
  const full = new Error("database or disk is full");
  const since = Date.now();
  reportStorageFull(full);
  tell(full, since);
  expect(alert).toHaveBeenCalledOnce();
  // That is silent for some minutes now.
  reportStorageFull(full);
  tell(full, Date.now() + 1);
  expect(alert).toHaveBeenCalledTimes(2);
  expect(alert).toHaveBeenLastCalledWith(
    "Book not deleted",
    expect.stringMatching(/no storage left/),
  );
});
