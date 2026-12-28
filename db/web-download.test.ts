import { Platform } from "react-native";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { downloadDictionary, downloadFullDictionary } from "./dict-download";

const manifest = { version: 23, url: "https://example.com/dict.db", sizeBytes: 1 };
const os = Platform.OS;
const openStore = vi.fn(() => {
  throw new Error("stored");
});

beforeEach(() => {
  Platform.OS = "web";
  openStore.mockClear();
  vi.stubGlobal("indexedDB", { open: openStore });
  const empty = "SQLite format 3\0".padEnd(100, "\0");
  vi.stubGlobal("fetch", async () => new Response(empty));
});
afterEach(() => {
  Platform.OS = os;
  vi.unstubAllGlobals();
});

it.each([
  ["the first", downloadDictionary],
  ["the full", downloadFullDictionary],
])("%s dictionary is stored only once the caller is ready for it", async (_name, download) => {
  let ready = () => {};
  const saving = vi.fn(() => new Promise<void>((resolve) => (ready = resolve)));
  const done = download(manifest as Parameters<typeof download>[0], undefined, saving);
  await vi.waitFor(() => expect(saving).toHaveBeenCalledWith("saving"));
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(openStore).not.toHaveBeenCalled();
  ready();
  await expect(done).rejects.toThrow("stored");
});
