import { expect, it } from "vitest";
import { nothingFound, whyNothingFound } from "./nothing-found";

it.each(["猫", "ねこ", "ネコ", "ﾈｺ", "𠮷", "﨑", "cat 猫", " "])(
  "has no advice for %j, which is Japanese or nothing",
  (query) => expect(whyNothingFound(query)).toBe(""),
);

it.each(["cat", "neko", "123"])("advises Japanese for %j", (query) => {
  expect(nothingFound(query)).toMatch(
    new RegExp(`^Nothing was found for "${query}"\\. .*search in Japanese`),
  );
});
