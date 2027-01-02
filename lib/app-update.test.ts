/** A newer version of the app that is found while the first download runs, and at other times. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { asFirstDownload } from "@/db/first-download";
import { openNewestVersion } from "./app-update";

const updates = vi.hoisted(() => ({
  checkForUpdateAsync: vi.fn(),
  fetchUpdateAsync: vi.fn(),
  reloadAsync: vi.fn(),
}));
const captureException = vi.hoisted(() => vi.fn());
vi.mock("expo-updates", () => updates);
vi.mock("@/lib/sentry", () => ({ captureException }));

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  updates.checkForUpdateAsync.mockResolvedValue({ isAvailable: true });
  updates.fetchUpdateAsync.mockResolvedValue({});
  updates.reloadAsync.mockResolvedValue(undefined);
});
afterEach(() => {
  vi.resetAllMocks();
  vi.restoreAllMocks();
});

const told = () =>
  [updates.fetchUpdateAsync, updates.reloadAsync].map(({ mock }) => mock.calls.length);

it("starts a newer version at once", async () => {
  await openNewestVersion();
  expect(told()).toEqual([1, 1]);
});

it("does nothing without one", async () => {
  updates.checkForUpdateAsync.mockResolvedValue({ isAvailable: false });
  await openNewestVersion();
  expect(told()).toEqual([0, 0]);
});

it("stores it while the first download runs, and leaves that alone", async () => {
  let arrive = () => {};
  const download = asFirstDownload(new Promise<void>((resolve) => (arrive = resolve)));
  await openNewestVersion();
  expect(told()).toEqual([1, 0]);
  arrive();
  await download;
  await openNewestVersion();
  expect(told()).toEqual([2, 1]);
});

it("goes by the download at the moment in which the version is there", async () => {
  let begin = () => {};
  updates.fetchUpdateAsync.mockImplementation(async () => begin());
  begin = () => void asFirstDownload(new Promise(() => {}));
  await openNewestVersion();
  expect(told()).toEqual([1, 0]);

  // Another start of the app, where nobody knows of a download that never ended.
  vi.resetModules();
  begin = () => {};
  await (await import("./app-update")).openNewestVersion();
  expect(told()).toEqual([2, 1]);
});

it("is not held back by a download that failed", async () => {
  await asFirstDownload(Promise.reject(new Error("broke off"))).catch(() => {});
  await openNewestVersion();
  expect(told()).toEqual([1, 1]);
});

it("reports what goes wrong, and the app goes on", async () => {
  updates.fetchUpdateAsync.mockRejectedValue(new Error("offline"));
  await openNewestVersion();
  expect(captureException).toHaveBeenCalledWith(expect.any(Error), {
    tags: { type: "ota_update" },
  });
  expect(updates.reloadAsync).not.toHaveBeenCalled();
});
