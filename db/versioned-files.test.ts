import { expect, it, vi } from "vitest";

const openDatabaseAsync = vi.hoisted(() => vi.fn());
vi.mock("expo-sqlite", () => ({ openDatabaseAsync }));
vi.mock("expo-file-system/legacy", () => ({
  documentDirectory: "file:///",
  getInfoAsync: async () => ({ exists: false }),
}));
vi.mock("react-native", () => ({ Platform: { OS: "ios" } }));

import { openCourseDb, openExtendedDb, openStrokesDb } from "./dict-download";

/** Otherwise the file a download replaced goes on being read until a restart. */
it.each([
  ["strokes", openStrokesDb],
  ["extended", openExtendedDb],
  ["course", openCourseDb],
])("opens the %s DB on a connection of its own", async (name, open) => {
  await open();
  expect(openDatabaseAsync).toHaveBeenCalledWith(`dictionary-${name}.db`, {
    useNewConnection: true,
  });
});
