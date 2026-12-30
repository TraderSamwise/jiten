/** What a request may hold. A list that is too long is refused before its items are read. */
import { expect, test } from "vitest";

import {
  kanjiMnemonicRequestSchema,
  MAX_ARRAY_ITEMS,
  wordsContextRequestSchema,
  wordsExampleRequestSchema,
  wordsFillBlankRequestSchema,
} from "./api-contract";

const word = { word: "猫" };
const candidates = [word, word, word];

test.each([
  ["example glosses", wordsExampleRequestSchema, (list: unknown[]) => ({ ...word, glosses: list })],
  [
    "example parts of speech",
    wordsExampleRequestSchema,
    (list: unknown[]) => ({ ...word, partOfSpeech: list }),
  ],
  [
    "primitives",
    kanjiMnemonicRequestSchema,
    (list: unknown[]) => ({ kanji: "猫", keyword: "cat", primitives: list }),
  ],
  ["context words", wordsContextRequestSchema, (list: unknown[]) => ({ words: list })],
  [
    "context glosses",
    wordsContextRequestSchema,
    (list: unknown[]) => ({ words: [{ ...word, glosses: list }] }),
  ],
  ["fill-blank words", wordsFillBlankRequestSchema, (list: unknown[]) => ({ words: list })],
  [
    "fill-blank candidates",
    wordsFillBlankRequestSchema,
    (list: unknown[]) => ({ words: [{ ...word, candidates: list }] }),
  ],
  [
    "candidate glosses",
    wordsFillBlankRequestSchema,
    (list: unknown[]) => ({
      words: [{ ...word, candidates: [...candidates, { ...word, glosses: list }] }],
    }),
  ],
])("%s: too many bad items are one error, not one each", (_, schema, request) => {
  const { error } = schema.safeParse(request(Array(MAX_ARRAY_ITEMS + 1).fill(1)));
  expect(error?.issues.map((issue) => issue.code)).toEqual(["too_big"]);
});

test("more glosses than are used are cut, up to the limit", () => {
  const glosses = Array(MAX_ARRAY_ITEMS).fill(" cat ");
  expect(wordsExampleRequestSchema.parse({ ...word, glosses }).glosses).toEqual(
    Array(6).fill("cat"),
  );
});

test("the items of a list that fits are still checked", () => {
  const { error } = wordsExampleRequestSchema.safeParse({ ...word, glosses: ["cat", 1] });
  expect(error?.issues.map((issue) => issue.path)).toEqual([["glosses", 1]]);
});

test("a list that is too short says what is missing", () => {
  const messages = (request: unknown) =>
    wordsFillBlankRequestSchema.safeParse(request).error?.issues.map((issue) => issue.message);
  expect(messages({ words: [] })).toEqual(["words is required"]);
  expect(messages({ words: [{ ...word, candidates: [word] }] })).toEqual([
    "at least three candidates are required",
  ]);
});
