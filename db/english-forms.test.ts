import { expect, test } from "vitest";
import { baseForms, comparedForms, isFormOfVerb } from "./english-forms";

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
  ["freed", "free"],
  ["added", "add"],
  ["purring", "purr"],
  ["overslept", "oversleep"],
  ["relying", "rely"],
  ["underlying", "underlie"],
  ["misunderstood", "misunderstand"],
  ["lying", "lie"],
  ["women", "woman"],
  ["cats", "cat"],
  ["watches", "watch"],
  ["shoes", "shoe"],
  ["potatoes", "potato"],
  ["calves", "calf"],
  ["cities", "city"],
  ["teacher's", "teacher"],
  ["children's", "child"],
])("%s is a form of %s", (word, base) => {
  expect(baseForms(word)).toContain(base);
});

test("a form of two words is given for both", () => {
  expect(baseForms("leaves")).toEqual(["leaf", "leave"]);
});

test.each([
  ["added", "ad"],
  ["toes", "to"],
])("%s is no form of %s", (word, other) => {
  expect(baseForms(word)).not.toContain(other);
});

test("what is a form of a verb", () => {
  const words = ["looked", "saw", "looking", "underwent", "cats", "women", "look", "went home"];
  expect(words.filter(isFormOfVerb)).toEqual(["looked", "saw", "looking", "underwent"]);
});

test.each([
  "being",
  "herring",
  "are",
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
  expect(["her", "over", "test", "west", "less"].flatMap(comparedForms)).toEqual([]);
});
