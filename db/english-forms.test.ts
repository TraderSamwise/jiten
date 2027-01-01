import { expect, test } from "vitest";
import { baseForms, comparedForms } from "./english-forms";

test.each([
  ["ate", "eat"],
  ["bought", "buy"],
  ["thinking", "think"],
  ["running", "run"],
  ["taking", "take"],
  ["visited", "visit"],
  ["stopped", "stop"],
  ["called", "call"],
  ["agreed", "agree"],
  ["studied", "study"],
  ["died", "die"],
  ["lying", "lie"],
  ["women", "woman"],
  ["cats", "cat"],
  ["watches", "watch"],
  ["shoes", "shoe"],
  ["cities", "city"],
  ["teacher's", "teacher"],
  ["children's", "child"],
])("%s is a form of %s", (word, base) => {
  expect(baseForms(word)).toContain(base);
});

test("a form of two words is given for both", () => {
  expect(baseForms("leaves")).toEqual(["leave", "leaf"]);
});

test.each([
  "eat",
  "bus",
  "glass",
  "this",
  "red",
  "thing",
  "spring",
  "need",
  "'s",
  '"dogs',
  "(dogs",
  "",
])("%j is a form of nothing", (word) => {
  expect(baseForms(word)).toEqual([]);
});

test.each([
  ["cheaper", "cheap"],
  ["bigger", "big"],
  ["happiest", "happy"],
  ["larger", "large"],
  ["better", "good"],
])("%s compares %s", (word, base) => {
  expect(comparedForms(word)).toContain(base);
});

test("short words in -er and -est compare nothing", () => {
  expect(["her", "over", "test", "west"].flatMap(comparedForms)).toEqual([]);
});
