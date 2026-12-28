import { Platform } from "react-native";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { isStrokesReady, setStrokesVersion } from "./dict-download";

const os = Platform.OS;
beforeEach(() => void (Platform.OS = "web"));
afterEach(() => {
  Platform.OS = os;
  vi.unstubAllGlobals();
});

it("tells that a file is stored without reading it", async () => {
  const reads: string[] = [];
  const request = (result: unknown) => {
    const req: { result: unknown; onsuccess?: () => void } = { result };
    setTimeout(() => req.onsuccess?.());
    return req;
  };
  const store = {
    get(key: string) {
      reads.push(key);
      return request(key.endsWith(":meta") ? { numChunks: 4, totalBytes: 200_000_000 } : undefined);
    },
  };
  const db = { transaction: () => ({ objectStore: () => store }), close() {} };
  vi.stubGlobal("indexedDB", { open: () => request(db) });
  await setStrokesVersion(3);
  expect(await isStrokesReady(3)).toBe(true);
  expect(reads).toEqual(["dictionary-strokes:meta"]);
});
