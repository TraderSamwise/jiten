import { expect, test } from "vitest";
import { withSyllabicN } from "./syllabic-n";

test.each([
  ["neko", ["neko", "n'eko"]],
  ["shimbun", ["shinbun"]],
  ["homma", ["honma"]],
  ["sempai", ["senpai"]],
  ["renai", ["renai", "ren'ai"]],
  ["shinya", ["shinya", "shin'ya"]],
  // 日本一 and 全員一致
  ["nihonichi", ["nihonichi", "n'ihon'ichi", "nihon'ichi"]],
  ["zeninitchi", ["zeninitchi", "zen'in'itchi", "zen'initchi", "zenin'itchi"]],
  ["onna", ["onna", "onn'a"]],
])("%s", (romaji, spellings) => expect(withSyllabicN(romaji)).toEqual(spellings));
