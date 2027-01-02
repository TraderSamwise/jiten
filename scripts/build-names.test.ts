import Database from "better-sqlite3";
import { execFileSync, spawnSync } from "child_process";
import * as fs from "fs";
import { tmpdir } from "os";
import * as path from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { JMNEDICT_RELEASE } from "./lib/jmdict-release";
import { type JMnedictEntry, rowsOfName } from "./lib/name-rows";

const ROOT = path.resolve(__dirname, "..");
const entry = (
  id: number,
  kanji: string[],
  kana: (string | [string, string[]])[],
  type: string[],
  english: string,
): JMnedictEntry => ({
  id: String(id),
  kanji: kanji.map((text) => ({ text })),
  kana: kana.map((each) =>
    typeof each === "string"
      ? { text: each, appliesToKanji: ["*"] }
      : { text: each[0], appliesToKanji: each[1] },
  ),
  translation: [{ type, translation: [{ lang: "eng", text: english }] }],
});
const TAKAGI = entry(5291628, ["高木", "髙木"], ["たかぎ"], ["surname"], "Takagi");
const VENICE = entry(5097484, [], ["ヴェネツィア", "ベネチア"], ["place"], "Venice");

describe("the rows of a name", () => {
  const counts = new Map([
    ["高木\tたかぎ", 278],
    ["髙木\tたかぎ", 17],
    ["桂林\tけいりん", 5],
  ]);
  const rows = (name: JMnedictEntry) => rowsOfName(name, counts);

  it("are one for each spelling, with its own count, and the first has the id of the entry", () => {
    expect(rows(TAKAGI)).toEqual([
      [5291628, "高木", "たかぎ", "surname", "Takagi", "person", 278],
      [15291628, "髙木", "たかぎ", "surname", "Takagi", "person", 17],
    ]);
  });

  it("are one for each reading, and no place has a count of people", () => {
    const place = entry(5746415, ["桂林"], ["けいりん", "コイリン"], ["place"], "Guilin");
    expect(rows(place).map(([id, , kana, , , , count]) => [id, kana, count])).toEqual([
      [5746415, "けいりん", null],
      [15746415, "コイリン", null],
    ]);
    expect(rows(VENICE).map(([, kanji, kana]) => [kanji, kana])).toEqual([
      [null, "ヴェネツィア"],
      [null, "ベネチア"],
    ]);
  });

  it("have no reading of another spelling", () => {
    const lake = entry(
      5,
      ["ヴェ湖", "ベ湖"],
      [
        ["ヴェこ", ["ヴェ湖"]],
        ["ベこ", ["ベ湖"]],
      ],
      ["place"],
      "",
    );
    expect(rows(lake).map(([, kanji, kana]) => [kanji, kana])).toEqual([
      ["ヴェ湖", "ヴェこ"],
      ["ベ湖", "ベこ"],
    ]);
  });

  it("are refused where the ids of an entry have no room for them", () => {
    const many = Array.from({ length: 21 }, (_, i) => `ア${i}`);
    expect(() => rows(entry(7, [], many, ["fem"], "A"))).toThrow("Name 7 has 21 forms");
  });
});

describe("yarn build:names", () => {
  let dir: string;
  const at = (...parts: string[]) => path.join(dir, ...parts);
  const extended = () => fs.readFileSync(at("assets/dictionary-extended.db"));
  const manifest = () => JSON.parse(fs.readFileSync(at("assets/dict-manifest.json"), "utf8"));
  const ask = (sql: string) => {
    const db = new Database(at("assets/dictionary-extended.db"), { readonly: true });
    const found = db.prepare(sql).raw().all();
    db.close();
    return found;
  };

  /** The script finds its files from its own place, so it runs as a copy. */
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(tmpdir(), "build-names-"));
    for (const folder of ["assets", "scripts/lib", "lib", "data", ".cache", "made"])
      fs.mkdirSync(at(folder), { recursive: true });
    const libs = ["download", "extended-version", "jlpt", "jmdict-release", "name-frequency"];
    const files = ["build-names", ...[...libs, "name-rows"].map((name) => `lib/${name}`)];
    for (const file of files)
      fs.copyFileSync(path.join(__dirname, `${file}.ts`), at(`scripts/${file}.ts`));
    fs.copyFileSync(path.join(ROOT, "lib/name-forms.ts"), at("lib/name-forms.ts"));
    fs.symlinkSync(path.join(ROOT, "node_modules"), at("node_modules"));
    fs.writeFileSync(at("data/name-frequency.tsv"), "高木\tたかぎ\t278\n髙木\tたかぎ\t17\n");
    fs.writeFileSync(at("made/jmnedict.json"), JSON.stringify({ words: [TAKAGI, VENICE] }));
    const archive = at(".cache", `jmnedict-all-${JMNEDICT_RELEASE}.json.tgz`);
    execFileSync("tar", ["-czf", archive, "-C", at("made"), "jmnedict.json"]);
    const db = new Database(at("assets/dictionary-extended.db"));
    db.exec(`CREATE TABLE ext_meta (key TEXT PRIMARY KEY, value TEXT);
      INSERT INTO ext_meta VALUES ('version', '5');
      CREATE TABLE names (id INTEGER PRIMARY KEY, kanji TEXT, kana TEXT NOT NULL, name_type TEXT,
        translation TEXT, category TEXT, name_freq INTEGER);
      INSERT INTO names VALUES
        (5291628, '高木, 髙木', 'たかぎ', 'surname', 'Takagi', 'person', 278),
        (5097484, NULL, 'ヴェネツィア, ベネチア', 'place', 'Venice', 'place', NULL);
      CREATE VIRTUAL TABLE names_fts USING fts5(translation, content=names, content_rowid=id);
      INSERT INTO names_fts (names_fts) VALUES ('rebuild')`);
    db.close();
    const before = { version: 23, extended: { version: 5, sizeBytes: extended().length } };
    fs.writeFileSync(at("assets/dict-manifest.json"), JSON.stringify(before));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  function build() {
    const { status, stderr } = spawnSync(
      process.execPath,
      ["--import", "tsx", at("scripts/build-names.ts")],
      { cwd: ROOT, encoding: "utf8" },
    );
    expect(stderr).toBe("");
    expect(status).toBe(0);
  }

  it("takes the joined rows apart, raises the version, and touches nothing the second time", () => {
    build();
    const after = extended();
    expect(manifest()).toEqual({ version: 23, extended: { version: 6, sizeBytes: after.length } });
    expect(ask("SELECT id, kanji, kana, name_freq FROM names ORDER BY id")).toEqual([
      [5097484, null, "ヴェネツィア", null],
      [5291628, "高木", "たかぎ", 278],
      [15097484, null, "ベネチア", null],
      [15291628, "髙木", "たかぎ", 17],
    ]);
    // In English an entry is found once.
    const inEnglish = "SELECT rowid FROM names_fts WHERE names_fts MATCH";
    expect(ask(`${inEnglish} 'venice'`)).toEqual([[5097484]]);
    expect(ask(`${inEnglish} 'takagi'`)).toEqual([[5291628]]);
    build();
    expect(extended().equals(after)).toBe(true);
    expect(manifest().extended.version).toBe(6);
  });
});
