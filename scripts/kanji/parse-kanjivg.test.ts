import { describe, expect, it } from "vitest";
import { checkStrokes } from "./parse-kanjivg";

const drawn = (...paths: string[]) => paths.map((d) => ({ type: "", d }));

describe("the stroke diagrams", () => {
  it("draw each stroke once", () => {
    expect(() => checkStrokes(new Map([["二", drawn("M1,1h9", "M1,9h9")]]))).not.toThrow();
  });

  it("are refused if one is drawn twice, and the kanji is named", () => {
    const diagrams = new Map([
      ["二", drawn("M1,1h9", "M1,9h9")],
      ["參", drawn("M1,1h9", "M1,9h9", "M1,1h9")],
    ]);
    expect(() => checkStrokes(diagrams)).toThrow("KanjiVG draws a stroke twice in 參");
  });
});
