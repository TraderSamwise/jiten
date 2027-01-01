import Database from "better-sqlite3";
import { describe, expect, test } from "vitest";
import {
  KNOWN_FIELD_CODES,
  KNOWN_MISC_CODES,
  KNOWN_POS_CODES,
  formatNameTypes,
  formatPartsOfSpeech,
  formatSenseField,
  formatSenseMisc,
  isAbbreviationSense,
} from "./sense-tags";
import { DICT_DB_PATH, hasDictDb } from "../test/dictionary-db";

describe("formatSenseMisc", () => {
  test("spells out a single code", () => {
    expect(formatSenseMisc("abbr")).toEqual(["abbreviation"]);
  });

  test("spells out several codes in dictionary order", () => {
    expect(formatSenseMisc("abbr, col")).toEqual(["abbreviation", "colloquial"]);
    expect(formatSenseMisc("uk,on-mim")).toEqual([
      "usually written in kana",
      "onomatopoeic or mimetic",
    ]);
  });

  test("passes an unknown code through rather than dropping it", () => {
    expect(formatSenseMisc("abbr, brand-new-code")).toEqual(["abbreviation", "brand-new-code"]);
  });

  test("returns nothing for an empty or missing field", () => {
    expect(formatSenseMisc(null)).toEqual([]);
    expect(formatSenseMisc(undefined)).toEqual([]);
    expect(formatSenseMisc("")).toEqual([]);
    expect(formatSenseMisc(" , ")).toEqual([]);
  });
});

describe("formatPartsOfSpeech", () => {
  test("spells out codes in dictionary order", () => {
    expect(formatPartsOfSpeech(["pn", "adv", "vs", "vt"])).toEqual([
      "pronoun",
      "adverb",
      "suru verb",
      "transitive verb",
    ]);
  });

  test("says once what several codes have in common", () => {
    expect(formatPartsOfSpeech(["v4r", "v5r", "v4k"])).toEqual([
      "yodan verb (archaic)",
      "godan verb",
    ]);
  });

  test("passes an unknown code through rather than dropping it", () => {
    expect(formatPartsOfSpeech(["n", "brand-new-code"])).toEqual(["noun", "brand-new-code"]);
  });
});

test("formatNameTypes names all that a name is, also where a remark on a word is called otherwise", () => {
  expect(formatNameTypes("place,surname")).toBe("Place, surname");
  expect(formatNameTypes("fem,surname")).toBe("Female name, surname");
  expect(formatNameTypes("serv")).toBe("Service");
  expect(formatNameTypes("brand-new")).toBe("Brand-new");
  expect(formatNameTypes(null)).toBeNull();
});

test("formatSenseField spells out every field of a sense", () => {
  expect(formatSenseField("comp")).toEqual(["computing"]);
  expect(formatSenseField("go, shogi")).toEqual(["go", "shogi"]);
  expect(formatSenseField(null)).toEqual([]);
});

describe("isAbbreviationSense", () => {
  test("matches the abbr code anywhere in the list", () => {
    expect(isAbbreviationSense("abbr")).toBe(true);
    expect(isAbbreviationSense("col, abbr")).toBe(true);
    expect(isAbbreviationSense("abbr, arch, fam")).toBe(true);
  });

  test("does not match a code that merely starts the same way", () => {
    expect(isAbbreviationSense("abbrev")).toBe(false);
    expect(isAbbreviationSense("uk")).toBe(false);
    expect(isAbbreviationSense(null)).toBe(false);
  });
});

/**
 * The label table has to cover what the built dictionary actually contains, or
 * a reader sees a raw JMdict code where a sentence should be.
 */
describe.skipIf(!hasDictDb)("against the built dictionary", () => {
  test("every misc code in the dictionary has a label", () => {
    const db = new Database(DICT_DB_PATH, { readonly: true });
    const rows = db
      .prepare("SELECT DISTINCT misc FROM senses WHERE misc IS NOT NULL AND misc != ''")
      .all() as { misc: string }[];
    db.close();

    const codes = new Set(rows.flatMap((row) => row.misc.split(",").map((c) => c.trim())));
    const unlabelled = [...codes].filter((code) => !KNOWN_MISC_CODES.has(code));
    expect(unlabelled).toEqual([]);
  });

  test("every part of speech and field in the dictionary has a label", () => {
    const db = new Database(DICT_DB_PATH, { readonly: true });
    const rows = db.prepare("SELECT DISTINCT part_of_speech AS pos, field FROM senses").all() as {
      pos: string | null;
      field: string | null;
    }[];
    db.close();

    const pos = new Set(rows.flatMap((row) => JSON.parse(row.pos ?? "[]") as string[]));
    const fields = new Set(rows.flatMap((row) => row.field?.split(", ") ?? []));
    expect([...pos].filter((code) => !KNOWN_POS_CODES.has(code))).toEqual([]);
    expect([...fields].filter((code) => !KNOWN_FIELD_CODES.has(code))).toEqual([]);
  });

  test("各停 is marked as an abbreviation", () => {
    const db = new Database(DICT_DB_PATH, { readonly: true });
    const row = db
      .prepare(
        `SELECT misc FROM senses WHERE entry_id IN (SELECT entry_id FROM kanji WHERE text = '各停')`,
      )
      .get() as { misc: string | null } | undefined;
    db.close();

    expect(isAbbreviationSense(row?.misc)).toBe(true);
    expect(formatSenseMisc(row?.misc)).toContain("abbreviation");
  });
});
