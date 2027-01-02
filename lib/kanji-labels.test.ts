import { expect, test } from "vitest";
import { frequencyLabel, schoolLabel } from "./kanji-labels";

test.each([
  [1, "1st most used"],
  [2, "2nd most used"],
  [3, "3rd most used"],
  [4, "4th most used"],
  [11, "11th most used"],
  [113, "113th most used"],
  [328, "328th most used"],
  [1002, "1002nd most used"],
  [1353, "1353rd most used"],
])("%i is the %s", (rank, label) => expect(frequencyLabel(rank)).toBe(label));

test.each([
  [1, "Grade 1"],
  [6, "Grade 6"],
  [8, "Secondary school"],
  [9, "Used in names"],
  [10, "Used in names"],
])("grade %i is called %s", (grade, label) => expect(schoolLabel(grade)).toBe(label));
