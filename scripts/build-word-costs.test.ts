/** The table cannot be made again without the download, so its sum is checked, and the counting on a few sentences. */
import * as fs from "fs";
import * as path from "path";
import { describe, expect, it } from "vitest";

import { COST_STEPS, FORMS_BY_COST } from "../packages/japanese-reader/src/word-costs";
import { makeWordCosts } from "./build-word-costs";
import { sumOf } from "./lib/tatoeba";

const costsOf = (...sentences: string[]) => {
  const table = makeWordCosts(
    sentences.map((index, id) => `${id}\t0\t${index}`).join("\n"),
    sentences.map((_, id) => `${id}\tjpn\tsentence ${id}`).join("\n"),
  );
  return new Map(
    table.split("\n").flatMap((line, cost) =>
      line
        .split(" ")
        .filter(Boolean)
        .map((form): [string, number] => [form, cost]),
    ),
  );
};

describe("the table in the repository", () => {
  it("is what the script wrote", () => {
    const file = path.resolve(__dirname, "../packages/japanese-reader/src/word-costs.ts");
    const [, written] = /this table\s+([0-9a-f]{64})/.exec(fs.readFileSync(file, "utf8")) ?? [];
    expect(sumOf(FORMS_BY_COST)).toBe(written);
  });
});

describe("makeWordCosts", () => {
  it("counts a form as the sentence has it, and leaves out what is seen once", () => {
    const costs = costsOf("為る(する){した} 事(こと){こと}", "為る(する){した} 夢[01]{ゆめ}");
    expect(costs.get("した")).toBe(Math.round(Math.log(4 / 2) * COST_STEPS));
    expect(costs.has("ゆめ")).toBe(false);
  });

  it("keeps the kana behind the last kanji", () => {
    expect([...costsOf("走る{走らない} は", "作る{作らない} は").keys()].sort()).toEqual([
      "~らない",
      "は",
    ]);
  });

  it("takes a joined piece apart if its front is seen more often alone", () => {
    const costs = costsOf("これ は", "これ は", "これ は", "此れの{これの}", "此れの{これの}");
    expect([...costs.keys()].sort()).toEqual(["これ", "の", "は"]);
  });

  it("leaves out a sentence under every id that it has", () => {
    const indices = ["1", "2", "3"].map((id) => `${id}\t0\tゆめ`).join("\n");
    const sentences = "1\tjpn\t夢\n2\tjpn\t夢\n3\tjpn\t夢だ";
    expect(makeWordCosts(indices, sentences)).toContain("ゆめ");
    expect(makeWordCosts(indices, sentences, new Set(["1"]))).toBe("");
  });

  it("counts a sentence once that is there twice", () => {
    const rows = "1\t0\tゆめ\n1\t0\tゆめ";
    expect(makeWordCosts(rows, "1\tjpn\t夢")).toBe("");
  });
});
