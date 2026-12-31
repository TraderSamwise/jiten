import { describe, expect, it } from "vitest";
import { partsOf } from "./file-parts";

const URL = "https://example.com/files/x.0a1b.db";
const cut = (sizeBytes: number) =>
  partsOf(`${URL}#parts=100`, sizeBytes)?.map((part) => [part.url, part.sizeBytes]);

describe("the parts of a file", () => {
  it.each([
    [1, [1]],
    [100, [100]],
    [101, [100, 1]],
    [250, [100, 100, 50]],
  ])("of %i bytes, cut after each 100", (sizeBytes, sizes) => {
    expect(cut(sizeBytes)).toEqual(sizes.map((size, i) => [`${URL}.${i}`, size]));
  });

  it("are none if the address does not name them", () => {
    expect(partsOf(URL, 250)).toBeNull();
    expect(partsOf(URL, 0)).toBeNull();
  });

  it.each([
    ["no size of the file", "100", 0],
    ["a size that is no number", "100", NaN],
    ["no size of the parts", "", 250],
    ["parts of nothing", "0", 250],
    ["half a byte", "1.5", 250],
    ["words", "many", 250],
  ])("are refused with %s", (_, bytes, sizeBytes) => {
    expect(() => partsOf(`${URL}#parts=${bytes}`, sizeBytes)).toThrow("does not say how");
  });
});
