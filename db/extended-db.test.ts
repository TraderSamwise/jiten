import { expect, it, vi } from "vitest";

const openDatabaseAsync = vi.hoisted(() => vi.fn());
vi.mock("expo-sqlite", () => ({ openDatabaseAsync }));
vi.mock("react-native", () => ({ Platform: { OS: "ios" } }));
vi.mock("./dict-download", () => ({ loadWebExtendedDb: vi.fn() }));

import { openExtendedDb } from "./extended-db";

/** Otherwise the file a download replaced goes on being read until a restart. */
it("opens the extended DB on a connection of its own", async () => {
  await openExtendedDb();
  expect(openDatabaseAsync).toHaveBeenCalledWith("dictionary-extended.db", {
    useNewConnection: true,
  });
});
