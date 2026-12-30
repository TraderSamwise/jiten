import { describe, expect, it } from "vitest";
import { japaneseLang } from "./japanese-lang";

describe("the language of a text", () => {
  it.each(["猫", "ねこ", "𠮟", "﨑", "々", "3歳"])("is Japanese for %s", (text) => {
    expect(japaneseLang(text)).toEqual({ lang: "ja" });
  });

  it.each(["cat", "猫 cat", "😀", "18", ""])("is not said for %j", (text) => {
    expect(japaneseLang(text)).toEqual({});
  });
});
